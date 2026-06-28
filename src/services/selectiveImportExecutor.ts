import type { ExportCatalogModel, ExportItemNode, PhaseId } from '@/types/exportModel';
import type {
  ImportLogEntry,
  ListTypeDefinition,
  ObjectAction,
  ObjectDefinition,
  ObjectField,
  ObjectFolder,
  ObjectRelationship,
  ObjectValidationRule,
} from '@/types/liferay';
import { IMPORT_PHASE_ORDER } from '@/lib/importPhaseOrder';
import { importPicklists } from '@/services/listTypeImporter';
import { expandDependencyIds, sortNodesByLabel } from '@/services/importDependencyPlanner';
import { importAggregationFields } from '@/services/aggregationFieldImporter';
import { importLayoutsAndViews } from '@/services/layoutViewImporter';
import { assignObjectToFolder, ensureFoldersForDefinitions, importObjectFolders, resolveFolderMeta } from '@/services/objectFolderImporter';
import {
  importObjectDefinitions,
  importSystemUserDefinition,
  publishObjectDefinitions,
  reconcileObjectFieldsBatch,
} from '@/services/objectDefinitionImporter';
import { importObjectActions } from '@/services/objectActionImporter';
import { importRelationships } from '@/services/objectRelationshipImporter';
import { importValidationRules } from '@/services/objectValidationRuleImporter';
import { resetResourceResolver } from '@/services/resourceResolver';

export type SelectiveImportMode = 'create' | 'update' | 'all';

export interface SelectiveImportOptions {
  model: ExportCatalogModel;
  selectedIds: string[];
  mode: SelectiveImportMode;
  onLog?: (entry: ImportLogEntry) => void;
  onProgress?: (current: number, total: number, label: string) => void;
  signal?: AbortSignal;
}

export interface SelectiveImportResult {
  totalErrors: number;
  processed: number;
  aborted: boolean;
}

const PHASE_ORDER = IMPORT_PHASE_ORDER;

function createLogger(onLog?: (entry: ImportLogEntry) => void) {
  return (entry: Omit<ImportLogEntry, 'timestamp'>) => {
    onLog?.({ ...entry, timestamp: Date.now() });
  };
}

function assertNotAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException('Import aborted', 'AbortError');
  }
}

function shouldProcessNode(node: ExportItemNode, mode: SelectiveImportMode): boolean {
  if (node.syncStatus === 'unsupported') {
    return false;
  }

  if (mode === 'create') {
    return node.syncStatus === 'missing' && node.canCreate;
  }

  if (mode === 'update') {
    return (
      node.syncStatus === 'partial' ||
      node.syncStatus === 'present' ||
      node.syncStatus === 'mismatch'
    );
  }

  return (
    node.syncStatus === 'missing' ||
    node.syncStatus === 'partial' ||
    node.syncStatus === 'mismatch' ||
    node.syncStatus === 'present'
  );
}

function collectNodesByPhase(
  model: ExportCatalogModel,
  expandedIds: Set<string>,
  originallySelected: Set<string>,
  mode: SelectiveImportMode
): Map<PhaseId, ExportItemNode[]> {
  const byPhase = new Map<PhaseId, ExportItemNode[]>();

  for (const id of expandedIds) {
    const node = model.allNodes.find((item) => item.id === id);
    if (!node || node.syncStatus === 'unsupported') {
      continue;
    }

    const isPrerequisite = !originallySelected.has(id);
    const shouldRun = isPrerequisite
      ? node.syncStatus === 'missing' && node.canCreate
      : shouldProcessNode(node, mode);

    if (!shouldRun) {
      continue;
    }

    const phase = node.phase;
    const list = byPhase.get(phase) ?? [];
    list.push(node);
    byPhase.set(phase, list);
  }

  for (const [phase, nodes] of byPhase) {
    byPhase.set(phase, sortNodesByLabel(nodes));
  }

  return byPhase;
}

