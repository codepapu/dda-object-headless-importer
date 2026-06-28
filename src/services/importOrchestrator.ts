import {
  getAllObjectDefinitions,
  getExportSummary,
  getNonSystemObjectsFromModel,
  getPicklistDefinitions,
  getSystemUserDefinition,
  IMPORT_PHASES,
} from '@/data/exportCatalog';
import { getObjectFoldersFromModel } from '@/data/dynamicExportCatalog';
import { IMPORT_PHASE_ORDER } from '@/lib/importPhaseOrder';
import { importPicklists } from '@/services/listTypeImporter';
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
import type { ImportLogEntry, ImportProgress } from '@/types/liferay';

import type { PhaseId } from '@/types/exportModel';

export interface ImportRunOptions {
  phases?: PhaseId[];
  onLog?: (entry: ImportLogEntry) => void;
  onProgress?: (progress: ImportProgress) => void;
  signal?: AbortSignal;
}

export interface ImportRunResult {
  totalErrors: number;
  completed: boolean;
  aborted: boolean;
}

function createLogger(onLog?: (entry: ImportLogEntry) => void) {
  return (entry: Omit<ImportLogEntry, 'timestamp'>) => {
    onLog?.({
      ...entry,
      timestamp: Date.now(),
    });
  };
}

function assertNotAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException('Import aborted', 'AbortError');
  }
}

function reportProgress(
  options: ImportRunOptions,
  phaseId: PhaseId,
  current: number,
  total: number,
  label: string
) {
  options.onProgress?.({
    phaseId,
    current,
    total: Math.max(total, 1),
    label,
  });
}

export function getImportPlan() {
  const summary = getExportSummary();

  return {
    phases: IMPORT_PHASES,
    summary,
  };
}

async function assignObjectsToFolders(
  definitions: ReturnType<typeof getNonSystemObjectsFromModel>,
  log: ReturnType<typeof createLogger>,
  options: ImportRunOptions
): Promise<void> {
  const folders = getObjectFoldersFromModel();
  const withFolder = definitions.filter(
    (definition) => definition.objectFolderExternalReferenceCode
  );

  for (let index = 0; index < withFolder.length; index += 1) {
    assertNotAborted(options.signal);
    const definition = withFolder[index];
    const folderErc = definition.objectFolderExternalReferenceCode!;
    const folderMeta = folders.find(
      (folder) => folder.externalReferenceCode === folderErc
    ) ?? resolveFolderMeta(folderErc);

    reportProgress(
      options,
      'folders',
      index + 1,
      withFolder.length,
      `Assigning ${definition.name}`
    );

    try {
      await assignObjectToFolder(
        definition.externalReferenceCode,
        folderErc,
        definition.name,
        folderMeta,
        log
      );
    } catch (error) {
      log({
        phase: 'folders',
        resource: definition.externalReferenceCode,
        status: 'error',
        message:
          error instanceof Error
            ? error.message
            : `Could not assign folder for "${definition.name}".`,
      });
    }
  }
}

