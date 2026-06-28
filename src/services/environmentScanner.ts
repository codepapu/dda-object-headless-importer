import { API, liferayGet } from '@/lib/liferayApi';
import { getLocalizedName } from '@/lib/resourceMatch';
import {
  applyMatchToNode,
  classifyResourceMatch,
  findServerItemByErcOrKey,
  findServerItemByErcOrName,
  type MatchClassification,
} from '@/lib/scanMatch';
import { buildExportCatalogModel } from '@/data/dynamicExportCatalog';
import type { ExportCatalogModel, ExportItemNode, SyncStatus } from '@/types/exportModel';
import type {
  ListTypeDefinition,
  ListTypeEntry,
  ObjectAction,
  ObjectDefinition,
  ObjectField,
  ObjectRelationship,
  ObjectValidationRule,
} from '@/types/liferay';
import { getResourceResolver } from '@/services/resourceResolver';

export interface ScanProgress {
  current: number;
  total: number;
  label: string;
}

function cloneModel(model: ExportCatalogModel): ExportCatalogModel {
  return JSON.parse(JSON.stringify(model)) as ExportCatalogModel;
}

function getNode(model: ExportCatalogModel, nodeId: string): ExportItemNode | undefined {
  return model.allNodes.find((item) => item.id === nodeId);
}

function applyClassification(
  model: ExportCatalogModel,
  nodeId: string,
  match: MatchClassification
): void {
  const node = getNode(model, nodeId);
  if (!node) {
    return;
  }
  applyMatchToNode(node, match);
  if (match.syncStatus === 'mismatch' || match.syncStatus === 'partial') {
    node.canUpdate = true;
  }
}

async function scanPicklist(
  model: ExportCatalogModel,
  node: ExportItemNode,
  resolver: ReturnType<typeof getResourceResolver>
): Promise<void> {
  const picklist = node.meta?.picklist as ListTypeDefinition;
  const lookup = await resolver.resolveListType(node.erc ?? '', picklist.name);

  const parentMatch = classifyResourceMatch({
    found: Boolean(lookup.found && lookup.resolved),
    matchedBy: lookup.matchedBy,
    resourceType: 'Picklist',
    resourceLabel: picklist.name,
    exportErc: node.erc,
    exportName: picklist.name,
    serverErc: lookup.resolved?.externalReferenceCode,
    serverName: lookup.resolved?.name,
  });

  if (!lookup.found || !lookup.resolved) {
    applyClassification(model, node.id, parentMatch);
    node.children.forEach((child) =>
      applyClassification(model, child.id, {
        syncStatus: 'missing',
        matchedBy: 'none',
        detail: 'Parent picklist missing on server',
        issue: 'Cannot verify entry — parent picklist not found',
      })
    );
    return;
  }

  const resolvedErc = lookup.resolved.externalReferenceCode;
  const serverEntries = lookup.resolved.listTypeEntries ?? [];
  let missingEntries = 0;
  let mismatchEntries = 0;

  for (const child of node.children) {
    const entry = child.meta?.entry as ListTypeEntry;
    const { item: serverEntry, matchedBy } = findServerItemByErcOrKey(
      serverEntries,
      entry.externalReferenceCode,
      entry.key
    );

    const entryMatch = classifyResourceMatch({
      found: Boolean(serverEntry),
      matchedBy,
      resourceType: 'Picklist entry',
      resourceLabel: entry.name || entry.key,
      exportErc: entry.externalReferenceCode ?? entry.key,
      exportName: entry.name || entry.key,
      serverErc: serverEntry?.externalReferenceCode,
      serverName: serverEntry?.name ?? serverEntry?.key,
    });

    applyClassification(model, child.id, {
      ...entryMatch,
      resolvedErc,
    });

    if (entryMatch.syncStatus === 'missing') {
      missingEntries += 1;
    } else if (entryMatch.syncStatus === 'mismatch') {
      mismatchEntries += 1;
    }
  }

  if (missingEntries > 0) {
    applyClassification(model, node.id, {
      syncStatus: 'partial',
      matchedBy: parentMatch.matchedBy,
      resolvedErc,
      detail: `${missingEntries} entries missing — can update`,
      issue: parentMatch.issue,
    });
    node.canUpdate = true;
  } else if (parentMatch.syncStatus === 'mismatch' || mismatchEntries > 0) {
    applyClassification(model, node.id, {
      syncStatus: 'mismatch',
      matchedBy: parentMatch.matchedBy,
      resolvedErc,
      detail:
        mismatchEntries > 0
          ? `${parentMatch.detail} · ${mismatchEntries} entries have ERC/key conflicts`
          : parentMatch.detail,
      issue:
        parentMatch.issue ??
        'Some entries exist under the same key/name but with a different ERC',
    });
    node.canUpdate = true;
  } else {
    applyClassification(model, node.id, { ...parentMatch, resolvedErc });
  }
}