function sliceDefinition(node: ExportItemNode, full: ObjectDefinition): ObjectDefinition {
  const empty: ObjectDefinition = {
    ...full,
    objectFields: [],
    objectRelationships: [],
    objectActions: [],
    objectValidationRules: [],
    objectLayouts: [],
    objectViews: [],
  };

  switch (node.kind) {
    case 'object-definition':
    case 'object-field':
      if (node.kind === 'object-field') {
        return { ...empty, objectFields: [node.meta?.field as ObjectField] };
      }
      return full;
    case 'object-relationship':
      return {
        ...empty,
        objectRelationships: [node.meta?.relationship as ObjectRelationship],
      };
    case 'object-action':
      return { ...empty, objectActions: [node.meta?.action as ObjectAction] };
    case 'validation-rule':
      return {
        ...empty,
        objectValidationRules: [node.meta?.rule as ObjectValidationRule],
      };
    case 'object-layout':
      return { ...empty, objectLayouts: [node.meta?.layout as Record<string, unknown>] };
    case 'object-view':
      return { ...empty, objectViews: [node.meta?.view as Record<string, unknown>] };
    default:
      return full;
  }
}

function uniqueDefinitions(nodes: ExportItemNode[]): ObjectDefinition[] {
  const map = new Map<string, ObjectDefinition>();

  for (const node of nodes) {
    const full = node.meta?.definition as ObjectDefinition | undefined;
    if (!full && node.parentId) {
      const parent = nodes.find((n) => n.id === node.parentId);
      const parentDef = parent?.meta?.definition as ObjectDefinition | undefined;
      if (parentDef) {
        const sliced = sliceDefinition(node, parentDef);
        const key = `${parentDef.externalReferenceCode}::${node.kind}::${node.id}`;
        map.set(key, sliced);
      }
      continue;
    }

    if (full) {
      const sliced = sliceDefinition(node, full);
      map.set(node.id, sliced);
    }
  }

  return Array.from(map.values());
}

function definitionsFromObjectNodes(
  model: ExportCatalogModel,
  nodes: ExportItemNode[]
): ObjectDefinition[] {
  const result: ObjectDefinition[] = [];

  for (const node of nodes) {
    if (node.kind === 'object-definition') {
      const def = node.meta?.definition as ObjectDefinition;
      if (def) {
        result.push(def);
      }
      continue;
    }

    const parent = model.allNodes.find((item) => item.id === node.parentId);
    const full = parent?.meta?.definition as ObjectDefinition | undefined;
    if (full) {
      result.push(sliceDefinition(node, full));
    }
  }

  return result;
}