export async function runImport(
  options: ImportRunOptions = {}
): Promise<ImportRunResult> {
  resetResourceResolver();

  const phases = new Set<PhaseId>(
    options.phases ?? IMPORT_PHASE_ORDER.map((phase) => phase)
  );
  const log = createLogger(options.onLog);
  const signal = options.signal;
  let totalErrors = 0;

  const picklists = getPicklistDefinitions();
  const systemUser = getSystemUserDefinition();
  const businessObjects = getNonSystemObjectsFromModel();
  const allObjects = getAllObjectDefinitions();

  log({
    phase: 'summary',
    resource: 'import',
    status: 'running',
    message: `Starting import: ${IMPORT_PHASE_ORDER.filter((p) => phases.has(p)).join(' → ')}`,
  });

  try {
    for (const phaseId of IMPORT_PHASE_ORDER) {
      if (!phases.has(phaseId)) {
        continue;
      }

      assertNotAborted(signal);

      log({
        phase: phaseId,
        resource: phaseId,
        status: 'running',
        message: `Running step: ${phaseId}`,
      });

      switch (phaseId) {
        case 'picklists': {
          totalErrors += (
            await importPicklists(picklists, log, (current, total, label) => {
              reportProgress(options, 'picklists', current, total, label);
            })
          ).errors;
          break;
        }
        case 'folders': {
          const objectFolders = getObjectFoldersFromModel();
          totalErrors += (
            await importObjectFolders(objectFolders, log, (current, total, label) => {
              reportProgress(options, 'folders', current, total, label);
            })
          ).errors;
          break;
        }
        case 'system-user': {
          reportProgress(options, 'system-user', 1, 1, 'User fields');
          totalErrors += (await importSystemUserDefinition(systemUser, log)).errors;
          break;
        }
        case 'object-definitions': {
          const objectFolders = getObjectFoldersFromModel();
          totalErrors += (
            await ensureFoldersForDefinitions(businessObjects, objectFolders, log)
          ).errors;
          totalErrors += (
            await importObjectDefinitions(
              businessObjects,
              log,
              (current, total, label) => {
                reportProgress(options, 'object-definitions', current, total, label);
              },
              { folders: objectFolders }
            )
          ).errors;
          await assignObjectsToFolders(businessObjects, log, options);
          break;
        }
        case 'relationships': {
          reportProgress(options, 'relationships', 1, 1, 'Links between objects');
          totalErrors += (await importRelationships(businessObjects, log)).errors;
          break;
        }
        case 'aggregation-fields': {
          totalErrors += (
            await importAggregationFields(businessObjects, log, (current, total, label) => {
              reportProgress(options, 'aggregation-fields', current, total, label);
            })
          ).errors;
          break;
        }
        case 'object-actions': {
          totalErrors += (
            await importObjectActions(allObjects, log, (current, total, label) => {
              reportProgress(options, 'object-actions', current, total, label);
            })
          ).errors;
          break;
        }
        case 'validation-rules': {
          totalErrors += (
            await importValidationRules(allObjects, log, (current, total, label) => {
              reportProgress(options, 'validation-rules', current, total, label);
            })
          ).errors;
          break;
        }
        case 'layouts-views': {
          totalErrors += (
            await importLayoutsAndViews(businessObjects, log, (current, total, label) => {
              reportProgress(options, 'layouts-views', current, total, label);
            })
          ).errors;
          break;
        }
        case 'publish': {
          const publishTargets = allObjects.filter(
            (item) => item.externalReferenceCode !== 'L_USER'
          );
          log({
            phase: 'publish',
            resource: 'publish',
            status: 'running',
            message: 'Syncing any remaining fields before publish…',
          });
          totalErrors += await reconcileObjectFieldsBatch(publishTargets, log);
          totalErrors += (
            await publishObjectDefinitions(publishTargets, log, (current, total, label) => {
              reportProgress(options, 'publish', current, total, label);
            })
          ).errors;
          break;
        }
        default:
          break;
      }
    }

    if (totalErrors > 0) {
      log({
        phase: 'summary',
        resource: 'import',
        status: 'error',
        message: `Import finished with ${totalErrors} error(s). Review the activity log.`,
      });
    } else {
      log({
        phase: 'summary',
        resource: 'import',
        status: 'success',
        message: 'Import completed successfully.',
      });
    }

    return { totalErrors, completed: true, aborted: false };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      log({
        phase: 'summary',
        resource: 'import',
        status: 'skipped',
        message: 'Import cancelled by user.',
      });
      return { totalErrors, completed: false, aborted: true };
    }

    log({
      phase: 'summary',
      resource: 'import',
      status: 'error',
      message: error instanceof Error ? error.message : String(error),
    });

    return { totalErrors: totalErrors + 1, completed: false, aborted: false };
  }
}
