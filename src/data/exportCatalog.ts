import type { ImportPhase, ListTypeDefinition, ObjectDefinition } from '@/types/liferay';
import {
  buildExportCatalogModel,
  getListTypeDefinitionsFromModel,
  getNonSystemObjectsFromModel,
  getObjectDefinitionsFromModel,
  getSystemUserFromModel,
} from '@/data/dynamicExportCatalog';
import { IMPORT_PHASE_LABELS, IMPORT_PHASE_ORDER } from '@/lib/importPhaseOrder';
import type { PhaseId } from '@/types/exportModel';

export const IMPORT_PHASES: ImportPhase[] = IMPORT_PHASE_ORDER.map((id) => {
  const descriptions: Record<PhaseId, string> = {
    picklists: 'Dropdown lists and their options — needed before dropdown fields on objects.',
    folders: 'Folders that group data objects together.',
    'system-user': 'Extra fields on the built-in User object.',
    'object-definitions': 'Data objects and their fields.',
    relationships: 'Links between two data objects.',
    'aggregation-fields': 'Calculated fields that depend on those links.',
    'object-actions': 'Automated actions on objects.',
    'validation-rules': 'Rules that check data before it is saved.',
    'layouts-views': 'Form layouts and table views.',
    publish: 'Make draft objects live on the site.',
  };

  return {
    id,
    label: IMPORT_PHASE_LABELS[id],
    description: descriptions[id],
  };
});

export function getPicklistDefinitions(): ListTypeDefinition[] {
  return getListTypeDefinitionsFromModel();
}

export function getSystemUserDefinition(): ObjectDefinition | undefined {
  return getSystemUserFromModel();
}

export function getAllObjectDefinitions(): ObjectDefinition[] {
  return getObjectDefinitionsFromModel();
}

export { getNonSystemObjectsFromModel };

export function getExportSummary() {
  return buildExportCatalogModel().summary;
}

export { buildExportCatalogModel, type PhaseId };
