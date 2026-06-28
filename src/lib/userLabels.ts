import type { ExportItemKind, SyncStatus } from '@/types/exportModel';

/** Plain-language labels for business users */
export const STATUS_LABEL: Record<SyncStatus, string> = {
  unknown: 'Not checked yet',
  scanning: 'Checking…',
  present: 'Already on server',
  missing: 'Needs to be added',
  partial: 'Partly on server',
  mismatch: 'Same name — will link',
  unsupported: 'Needs manual setup',
};

export const STATUS_HELP: Record<SyncStatus, string> = {
  unknown: 'Run a scan to compare export files with this server.',
  scanning: 'Comparing items with the server…',
  present: 'This item is already on the server. No action required.',
  missing: 'This item is not on the server yet. You can add it safely.',
  partial: 'The main item exists but some parts still need to be added.',
  mismatch:
    'Found by the same name on the server. Import will use the existing item — nothing new will be duplicated.',
  unsupported: 'This type cannot be imported automatically. Set it up manually in Liferay.',
};

export const KIND_LABEL: Record<ExportItemKind, string> = {
  picklist: 'Dropdown list',
  'picklist-entry': 'List option',
  'object-folder': 'Folder',
  'object-definition': 'Data object',
  'object-field': 'Field',
  'object-relationship': 'Link between objects',
  'object-action': 'Action',
  'validation-rule': 'Validation rule',
  'object-layout': 'Form layout',
  'object-view': 'Table view',
};

export const GROUP_LABEL: Record<string, string> = {
  Picklists: 'Dropdown lists',
  'Picklist Entries': 'List options',
  'Object Folders': 'Folders',
  Fields: 'Fields',
  'Aggregation / Relationship Fields': 'Calculated fields',
  Relationships: 'Links between objects',
  'Actions & Executors': 'Actions',
  'Validation Rules': 'Validation rules',
  Layouts: 'Form layouts',
  Views: 'Table views',
};

export function friendlyIssue(node: {
  syncStatus: SyncStatus;
  label: string;
  issue?: string;
  detail?: string;
}): string | undefined {
  if (node.syncStatus === 'mismatch') {
    return `"${node.label}" already exists on this server under the same name. Import will connect to it.`;
  }
  if (node.syncStatus === 'missing') {
    return `Not found on this server — can be added.`;
  }
  if (node.syncStatus === 'partial') {
    return `Some parts of "${node.label}" still need to be added.`;
  }
  if (node.syncStatus === 'unsupported') {
    return node.issue ?? node.detail;
  }
  return undefined;
}

export function filterLabel(filter: string): string {
  const map: Record<string, string> = {
    all: 'Show everything',
    missing: 'Only items to add',
    present: 'Only items already on server',
    partial: 'Only partly complete',
    mismatch: 'Only same-name matches',
    unsupported: 'Only manual setup',
  };
  return map[filter] ?? filter;
}