async function scanFolder(
  model: ExportCatalogModel,
  node: ExportItemNode,
  resolver: ReturnType<typeof getResourceResolver>
): Promise<void> {
  const folder = node.meta?.folder as { name: string; externalReferenceCode: string; label?: Record<string, string> };
  const lookup = await resolver.resolveObjectFolder(node.erc ?? '', folder.name);

  const match = classifyResourceMatch({
    found: Boolean(lookup.found && lookup.resolved),
    matchedBy: lookup.matchedBy,
    resourceType: 'Object folder',
    resourceLabel: node.label,
    exportErc: node.erc,
    exportName: folder.label ?? folder.name,
    serverErc: lookup.resolved?.externalReferenceCode,
    serverName: lookup.resolved?.label ?? lookup.resolved?.name,
  });

  applyClassification(model, node.id, match);
}

async function scanObjectChild(
  model: ExportCatalogModel,
  child: ExportItemNode,
  resolvedObjectErc: string
): Promise<SyncStatus> {
  switch (child.kind) {
    case 'object-field': {
      const field = child.meta?.field as ObjectField;
      const page = await liferayGet<{ items?: ObjectField[] }>(
        API.objectFields(resolvedObjectErc)
      );
      const items = page?.items ?? [];
      const { item: serverField, matchedBy } = findServerItemByErcOrName(
        items,
        field.externalReferenceCode,
        field.name
      );

      const match = classifyResourceMatch({
        found: Boolean(serverField),
        matchedBy,
        resourceType: 'Field',
        resourceLabel: field.name,
        exportErc: field.externalReferenceCode,
        exportName: field.name,
        serverErc: serverField?.externalReferenceCode,
        serverName: serverField?.name,
      });

      applyClassification(model, child.id, { ...match, resolvedErc: resolvedObjectErc });
      return match.syncStatus;
    }
    case 'object-relationship': {
      const relationship = child.meta?.relationship as ObjectRelationship;
      const page = await liferayGet<{ items?: ObjectRelationship[] }>(
        API.objectRelationships(resolvedObjectErc)
      );
      const items = page?.items ?? [];
      const { item: serverItem, matchedBy } = findServerItemByErcOrName(
        items,
        relationship.externalReferenceCode,
        relationship.name
      );

      const match = classifyResourceMatch({
        found: Boolean(serverItem),
        matchedBy,
        resourceType: 'Relationship',
        resourceLabel: relationship.name,
        exportErc: relationship.externalReferenceCode,
        exportName: relationship.name,
        serverErc: serverItem?.externalReferenceCode,
        serverName: serverItem?.name,
      });

      applyClassification(model, child.id, { ...match, resolvedErc: resolvedObjectErc });
      return match.syncStatus;
    }
    case 'object-action': {
      const action = child.meta?.action as ObjectAction;
      if (action.objectActionExecutorKey === 'groovy') {
        applyClassification(model, child.id, {
          syncStatus: 'unsupported',
          matchedBy: 'none',
          detail: child.unsupportedReason ?? 'Groovy actions cannot be imported via Headless API',
        });
        return 'unsupported';
      }

      const page = await liferayGet<{ items?: ObjectAction[] }>(
        API.objectActions(resolvedObjectErc)
      );
      const items = page?.items ?? [];
      const { item: serverItem, matchedBy } = findServerItemByErcOrName(
        items,
        action.externalReferenceCode,
        action.name
      );

      const match = classifyResourceMatch({
        found: Boolean(serverItem),
        matchedBy,
        resourceType: 'Action',
        resourceLabel: action.name,
        exportErc: action.externalReferenceCode,
        exportName: action.name,
        serverErc: serverItem?.externalReferenceCode,
        serverName: serverItem?.name,
      });

      applyClassification(model, child.id, { ...match, resolvedErc: resolvedObjectErc });
      return match.syncStatus;
    }
    case 'validation-rule': {
      const rule = child.meta?.rule as ObjectValidationRule;
      const ruleName = getLocalizedName(rule.name as string | Record<string, string>);
      if (rule.engine === 'groovy') {
        applyClassification(model, child.id, {
          syncStatus: 'unsupported',
          matchedBy: 'none',
          detail: child.unsupportedReason ?? 'Groovy validations cannot be imported via Headless API',
        });
        return 'unsupported';
      }

      const page = await liferayGet<{ items?: ObjectValidationRule[] }>(
        API.objectValidationRules(resolvedObjectErc)
      );
      const items = page?.items ?? [];
      const { item: serverItem, matchedBy } = findServerItemByErcOrName(
        items.map((item) => ({
          ...item,
          name: getLocalizedName(item.name as string | Record<string, string>),
        })),
        rule.externalReferenceCode,
        ruleName
      );

      const match = classifyResourceMatch({
        found: Boolean(serverItem),
        matchedBy,
        resourceType: 'Validation rule',
        resourceLabel: ruleName,
        exportErc: rule.externalReferenceCode,
        exportName: ruleName,
        serverErc: serverItem?.externalReferenceCode,
        serverName: serverItem?.name,
      });

      applyClassification(model, child.id, { ...match, resolvedErc: resolvedObjectErc });
      return match.syncStatus;
    }
    case 'object-layout': {
      const layout = child.meta?.layout as {
        externalReferenceCode?: string;
        name?: { en_US?: string };
      };
      const layoutName = layout.name?.en_US ?? 'Default';
      const page = await liferayGet<{
        items?: Array<{ name?: { en_US?: string }; externalReferenceCode?: string }>;
      }>(API.objectLayouts(resolvedObjectErc));
      const items = (page?.items ?? []).map((item) => ({
        externalReferenceCode: item.externalReferenceCode,
        name: item.name?.en_US ?? 'Default',
      }));
      const { item: serverItem, matchedBy } = findServerItemByErcOrName(
        items,
        layout.externalReferenceCode,
        layoutName
      );

      const match = classifyResourceMatch({
        found: Boolean(serverItem),
        matchedBy,
        resourceType: 'Layout',
        resourceLabel: layoutName,
        exportErc: layout.externalReferenceCode,
        exportName: layoutName,
        serverErc: serverItem?.externalReferenceCode,
        serverName: serverItem?.name,
      });

      applyClassification(model, child.id, { ...match, resolvedErc: resolvedObjectErc });
      return match.syncStatus;
    }
    case 'object-view': {
      const view = child.meta?.view as { externalReferenceCode?: string; name?: { en_US?: string } };
      const viewName = view.name?.en_US ?? 'Default';
      const page = await liferayGet<{
        items?: Array<{ name?: { en_US?: string }; externalReferenceCode?: string }>;
      }>(API.objectViews(resolvedObjectErc));
      const items = (page?.items ?? []).map((item) => ({
        externalReferenceCode: item.externalReferenceCode,
        name: item.name?.en_US ?? 'Default',
      }));
      const { item: serverItem, matchedBy } = findServerItemByErcOrName(
        items,
        view.externalReferenceCode,
        viewName
      );

      const match = classifyResourceMatch({
        found: Boolean(serverItem),
        matchedBy,
        resourceType: 'View',
        resourceLabel: viewName,
        exportErc: view.externalReferenceCode,
        exportName: viewName,
        serverErc: serverItem?.externalReferenceCode,
        serverName: serverItem?.name,
      });

      applyClassification(model, child.id, { ...match, resolvedErc: resolvedObjectErc });
      return match.syncStatus;
    }
    default:
      return 'unknown';
  }
}