export async function runSelectiveImport(
  options: SelectiveImportOptions
): Promise<SelectiveImportResult> {
  resetResourceResolver();

  const log = createLogger(options.onLog);
  const signal = options.signal;
  let totalErrors = 0;
  let processed = 0;

  const originallySelected = new Set(options.selectedIds);
  const expanded = expandDependencyIds(options.model, originallySelected);
  const byPhase = collectNodesByPhase(
    options.model,
    expanded,
    originallySelected,
    options.mode
  );

  const plannedNodes = PHASE_ORDER.flatMap((phase) => byPhase.get(phase) ?? []);
  const total = plannedNodes.length;

  const phasesToRun = PHASE_ORDER.filter((phase) => (byPhase.get(phase)?.length ?? 0) > 0);
  log({
    phase: 'summary',
    resource: 'selective-import',
    status: 'running',
    message: `Execution order: ${phasesToRun.join(' → ')}. Prerequisites (folders, objects, picklists) auto-included when missing.`,
  });

  try {
    for (const phaseId of PHASE_ORDER) {
      const nodes = byPhase.get(phaseId);
      if (!nodes || nodes.length === 0) {
        continue;
      }

      assertNotAborted(signal);

      switch (phaseId) {
        case 'folders': {
          const folders = nodes
            .filter((n) => n.kind === 'object-folder')
            .map((n) => n.meta?.folder as ObjectFolder)
            .filter(Boolean);
          for (const folder of folders) {
            processed += 1;
            options.onProgress?.(processed, total, folder.name);
            assertNotAborted(signal);
          }
          const result = await importObjectFolders(folders, log);
          totalErrors += result.errors;
          break;
        }
        case 'picklists': {
          const picklists = nodes
            .filter((n) => n.kind === 'picklist' || n.kind === 'picklist-entry')
            .map((n) => {
              if (n.kind === 'picklist') {
                return n.meta?.picklist as ListTypeDefinition;
              }
              const parent = options.model.allNodes.find((item) => item.id === n.parentId);
              return parent?.meta?.picklist as ListTypeDefinition;
            })
            .filter(Boolean);

          const unique = Array.from(
            new Map(picklists.map((p) => [p.externalReferenceCode, p])).values()
          );

          for (const picklist of unique) {
            processed += 1;
            options.onProgress?.(processed, total, picklist.name);
            assertNotAborted(signal);
          }
          const result = await importPicklists(unique, log);
          totalErrors += result.errors;
          break;
        }
        case 'system-user': {
          const systemNodes = nodes.filter(
            (n) => n.kind === 'object-definition' && n.erc === 'L_USER'
          );
          if (systemNodes.length > 0) {
            processed += 1;
            options.onProgress?.(processed, total, 'L_USER');
            const def = systemNodes[0].meta?.definition as ObjectDefinition;
            const result = await importSystemUserDefinition(def, log);
            totalErrors += result.errors;
          }
          break;
        }
        case 'object-definitions': {
          const objectNodes = nodes.filter(
            (n) =>
              (n.kind === 'object-definition' && n.erc !== 'L_USER') ||
              (n.kind === 'object-field' && n.phase === 'object-definitions')
          );
          const definitions = definitionsFromObjectNodes(options.model, objectNodes);
          const explicitFolders = options.model.folders
            .map((f) => f.meta?.folder as ObjectFolder)
            .filter(Boolean);
          totalErrors += (
            await ensureFoldersForDefinitions(definitions, explicitFolders, log)
          ).errors;
          for (const def of definitions) {
            processed += 1;
            options.onProgress?.(processed, total, def.name);
            assertNotAborted(signal);
          }
          const result = await importObjectDefinitions(definitions, log, undefined, {
            folders: explicitFolders,
          });

          for (const def of definitions) {
            if (!def.objectFolderExternalReferenceCode) {
              continue;
            }
            const folderMeta =
              (options.model.folders.find(
                (f) => f.erc === def.objectFolderExternalReferenceCode
              )?.meta?.folder as ObjectFolder | undefined) ??
              resolveFolderMeta(def.objectFolderExternalReferenceCode);

            try {
              await assignObjectToFolder(
                def.externalReferenceCode,
                def.objectFolderExternalReferenceCode,
                def.name,
                folderMeta,
                log
              );
            } catch (error) {
              log({
                phase: 'folders',
                resource: def.externalReferenceCode,
                status: 'error',
                message:
                  error instanceof Error
                    ? error.message
                    : `Could not assign folder for "${def.name}".`,
              });
              totalErrors += 1;
            }
          }

          if (options.mode === 'create') {
            const selectedObjectDefs = objectNodes
              .filter(
                (n) =>
                  n.kind === 'object-definition' &&
                  originallySelected.has(n.id) &&
                  n.erc !== 'L_USER'
              )
              .map((n) => n.meta?.definition as ObjectDefinition)
              .filter(Boolean);
            const uniqueSelected = Array.from(
              new Map(
                selectedObjectDefs.map((def) => [def.externalReferenceCode, def])
              ).values()
            );

            if (uniqueSelected.length > 0) {
              log({
                phase: 'summary',
                resource: 'selective-import',
                status: 'running',
                message: `Running relationships, actions, layouts, and publish for ${uniqueSelected.length} recreated object(s)…`,
              });
              totalErrors += (await importRelationships(uniqueSelected, log)).errors;
              totalErrors += (await importAggregationFields(uniqueSelected, log)).errors;
              totalErrors += (await importObjectActions(uniqueSelected, log)).errors;
              totalErrors += (await importValidationRules(uniqueSelected, log)).errors;
              totalErrors += (await importLayoutsAndViews(uniqueSelected, log)).errors;
              totalErrors += await reconcileObjectFieldsBatch(uniqueSelected, log);
              totalErrors += (await publishObjectDefinitions(uniqueSelected, log)).errors;
            }
          }

          totalErrors += result.errors;
          break;
        }
        case 'relationships': {
          const allDefs = getAllDefinitionsForPhase(options.model, nodes);
          processed += nodes.length;
          options.onProgress?.(processed, total, 'Relationships');
          const result = await importRelationships(allDefs, log);
          totalErrors += result.errors;
          break;
        }
        case 'aggregation-fields': {
          const allDefs = getAllDefinitionsForPhase(options.model, nodes);
          processed += nodes.length;
          options.onProgress?.(processed, total, 'Aggregation fields');
          const result = await importAggregationFields(allDefs, log);
          totalErrors += result.errors;
          break;
        }
        case 'object-actions': {
          const allDefs = getAllDefinitionsForPhase(options.model, nodes);
          processed += nodes.length;
          options.onProgress?.(processed, total, 'Object actions');
          const result = await importObjectActions(allDefs, log);
          totalErrors += result.errors;
          break;
        }
        case 'validation-rules': {
          const allDefs = getAllDefinitionsForPhase(options.model, nodes);
          processed += nodes.length;
          options.onProgress?.(processed, total, 'Validation rules');
          const result = await importValidationRules(allDefs, log);
          totalErrors += result.errors;
          break;
        }
        case 'layouts-views': {
          const allDefs = getAllDefinitionsForPhase(options.model, nodes);
          processed += nodes.length;
          options.onProgress?.(processed, total, 'Layouts & views');
          const result = await importLayoutsAndViews(allDefs, log);
          totalErrors += result.errors;
          break;
        }
        case 'publish': {
          const publishDefs = nodes
            .filter((n) => n.kind === 'object-definition' && n.erc !== 'L_USER')
            .map((n) => n.meta?.definition as ObjectDefinition)
            .filter(Boolean);
          const unique = Array.from(
            new Map(publishDefs.map((d) => [d.externalReferenceCode, d])).values()
          );
          for (const def of unique) {
            processed += 1;
            options.onProgress?.(processed, total, def.name);
            assertNotAborted(signal);
          }
          totalErrors += await reconcileObjectFieldsBatch(unique, log);
          const result = await publishObjectDefinitions(unique, log);
          totalErrors += result.errors;
          break;
        }
        default:
          break;
      }
    }

    log({
      phase: 'summary',
      resource: 'selective-import',
      status: totalErrors > 0 ? 'error' : 'success',
      message:
        totalErrors > 0
          ? `Selective import finished with ${totalErrors} error(s).`
          : 'Selective import completed successfully.',
    });

    return { totalErrors, processed, aborted: false };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return { totalErrors, processed, aborted: true };
    }
    throw error;
  }
}

