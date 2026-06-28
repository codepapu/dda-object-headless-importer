import {
  API,
  isAlreadyExistsError,
  liferayPost,
} from '@/lib/liferayApi';
import { getErrorMessage } from '@/lib/errorClassification';
import { buildObjectDefinitionCreatePayload } from '@/lib/payloadSanitizer';
import { runSafely } from '@/lib/safeImport';
import {
  getMissingImportableFields,
  loadObjectDefinitionDetails,
  prepareFieldForImport,
} from '@/services/objectFieldService';
import {
  assignDefinitionToExportFolder,
  ensureAndResolveFolderForDefinition,
  resolveFolderMeta,
  type ResolvedFolder,
} from '@/services/objectFolderImporter';
import { getResourceResolver } from '@/services/resourceResolver';
import type { ImportLogEntry, ObjectDefinition, ObjectField, ObjectFolder } from '@/types/liferay';

type LogFn = (entry: Omit<ImportLogEntry, 'timestamp'>) => void;
type ItemProgressFn = (current: number, total: number, label: string) => void;

async function resolveFolderForObjectCreate(
  definition: ObjectDefinition,
  folderMeta: ObjectFolder | undefined,
  log: LogFn
): Promise<ResolvedFolder | undefined> {
  const exportFolderErc = definition.objectFolderExternalReferenceCode;
  if (!exportFolderErc) {
    return undefined;
  }

  return ensureAndResolveFolderForDefinition(exportFolderErc, folderMeta, log);
}

async function createObjectField(
  resolvedObjectErc: string,
  field: ObjectField,
  log: LogFn
): Promise<boolean> {
  const prepared = await prepareFieldForImport(field);

  try {
    await liferayPost(API.objectFields(resolvedObjectErc), prepared);
    log({
      phase: 'object-definitions',
      resource: `${resolvedObjectErc}.${field.name}`,
      status: 'success',
      message: `Added field "${field.name}" (${field.businessType ?? field.type ?? 'field'}).`,
    });
    return true;
  } catch (error) {
    if (isAlreadyExistsError(error)) {
      log({
        phase: 'object-definitions',
        resource: `${resolvedObjectErc}.${field.name}`,
        status: 'skipped',
        message: `Field "${field.name}" already exists.`,
      });
      return true;
    }

    if (prepared.externalReferenceCode) {
      const withoutErc = { ...prepared };
      delete withoutErc.externalReferenceCode;
      try {
        await liferayPost(API.objectFields(resolvedObjectErc), withoutErc);
        log({
          phase: 'object-definitions',
          resource: `${resolvedObjectErc}.${field.name}`,
          status: 'success',
          message: `Added field "${field.name}" (without ERC retry).`,
        });
        return true;
      } catch (retryError) {
        if (isAlreadyExistsError(retryError)) {
          return true;
        }
      }
    }

    log({
      phase: 'object-definitions',
      resource: `${resolvedObjectErc}.${field.name}`,
      status: 'error',
      message: `Field "${field.name}" failed: ${getErrorMessage(error)}`,
    });
    return false;
  }
}

async function syncMissingFields(
  resolvedObjectErc: string,
  desired: ObjectDefinition,
  log: LogFn,
  options: { quiet?: boolean } = {}
): Promise<number> {
  const missing = await getMissingImportableFields(resolvedObjectErc, desired);

  if (missing.length === 0) {
    if (!options.quiet) {
      log({
        phase: 'object-definitions',
        resource: resolvedObjectErc,
        status: 'skipped',
        message: `Object "${desired.name}" already has all custom fields.`,
      });
    }
    return 0;
  }

  log({
    phase: 'object-definitions',
    resource: resolvedObjectErc,
    status: 'running',
    message: `Adding ${missing.length} missing field(s) to "${desired.name}".`,
  });

  let errors = 0;
  for (const field of missing) {
    const ok = await createObjectField(resolvedObjectErc, field, log);
    if (!ok) {
      errors += 1;
    }
  }

  return errors;
}

function buildObjectShellPayload(
  definition: ObjectDefinition,
  folder?: ResolvedFolder
): ObjectDefinition {
  const payload = buildObjectDefinitionCreatePayload(definition, {
    customFieldsOnly: false,
    includeRelationships: false,
    includeLayouts: false,
    includeViews: false,
    includeValidationRules: false,
    includeActions: false,
  });

  payload.objectFields = [];

  if (folder) {
    payload.objectFolderExternalReferenceCode = folder.erc;
    if (folder.id) {
      (payload as Record<string, unknown>).objectFolderId = folder.id;
    }
  }

  return payload;
}