function rollupObjectStatus(childStatuses: SyncStatus[], objectMatch: MatchClassification): SyncStatus {
  if (objectMatch.syncStatus === 'mismatch') {
    return 'mismatch';
  }
  if (childStatuses.includes('mismatch')) {
    return 'mismatch';
  }
  if (childStatuses.includes('missing')) {
    return childStatuses.includes('present') || childStatuses.includes('partial')
      ? 'partial'
      : 'missing';
  }
  return objectMatch.syncStatus;
}

async function scanObject(
  model: ExportCatalogModel,
  node: ExportItemNode,
  resolver: ReturnType<typeof getResourceResolver>
): Promise<void> {
  const definition = node.meta?.definition as ObjectDefinition;
  const lookup = await resolver.resolveObjectDefinition(node.erc ?? '', definition.name);

  const objectMatch = classifyResourceMatch({
    found: Boolean(lookup.found && lookup.resolved),
    matchedBy: lookup.matchedBy,
    resourceType: 'Object',
    resourceLabel: definition.name,
    exportErc: node.erc,
    exportName: definition.name,
    serverErc: lookup.resolved?.externalReferenceCode,
    serverName: lookup.resolved?.name,
  });

  if (!lookup.found || !lookup.resolved) {
    applyClassification(model, node.id, objectMatch);
    for (const child of node.children) {
      if (child.syncStatus !== 'unsupported') {
        applyClassification(model, child.id, {
          syncStatus: 'missing',
          matchedBy: 'none',
          detail: 'Parent object missing on server',
          issue: 'Cannot verify child — parent object not found',
        });
      }
    }
    return;
  }

  const resolvedErc = lookup.resolvedErc;
  const childStatuses: SyncStatus[] = [];

  for (const child of node.children) {
    if (child.syncStatus === 'unsupported') {
      continue;
    }
    const status = await scanObjectChild(model, child, resolvedErc);
    childStatuses.push(status);
  }

  const rolledUp = rollupObjectStatus(childStatuses, objectMatch);
  const mismatchChildren = childStatuses.filter((s) => s === 'mismatch').length;
  const missingChildren = childStatuses.filter((s) => s === 'missing').length;

  let detail = objectMatch.detail;
  let issue = objectMatch.issue;

  if (rolledUp === 'mismatch' && objectMatch.syncStatus !== 'mismatch' && mismatchChildren > 0) {
    detail = `${objectMatch.detail} · ${mismatchChildren} child item(s) have name/ERC conflicts`;
    issue = 'Child resources exist on server under the same name but different ERC';
  } else if (rolledUp === 'partial' && missingChildren > 0) {
    detail = `${objectMatch.detail} · ${missingChildren} child item(s) missing`;
    node.canUpdate = true;
  } else if (rolledUp === 'mismatch') {
    detail = objectMatch.detail;
    issue = objectMatch.issue;
    node.canUpdate = true;
  }

  applyClassification(model, node.id, {
    syncStatus: rolledUp,
    matchedBy: objectMatch.matchedBy,
    resolvedErc,
    detail,
    issue,
  });
}