function getAllDefinitionsForPhase(
  model: ExportCatalogModel,
  nodes: ExportItemNode[]
): ObjectDefinition[] {
  const defs = definitionsFromObjectNodes(model, nodes);
  if (defs.length > 0) {
    return mergeWithFullDefinitions(model, defs);
  }
  return mergeWithFullDefinitions(model, uniqueDefinitions(nodes));
}

function mergeWithFullDefinitions(
  model: ExportCatalogModel,
  sliced: ObjectDefinition[]
): ObjectDefinition[] {
  const map = new Map<string, ObjectDefinition>();

  for (const def of sliced) {
    const fullNode = model.objects.find((o) => o.erc === def.externalReferenceCode);
    const full = (fullNode?.meta?.definition as ObjectDefinition | undefined) ?? def;

    if (!map.has(def.externalReferenceCode)) {
      map.set(def.externalReferenceCode, full);
      continue;
    }

    const existing = map.get(def.externalReferenceCode)!;
    map.set(def.externalReferenceCode, {
      ...existing,
      objectRelationships: [
        ...(existing.objectRelationships ?? []),
        ...(def.objectRelationships ?? []),
      ],
      objectActions: [...(existing.objectActions ?? []), ...(def.objectActions ?? [])],
      objectValidationRules: [
        ...(existing.objectValidationRules ?? []),
        ...(def.objectValidationRules ?? []),
      ],
      objectLayouts: [...(existing.objectLayouts ?? []), ...(def.objectLayouts ?? [])],
      objectViews: [...(existing.objectViews ?? []), ...(def.objectViews ?? [])],
      objectFields: [...(existing.objectFields ?? []), ...(def.objectFields ?? [])],
    });
  }

  return Array.from(map.values());
}

export function getMissingNodeIds(model: ExportCatalogModel): string[] {
  return model.allNodes
    .filter((n) => n.syncStatus === 'missing' && n.canCreate)
    .map((n) => n.id);
}

export function getUpdatableNodeIds(model: ExportCatalogModel): string[] {
  return model.allNodes
    .filter(
      (n) =>
        n.syncStatus !== 'unsupported' &&
        (n.syncStatus === 'partial' ||
          n.syncStatus === 'mismatch' ||
          (n.syncStatus === 'missing' && n.canUpdate))
    )
    .map((n) => n.id);
}