async function ensureObjectDefinition(
  definition: ObjectDefinition,
  options: {
    customFieldsOnly?: boolean;
    skipSystemObjects?: boolean;
    folderMeta?: ObjectFolder;
    assignFolder?: boolean;
  },
  log: LogFn
): Promise<{ fieldErrors: number }> {
  const exportErc = definition.externalReferenceCode;
  const resolver = getResourceResolver();

  if (options.skipSystemObjects && definition.system) {
    log({
      phase: 'object-definitions',
      resource: exportErc,
      status: 'skipped',
      message: `Skipped system object "${definition.name}".`,
    });
    return { fieldErrors: 0 };
  }

  const resolvedFolder = await resolveFolderForObjectCreate(
    definition,
    options.folderMeta,
    log
  );
  const lookup = await resolver.resolveObjectDefinition(exportErc, definition.name);
  let resolvedObjectErc = lookup.resolvedErc;

  if (lookup.found && lookup.resolved) {
    if (lookup.matchedBy === 'name' && lookup.resolved.externalReferenceCode !== exportErc) {
      log({
        phase: 'object-definitions',
        resource: exportErc,
        status: 'skipped',
        message: `Object "${definition.name}" already exists as ERC "${lookup.resolved.externalReferenceCode}".`,
      });
    }

    const fieldErrors = await syncMissingFields(resolvedObjectErc, definition, log, {
    quiet: true,
  });
    if (options.assignFolder !== false && definition.objectFolderExternalReferenceCode) {
      await assignDefinitionToExportFolder(definition, options.folderMeta, log);
    }
    return { fieldErrors };
  }

  const payload = options.customFieldsOnly
    ? buildObjectDefinitionCreatePayload(definition, {
        customFieldsOnly: true,
        includeRelationships: false,
        includeLayouts: false,
        includeViews: false,
        includeValidationRules: false,
        includeActions: false,
      })
    : buildObjectShellPayload(definition, resolvedFolder);

  try {
    const created = await liferayPost<ObjectDefinition>(API.objectDefinitions(), payload);
    if (created) {
      resolver.registerCreatedObject(exportErc, created);
      resolvedObjectErc = created.externalReferenceCode ?? exportErc;
    }

    log({
      phase: 'object-definitions',
      resource: exportErc,
      status: 'success',
      message: `Created object "${definition.name}"${resolvedFolder ? ` in folder "${resolvedFolder.name}"` : ''}.`,
    });
  } catch (error) {
    if (isAlreadyExistsError(error)) {
      const retry = await resolver.resolveObjectDefinition(exportErc, definition.name);
      if (retry.found && retry.resolved) {
        resolvedObjectErc = retry.resolvedErc;
      } else {
        log({
          phase: 'object-definitions',
          resource: exportErc,
          status: 'error',
          message: `Object "${definition.name}" create failed: ${getErrorMessage(error)}`,
        });
        throw error;
      }
    } else {
      log({
        phase: 'object-definitions',
        resource: exportErc,
        status: 'error',
        message: `Object "${definition.name}" create failed: ${getErrorMessage(error)}`,
      });
      throw error;
    }
  }

  let fieldErrors = 0;
  if (!options.customFieldsOnly) {
    fieldErrors = await syncMissingFields(resolvedObjectErc, definition, log);
  }

  if (options.assignFolder !== false && definition.objectFolderExternalReferenceCode) {
    await assignDefinitionToExportFolder(definition, options.folderMeta, log);
  }

  return { fieldErrors };
}

export async function reconcileObjectFields(
  definition: ObjectDefinition,
  log: LogFn
): Promise<number> {
  const resolver = getResourceResolver();
  const lookup = await resolver.resolveObjectDefinition(
    definition.externalReferenceCode,
    definition.name
  );

  if (!lookup.found) {
    return 0;
  }

  return syncMissingFields(lookup.resolvedErc, definition, log, { quiet: true });
}

export async function reconcileObjectFieldsBatch(
  definitions: ObjectDefinition[],
  log: LogFn
): Promise<number> {
  let errors = 0;
  for (const definition of definitions) {
    if (definition.externalReferenceCode === 'L_USER') {
      continue;
    }
    errors += await reconcileObjectFields(definition, log);
  }
  return errors;
}