export async function scanEnvironment(
  onProgress?: (progress: ScanProgress) => void
): Promise<ExportCatalogModel> {
  const resolver = getResourceResolver();
  resolver.invalidateCache();

  const model = cloneModel(buildExportCatalogModel());
  const scanTargets = [...model.picklists, ...model.folders, ...model.objects];

  let current = 0;
  for (const node of scanTargets) {
    current += 1;
    onProgress?.({ current, total: scanTargets.length, label: node.label });
    node.syncStatus = 'scanning';

    if (node.kind === 'picklist') {
      await scanPicklist(model, node, resolver);
    } else if (node.kind === 'object-folder') {
      await scanFolder(model, node, resolver);
    } else if (node.kind === 'object-definition') {
      await scanObject(model, node, resolver);
    }
  }

  return model;
}

export function countByStatus(model: ExportCatalogModel) {
  const nodes = model.allNodes;
  return {
    present: nodes.filter((n) => n.syncStatus === 'present').length,
    missing: nodes.filter((n) => n.syncStatus === 'missing').length,
    partial: nodes.filter((n) => n.syncStatus === 'partial').length,
    mismatch: nodes.filter((n) => n.syncStatus === 'mismatch').length,
    unsupported: nodes.filter((n) => n.syncStatus === 'unsupported').length,
    unknown: nodes.filter((n) => n.syncStatus === 'unknown').length,
  };
}

export function getMismatchNodes(model: ExportCatalogModel): ExportItemNode[] {
  return model.allNodes.filter((n) => n.syncStatus === 'mismatch');
}
