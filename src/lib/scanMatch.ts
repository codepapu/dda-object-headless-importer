import type { SyncStatus } from '@/types/exportModel';
import { getLocalizedName, normalizeMatchKey } from '@/lib/resourceMatch';

export type MatchKind = 'erc' | 'name' | 'key' | 'none';

export interface MatchClassification {
  syncStatus: SyncStatus;
  matchedBy: MatchKind;
  resolvedErc?: string;
  detail: string;
  issue?: string;
}

function namesEquivalent(
  a: string | Record<string, string> | undefined,
  b: string | Record<string, string> | undefined
): boolean {
  const left = normalizeMatchKey(getLocalizedName(a));
  const right = normalizeMatchKey(getLocalizedName(b));
  if (!left || !right) {
    return true;
  }
  return left === right;
}

function ercsDiffer(exportErc?: string, serverErc?: string): boolean {
  if (!exportErc || !serverErc) {
    return false;
  }
  return exportErc !== serverErc;
}

/**
 * Classifies scan result when a resource was looked up by ERC first, then by name/key.
 * Surfaces cross-environment problems (same name, different ERC, etc.).
 */
export function classifyResourceMatch(params: {
  found: boolean;
  matchedBy: MatchKind;
  resourceType: string;
  resourceLabel: string;
  exportErc?: string;
  exportName?: string | Record<string, string>;
  serverErc?: string;
  serverName?: string | Record<string, string>;
}): MatchClassification {
  const {
    found,
    matchedBy,
    resourceLabel,
    exportErc,
    exportName,
    serverErc,
    serverName,
  } = params;

  if (!found || matchedBy === 'none') {
    return {
      syncStatus: 'missing',
      matchedBy: 'none',
      detail: `Not found on this server`,
      issue: `"${resourceLabel}" needs to be added`,
    };
  }

  const exportNameText = getLocalizedName(exportName) || resourceLabel;
  const serverNameText = getLocalizedName(serverName) || resourceLabel;

  if (matchedBy === 'erc') {
    if (exportName && serverName && !namesEquivalent(exportName, serverName)) {
      return {
        syncStatus: 'mismatch',
        matchedBy: 'erc',
        resolvedErc: serverErc,
        detail: `Same internal ID but different display name`,
        issue: `"${exportNameText}" on export vs "${serverNameText}" on server — review before import`,
      };
    }

    return {
      syncStatus: 'present',
      matchedBy: 'erc',
      resolvedErc: serverErc,
      detail: 'Already on server',
    };
  }

  // Matched by list option key — same logical item; internal ID difference is not a user-facing problem
  if (matchedBy === 'key') {
    return {
      syncStatus: 'present',
      matchedBy: 'key',
      resolvedErc: serverErc,
      detail: `"${exportNameText}" already exists on server`,
    };
  }

  if (ercsDiffer(exportErc, serverErc)) {
    return {
      syncStatus: 'mismatch',
      matchedBy,
      resolvedErc: serverErc,
      detail: `Same name on server — will link to existing item`,
      issue: `"${exportNameText}" already exists on this server. Import will use the existing copy.`,
    };
  }

  return {
    syncStatus: 'present',
    matchedBy,
    resolvedErc: serverErc,
    detail: 'Already on server',
  };
}

export interface ErcNameServerItem {
  externalReferenceCode?: string;
  name?: string;
  label?: Record<string, string>;
  key?: string;
}

export function findServerItemByErcOrName<T extends ErcNameServerItem>(
  items: T[],
  exportErc?: string,
  exportName?: string
): { item?: T; matchedBy: MatchKind } {
  if (exportErc) {
    const byErc = items.find((item) => item.externalReferenceCode === exportErc);
    if (byErc) {
      return { item: byErc, matchedBy: 'erc' };
    }
  }

  if (exportName) {
    const normalized = normalizeMatchKey(exportName);
    const byName = items.find((item) => {
      const itemName = normalizeMatchKey(item.name ?? '');
      const itemLabel = normalizeMatchKey(getLocalizedName(item.label));
      return itemName === normalized || itemLabel === normalized;
    });
    if (byName) {
      return { item: byName, matchedBy: 'name' };
    }
  }

  return { matchedBy: 'none' };
}

export function findServerItemByErcOrKey<T extends ErcNameServerItem>(
  items: T[],
  exportErc?: string,
  exportKey?: string
): { item?: T; matchedBy: MatchKind } {
  if (exportKey) {
    const byKey = items.find((item) => item.key === exportKey);
    if (byKey) {
      return { item: byKey, matchedBy: 'key' };
    }
  }

  if (exportErc) {
    const byErc = items.find((item) => item.externalReferenceCode === exportErc);
    if (byErc) {
      return { item: byErc, matchedBy: 'erc' };
    }
  }

  return { matchedBy: 'none' };
}

export function applyMatchToNode(
  node: { syncStatus: SyncStatus; resolvedErc?: string; detail?: string; issue?: string; matchedBy?: MatchKind },
  match: MatchClassification
): void {
  node.syncStatus = match.syncStatus;
  node.matchedBy = match.matchedBy;
  if (match.resolvedErc) {
    node.resolvedErc = match.resolvedErc;
  }
  node.detail = match.detail;
  if (match.issue) {
    node.issue = match.issue;
  }
}
