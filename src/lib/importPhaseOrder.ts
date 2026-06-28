import type { PhaseId } from '@/types/exportModel';

/**
 * Canonical import order — dependencies must run top-to-bottom.
 * 1. Picklists — object picklist fields reference list types
 * 2. Folders — objects are assigned to folders
 * 3. System user — L_USER custom fields
 * 4. Object definitions — objects + custom fields (not relationship/aggregation fields)
 * 5. Relationships — links between objects
 * 6. Aggregation fields — depend on relationships
 * 7. Actions / validation / layouts — depend on object + fields
 * 8. Publish — last
 */
export const IMPORT_PHASE_ORDER: readonly PhaseId[] = [
  'picklists',
  'folders',
  'system-user',
  'object-definitions',
  'relationships',
  'aggregation-fields',
  'object-actions',
  'validation-rules',
  'layouts-views',
  'publish',
] as const;

export const IMPORT_PHASE_LABELS: Record<PhaseId, string> = {
  picklists: '1. Dropdown lists',
  folders: '2. Folders',
  'system-user': '3. User fields',
  'object-definitions': '4. Data objects & fields',
  relationships: '5. Links between objects',
  'aggregation-fields': '6. Calculated fields',
  'object-actions': '7. Actions',
  'validation-rules': '8. Validation rules',
  'layouts-views': '9. Layouts & views',
  publish: '10. Publish objects',
};

export function sortPhases(phases: Iterable<PhaseId>): PhaseId[] {
  const set = new Set(phases);
  return IMPORT_PHASE_ORDER.filter((phase) => set.has(phase));
}
