import type {
  ExportBatchGroup,
  ExportCatalogModel,
  ExportCatalogSummary,
  ExportItemNode,
} from '@/types/exportModel';
import type {
  ListTypeDefinition,
  ListTypeEntry,
  ObjectAction,
  ObjectDefinition,
  ObjectField,
  ObjectFolder,
  ObjectRelationship,
  ObjectValidationRule,
} from '@/types/liferay';
import type { PhaseId } from '@/types/exportModel';
import { getLocalizedName } from '@/lib/resourceMatch';
import { resolveFolderSeed } from '@/lib/folderMetadata';
import {
  isRelationshipDependentAggregationField,
  isRelationshipField,
  stripSystemFields,
} from '@/lib/payloadSanitizer';

const exportModules = import.meta.glob(
  '../../exports/**/*.json',
  { eager: true, import: 'default' }
) as Record<string, ListTypeDefinition | ObjectDefinition>;

function getBatchFromPath(path: string): string {
  const match = path.match(/exports\/([^/]+)\//);
  return match?.[1] ?? 'unknown';
}

function getFileName(path: string): string {
  return path.split('/').pop() ?? path;
}

function humanizeErc(erc: string): string {
  return erc
    .replace(/-/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function isPicklistExport(data: ListTypeDefinition | ObjectDefinition): data is ListTypeDefinition {
  return Array.isArray((data as ListTypeDefinition).listTypeEntries);
}

function isObjectExport(data: ListTypeDefinition | ObjectDefinition | ObjectFolder): data is ObjectDefinition {
  return Array.isArray((data as ObjectDefinition).objectFields);
}

function isObjectFolderExport(
  data: ListTypeDefinition | ObjectDefinition | ObjectFolder
): data is ObjectFolder {
  if (isPicklistExport(data) || isObjectExport(data)) {
    return false;
  }
  const folder = data as ObjectFolder;
  return Boolean(folder.externalReferenceCode && folder.name);
}

function nodeId(...parts: string[]): string {
  return parts.join('::');
}

function buildPicklistEntryNodes(
  picklist: ExportItemNode,
  entries: ListTypeEntry[]
): ExportItemNode[] {
  return entries.map((entry) => ({
    id: nodeId('picklist-entry', picklist.erc ?? picklist.id, entry.key),
    kind: 'picklist-entry' as const,
    label: entry.name || entry.key,
    erc: entry.externalReferenceCode ?? entry.key,
    batchId: picklist.batchId,
    sourceFile: picklist.sourceFile,
    parentId: picklist.id,
    phase: 'picklists' as PhaseId,
    group: 'Picklist Entries',
    syncStatus: 'unknown' as const,
    canCreate: true,
    canUpdate: true,
    children: [],
    meta: { picklistErc: picklist.erc, entry },
  }));
}

function buildFieldNodes(
  objectNode: ExportItemNode,
  definition: ObjectDefinition
): ExportItemNode[] {
  const fields = stripSystemFields(definition.objectFields ?? []).filter(
    (field) => !isRelationshipField(field) && !isRelationshipDependentAggregationField(field)
  );

  return fields.map((field) => fieldNode(objectNode, field, 'object-field', 'Fields', 'object-definitions'));
}

function buildAggregationFieldNodes(
  objectNode: ExportItemNode,
  definition: ObjectDefinition
): ExportItemNode[] {
  const fields = (definition.objectFields ?? []).filter(
    (field) => isRelationshipField(field) || isRelationshipDependentAggregationField(field)
  );

  return fields.map((field) =>
    fieldNode(objectNode, field, 'object-field', 'Aggregation / Relationship Fields', 'aggregation-fields')
  );
}

function fieldNode(
  objectNode: ExportItemNode,
  field: ObjectField,
  kind: ExportItemNode['kind'],
  group: string,
  phase: PhaseId
): ExportItemNode {
  return {
    id: nodeId('field', objectNode.erc ?? objectNode.id, field.name),
    kind,
    label: `${field.name} (${field.businessType ?? field.type ?? 'field'})`,
    erc: field.externalReferenceCode,
    batchId: objectNode.batchId,
    sourceFile: objectNode.sourceFile,
    parentId: objectNode.id,
    phase,
    group,
    syncStatus: 'unknown',
    canCreate: true,
    canUpdate: false,
    children: [],
    meta: { objectErc: objectNode.erc, objectName: objectNode.meta?.objectName, field },
  };
}

function buildRelationshipNodes(
  objectNode: ExportItemNode,
  relationships: ObjectRelationship[]
): ExportItemNode[] {
  return relationships.map((relationship) => ({
    id: nodeId('relationship', objectNode.erc ?? '', relationship.name),
    kind: 'object-relationship' as const,
    label: `${relationship.name} (${relationship.type})`,
    erc: relationship.externalReferenceCode,
    batchId: objectNode.batchId,
    sourceFile: objectNode.sourceFile,
    parentId: objectNode.id,
    phase: 'relationships' as PhaseId,
    group: 'Relationships',
    syncStatus: 'unknown' as const,
    canCreate: true,
    canUpdate: false,
    children: [],
    meta: {
      objectErc: objectNode.erc,
      objectName: objectNode.meta?.objectName,
      relationship,
    },
  }));
}

function buildActionNodes(
  objectNode: ExportItemNode,
  actions: ObjectAction[]
): ExportItemNode[] {
  return actions.map((action) => {
    const isGroovy = action.objectActionExecutorKey === 'groovy';
    return {
      id: nodeId('action', objectNode.erc ?? '', action.name),
      kind: 'object-action' as const,
      label: `${action.name} [${action.objectActionExecutorKey ?? 'executor'}]`,
      erc: action.externalReferenceCode,
      batchId: objectNode.batchId,
      sourceFile: objectNode.sourceFile,
      parentId: objectNode.id,
      phase: 'object-actions' as PhaseId,
      group: 'Actions & Executors',
      syncStatus: isGroovy ? 'unsupported' : 'unknown',
      canCreate: !isGroovy,
      canUpdate: false,
      unsupportedReason: isGroovy ? 'Groovy actions cannot be imported via Headless API' : undefined,
      children: [],
      meta: { objectErc: objectNode.erc, objectName: objectNode.meta?.objectName, action },
    };
  });
}

function buildValidationNodes(
  objectNode: ExportItemNode,
  rules: ObjectValidationRule[]
): ExportItemNode[] {
  return rules.map((rule) => {
    const ruleName = getLocalizedName(rule.name as string | Record<string, string>) || rule.externalReferenceCode || 'rule';
    const isGroovy = rule.engine === 'groovy';
    return {
      id: nodeId('validation', objectNode.erc ?? '', rule.externalReferenceCode ?? ruleName),
      kind: 'validation-rule' as const,
      label: ruleName,
      erc: rule.externalReferenceCode,
      batchId: objectNode.batchId,
      sourceFile: objectNode.sourceFile,
      parentId: objectNode.id,
      phase: 'validation-rules' as PhaseId,
      group: 'Validation Rules',
      syncStatus: isGroovy ? 'unsupported' : 'unknown',
      canCreate: !isGroovy,
      canUpdate: false,
      unsupportedReason: isGroovy ? 'Groovy validations cannot be imported via Headless API' : undefined,
      children: [],
      meta: { objectErc: objectNode.erc, objectName: objectNode.meta?.objectName, rule },
    };
  });
}

function buildLayoutNodes(
  objectNode: ExportItemNode,
  layouts: Record<string, unknown>[]
): ExportItemNode[] {
  return layouts.map((layout, index) => {
    const layoutRecord = layout as { name?: { en_US?: string }; externalReferenceCode?: string };
    const layoutName = layoutRecord.name?.en_US ?? 'Default';
    return {
      id: nodeId('layout', objectNode.erc ?? '', layoutRecord.externalReferenceCode ?? layoutName ?? String(index)),
      kind: 'object-layout' as const,
      label: layoutName,
      erc: layoutRecord.externalReferenceCode,
      batchId: objectNode.batchId,
      sourceFile: objectNode.sourceFile,
      parentId: objectNode.id,
      phase: 'layouts-views' as PhaseId,
      group: 'Layouts',
      syncStatus: 'unknown' as const,
      canCreate: true,
      canUpdate: false,
      children: [],
      meta: { objectErc: objectNode.erc, objectName: objectNode.meta?.objectName, layout },
    };
  });
}

function buildViewNodes(
  objectNode: ExportItemNode,
  views: Record<string, unknown>[]
): ExportItemNode[] {
  return views.map((view, index) => {
    const viewRecord = view as { name?: { en_US?: string }; externalReferenceCode?: string };
    const viewName = viewRecord.name?.en_US ?? 'Default';
    return {
      id: nodeId('view', objectNode.erc ?? '', viewRecord.externalReferenceCode ?? viewName ?? String(index)),
      kind: 'object-view' as const,
      label: viewName,
      erc: viewRecord.externalReferenceCode,
      batchId: objectNode.batchId,
      sourceFile: objectNode.sourceFile,
      parentId: objectNode.id,
      phase: 'layouts-views' as PhaseId,
      group: 'Views',
      syncStatus: 'unknown' as const,
      canCreate: true,
      canUpdate: false,
      children: [],
      meta: { objectErc: objectNode.erc, objectName: objectNode.meta?.objectName, view },
    };
  });
}

function buildObjectNode(
  batchId: string,
  sourceFile: string,
  definition: ObjectDefinition
): ExportItemNode {
  const erc = definition.externalReferenceCode;
  const objectNode: ExportItemNode = {
    id: nodeId('object', erc),
    kind: 'object-definition',
    label: definition.name || erc,
    erc,
    batchId,
    sourceFile,
    phase: definition.externalReferenceCode === 'L_USER' ? 'system-user' : 'object-definitions',
    group: definition.objectFolderExternalReferenceCode ?? 'Objects',
    syncStatus: 'unknown',
    canCreate: true,
    canUpdate: true,
    children: [],
    meta: {
      objectName: definition.name,
      definition,
      folderErc: definition.objectFolderExternalReferenceCode,
    },
  };

  const childGroups: ExportItemNode[] = [
    ...buildFieldNodes(objectNode, definition),
    ...buildAggregationFieldNodes(objectNode, definition),
    ...buildRelationshipNodes(objectNode, definition.objectRelationships ?? []),
    ...buildActionNodes(objectNode, definition.objectActions ?? []),
    ...buildValidationNodes(objectNode, definition.objectValidationRules ?? []),
    ...buildLayoutNodes(objectNode, definition.objectLayouts ?? []),
    ...buildViewNodes(objectNode, definition.objectViews ?? []),
  ];

  objectNode.children = childGroups;
  return objectNode;
}

function buildPicklistNode(
  batchId: string,
  sourceFile: string,
  picklist: ListTypeDefinition
): ExportItemNode {
  const node: ExportItemNode = {
    id: nodeId('picklist', picklist.externalReferenceCode),
    kind: 'picklist',
    label: picklist.name || picklist.externalReferenceCode,
    erc: picklist.externalReferenceCode,
    batchId,
    sourceFile,
    phase: 'picklists',
    group: 'Picklists',
    syncStatus: 'unknown',
    canCreate: true,
    canUpdate: true,
    children: [],
    meta: { picklist },
  };

  node.children = buildPicklistEntryNodes(node, picklist.listTypeEntries ?? []);
  return node;
}

function deriveFolderNodes(
  objects: ObjectDefinition[],
  explicitFolders: Map<string, ObjectFolder>
): ExportItemNode[] {
  const folderMap = new Map<string, ExportItemNode>();

  for (const definition of objects) {
    const erc = definition.objectFolderExternalReferenceCode;
    if (!erc || folderMap.has(erc)) {
      continue;
    }

    const explicit = explicitFolders.get(erc);
    const folder: ObjectFolder = explicit ?? resolveFolderSeed(erc);

    folderMap.set(erc, {
      id: nodeId('folder', erc),
      kind: 'object-folder',
      label: folder.label?.en_US ?? folder.name ?? humanizeErc(erc),
      erc,
      batchId: 'derived-folders',
      sourceFile: explicit ? 'Object_Folder export' : '',
      phase: 'folders',
      group: 'Object Folders',
      syncStatus: 'unknown',
      canCreate: true,
      canUpdate: false,
      children: [],
      meta: { folder },
    });
  }

  for (const [erc, folder] of explicitFolders) {
    if (folderMap.has(erc)) {
      continue;
    }

    folderMap.set(erc, {
      id: nodeId('folder', erc),
      kind: 'object-folder',
      label: folder.label?.en_US ?? folder.name,
      erc,
      batchId: 'derived-folders',
      sourceFile: 'Object_Folder export',
      phase: 'folders',
      group: 'Object Folders',
      syncStatus: 'unknown',
      canCreate: true,
      canUpdate: false,
      children: [],
      meta: { folder },
    });
  }

  return Array.from(folderMap.values()).sort((a, b) => a.label.localeCompare(b.label));
}

function flattenNodes(nodes: ExportItemNode[]): ExportItemNode[] {
  const result: ExportItemNode[] = [];

  const walk = (node: ExportItemNode) => {
    result.push(node);
    node.children.forEach(walk);
  };

  nodes.forEach(walk);
  return result;
}

function buildSummary(allNodes: ExportItemNode[]): ExportCatalogSummary {
  const count = (kind: ExportItemNode['kind']) =>
    allNodes.filter((node) => node.kind === kind).length;

  return {
    totalFiles: Object.keys(exportModules).length,
    picklists: count('picklist'),
    picklistEntries: count('picklist-entry'),
    folders: count('object-folder'),
    objects: count('object-definition'),
    fields: allNodes.filter((n) => n.kind === 'object-field' && n.phase === 'object-definitions').length,
    relationships: count('object-relationship'),
    actions: count('object-action'),
    validationRules: count('validation-rule'),
    layouts: count('object-layout'),
    views: count('object-view'),
  };
}

let cachedModel: ExportCatalogModel | null = null;

export function buildExportCatalogModel(): ExportCatalogModel {
  if (cachedModel) {
    return cachedModel;
  }

  const batchMap = new Map<string, ExportBatchGroup>();
  const explicitFolders = new Map<string, ObjectFolder>();

  for (const [path, raw] of Object.entries(exportModules)) {
    const batchId = getBatchFromPath(path);
    const sourceFile = getFileName(path);
    const data = structuredClone(raw) as ListTypeDefinition | ObjectDefinition | ObjectFolder;

    if (isObjectFolderExport(data)) {
      explicitFolders.set(data.externalReferenceCode, data);
      continue;
    }

    if (!batchMap.has(batchId)) {
      batchMap.set(batchId, {
        id: batchId,
        label: humanizeErc(batchId),
        sourceFolder: batchId,
        items: [],
      });
    }

    const batch = batchMap.get(batchId)!;

    if (isPicklistExport(data)) {
      batch.items.push(buildPicklistNode(batchId, sourceFile, data));
      continue;
    }

    if (isObjectExport(data)) {
      batch.items.push(buildObjectNode(batchId, sourceFile, data));
    }
  }

  const batches = Array.from(batchMap.values())
    .map((batch) => ({
      ...batch,
      items: batch.items.sort((a, b) => a.label.localeCompare(b.label)),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const objects = batches
    .flatMap((batch) => batch.items)
    .filter((item) => item.kind === 'object-definition');

  const folderNodes = deriveFolderNodes(
    objects.map((node) => node.meta?.definition as ObjectDefinition).filter(Boolean),
    explicitFolders
  );

  const picklists = batches
    .flatMap((batch) => batch.items)
    .filter((item) => item.kind === 'picklist');

  const topLevel = [
    ...picklists,
    ...folderNodes,
    ...objects,
  ];

  const allNodes = flattenNodes(topLevel);
  const summary = buildSummary(allNodes);

  cachedModel = {
    batches,
    allNodes,
    picklists,
    folders: folderNodes,
    objects,
    summary,
  };

  return cachedModel;
}

export function getExportNodesByPhase(phase: PhaseId): ExportItemNode[] {
  return buildExportCatalogModel().allNodes.filter((node) => node.phase === phase);
}

export function getNodeById(id: string): ExportItemNode | undefined {
  return buildExportCatalogModel().allNodes.find((node) => node.id === id);
}

export function getListTypeDefinitionsFromModel(): ListTypeDefinition[] {
  return buildExportCatalogModel()
    .picklists.map((node) => node.meta?.picklist as ListTypeDefinition)
    .filter(Boolean);
}

export function getObjectDefinitionsFromModel(): ObjectDefinition[] {
  return buildExportCatalogModel()
    .objects.map((node) => node.meta?.definition as ObjectDefinition)
    .filter(Boolean);
}

export function getSystemUserFromModel(): ObjectDefinition | undefined {
  return getObjectDefinitionsFromModel().find((d) => d.externalReferenceCode === 'L_USER');
}

export function getObjectFoldersFromModel(): ObjectFolder[] {
  return buildExportCatalogModel()
    .folders.map((node) => node.meta?.folder as ObjectFolder)
    .filter(Boolean);
}

export function getNonSystemObjectsFromModel(): ObjectDefinition[] {
  return getObjectDefinitionsFromModel().filter((d) => d.externalReferenceCode !== 'L_USER');
}

export function invalidateExportCatalogCache(): void {
  cachedModel = null;
}
