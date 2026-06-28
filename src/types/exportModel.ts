export type PhaseId =
  | 'picklists'
  | 'system-user'
  | 'folders'
  | 'object-definitions'
  | 'relationships'
  | 'aggregation-fields'
  | 'object-actions'
  | 'validation-rules'
  | 'layouts-views'
  | 'publish';

export type ExportItemKind =
  | 'picklist'
  | 'picklist-entry'
  | 'object-folder'
  | 'object-definition'
  | 'object-field'
  | 'object-relationship'
  | 'object-action'
  | 'validation-rule'
  | 'object-layout'
  | 'object-view';

export type SyncStatus =
  | 'unknown'
  | 'scanning'
  | 'present'
  | 'missing'
  | 'partial'
  | 'mismatch'
  | 'unsupported';

export interface ExportItemNode {
  id: string;
  kind: ExportItemKind;
  label: string;
  erc?: string;
  batchId: string;
  sourceFile: string;
  parentId?: string;
  phase: PhaseId;
  group: string;
  syncStatus: SyncStatus;
  resolvedErc?: string;
  detail?: string;
  /** How the server item was matched during scan */
  matchedBy?: 'erc' | 'name' | 'key' | 'none';
  /** Short problem summary when syncStatus is mismatch */
  issue?: string;
  canCreate: boolean;
  canUpdate: boolean;
  unsupportedReason?: string;
  children: ExportItemNode[];
  /** Raw payload used by selective import */
  meta?: Record<string, unknown>;
}

export interface ExportBatchGroup {
  id: string;
  label: string;
  sourceFolder: string;
  items: ExportItemNode[];
}

export interface ExportCatalogModel {
  batches: ExportBatchGroup[];
  allNodes: ExportItemNode[];
  picklists: ExportItemNode[];
  folders: ExportItemNode[];
  objects: ExportItemNode[];
  summary: ExportCatalogSummary;
}

export interface ExportCatalogSummary {
  totalFiles: number;
  picklists: number;
  picklistEntries: number;
  folders: number;
  objects: number;
  fields: number;
  relationships: number;
  actions: number;
  validationRules: number;
  layouts: number;
  views: number;
}

export type StatusFilter =
  | 'all'
  | 'missing'
  | 'present'
  | 'partial'
  | 'mismatch'
  | 'unsupported';