export async function importObjectDefinitions(
  definitions: ObjectDefinition[],
  log: LogFn,
  onItemProgress?: ItemProgressFn,
  options: { folders?: ObjectFolder[] } = {}
): Promise<{ errors: number }> {
  let errors = 0;
  const targets = definitions.filter((d) => d.externalReferenceCode !== 'L_USER');
  const folderByErc = new Map(
    (options.folders ?? []).map((folder) => [folder.externalReferenceCode, folder])
  );

  for (let index = 0; index < targets.length; index += 1) {
    const definition = targets[index];
    onItemProgress?.(index + 1, targets.length, definition.name);

    let fieldErrors = 0;
    const result = await runSafely(
      'object-definitions',
      definition.externalReferenceCode,
      log,
      async () => {
        const outcome = await ensureObjectDefinition(
          definition,
          {
            customFieldsOnly: false,
            skipSystemObjects: false,
            folderMeta: definition.objectFolderExternalReferenceCode
              ? folderByErc.get(definition.objectFolderExternalReferenceCode) ??
                resolveFolderMeta(definition.objectFolderExternalReferenceCode)
              : undefined,
          },
          log
        );
        fieldErrors = outcome.fieldErrors;
      }
    );

    if (fieldErrors > 0) {
      errors += fieldErrors;
      log({
        phase: 'object-definitions',
        resource: definition.externalReferenceCode,
        status: 'error',
        message: `${fieldErrors} field(s) could not be added to "${definition.name}". See log above.`,
      });
    }

    if (!result.ok && !result.skipped) {
      errors += 1;
    }
  }

  return { errors };
}

export async function importSystemUserDefinition(
  definition: ObjectDefinition | undefined,
  log: LogFn
): Promise<{ errors: number }> {
  if (!definition) {
    log({
      phase: 'system-user',
      resource: 'L_USER',
      status: 'skipped',
      message: 'No L_USER export found in user-batch.',
    });
    return { errors: 0 };
  }

  const result = await runSafely('system-user', 'L_USER', log, async () => {
    await ensureObjectDefinition(
      definition,
      { customFieldsOnly: true, skipSystemObjects: false, assignFolder: false },
      log
    );
  });

  return { errors: result.ok || result.skipped ? 0 : 1 };
}

export async function publishObjectDefinition(
  definition: ObjectDefinition,
  log: LogFn
): Promise<boolean> {
  const exportErc = definition.externalReferenceCode;
  const resolver = getResourceResolver();

  if (definition.system) {
    log({
      phase: 'publish',
      resource: exportErc,
      status: 'skipped',
      message: `System object "${definition.name}" does not require publish.`,
    });
    return true;
  }

  const lookup = await resolver.resolveObjectDefinition(exportErc, definition.name);

  if (!lookup.found || !lookup.resolved) {
    log({
      phase: 'publish',
      resource: exportErc,
      status: 'error',
      message: `Object "${definition.name}" not found; cannot publish.`,
    });
    return false;
  }

  const resolvedErc = lookup.resolvedErc;
  const fresh = await loadObjectDefinitionDetails(resolvedErc);

  if (fresh?.active) {
    log({
      phase: 'publish',
      resource: exportErc,
      status: 'skipped',
      message: `Object "${definition.name}" is already published.`,
    });
    return true;
  }

  const fieldErrors = await syncMissingFields(resolvedErc, definition, log);
  if (fieldErrors > 0) {
    log({
      phase: 'publish',
      resource: exportErc,
      status: 'error',
      message: `${fieldErrors} field(s) still missing on "${definition.name}" — publish may fail.`,
    });
  }

  log({
    phase: 'publish',
    resource: exportErc,
    status: 'running',
    message: `Publishing "${definition.name}"…`,
  });

  const publishErrors: string[] = [];

  try {
    await liferayPost(API.publishObject(resolvedErc), {});
  } catch (error) {
    publishErrors.push(`by ERC: ${getErrorMessage(error)}`);
    if (fresh?.id) {
      try {
        await liferayPost(API.publishObjectById(fresh.id), {});
      } catch (idError) {
        publishErrors.push(`by ID: ${getErrorMessage(idError)}`);
      }
    }
  }

  const after = await loadObjectDefinitionDetails(resolvedErc);
  if (after?.active) {
    log({
      phase: 'publish',
      resource: exportErc,
      status: 'success',
      message: `Published object "${definition.name}".`,
    });
    return true;
  }

  log({
    phase: 'publish',
    resource: exportErc,
    status: 'error',
    message:
      publishErrors.length > 0
        ? `Publish failed for "${definition.name}": ${publishErrors.join(' | ')}`
        : `Object "${definition.name}" is still in draft after publish.`,
  });
  return false;
}

export async function publishObjectDefinitions(
  definitions: ObjectDefinition[],
  log: LogFn,
  onItemProgress?: ItemProgressFn
): Promise<{ errors: number }> {
  let errors = 0;

  for (let index = 0; index < definitions.length; index += 1) {
    const definition = definitions[index];
    onItemProgress?.(index + 1, definitions.length, definition.name);

    const result = await runSafely(
      'publish',
      definition.externalReferenceCode,
      log,
      async () => {
        const published = await publishObjectDefinition(definition, log);
        if (!published) {
          throw new Error(`Object "${definition.name}" is still in draft.`);
        }
      }
    );
    if (!result.ok && !result.skipped) {
      errors += 1;
    }
  }

  return { errors };
}
