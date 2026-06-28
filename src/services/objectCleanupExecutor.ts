import {
  API,
  isNotFoundError,
  isRecoverableImportError,
  liferayDelete,
  liferayGet,
  liferayPost,
} from '@/lib/liferayApi';
import {
  isRelationshipDependentAggregationField,
  isRelationshipField,
} from '@/lib/payloadSanitizer';
import { fetchAllObjectDefinitions, fetchAllPages } from '@/lib/liferayPagination';
import { runSafely } from '@/lib/safeImport';
import { loadObjectDetails } from '@/services/serverInventoryService';
import { getResourceResolver, resetResourceResolver } from '@/services/resourceResolver';
import type {
  ImportLogEntry,
  ObjectAction,
  ObjectDefinition,
  ObjectField,
  ObjectRelationship,
  ObjectValidationRule,
} from '@/types/liferay';

type LogFn = (entry: Omit<ImportLogEntry, 'timestamp'>) => void;

export interface CleanupProgress {
  current: number;
  total: number;
  label: string;
}

export interface CleanupOptions {
  objectErcs: string[];
  folderErcs?: string[];
  onLog?: LogFn;
  onProgress?: (progress: CleanupProgress) => void;
  signal?: AbortSignal;
}

export interface CleanupResult {
  removed: number;
  errors: number;
  aborted: boolean;
}

function assertNotAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException('Cleanup aborted', 'AbortError');
  }
}

function getLabel(item: { label?: Record<string, string>; name?: string }): string {
  return item.label?.en_US ?? item.label?.['en-US'] ?? item.name ?? 'Unnamed';
}

function isProtectedDefaultName(name?: string): boolean {
  return name?.trim().toLowerCase() === 'default';
}

function isProtectedLayoutOrView(item: {
  name?: string | Record<string, string>;
  externalReferenceCode?: string;
}): boolean {
  const name =
    typeof item.name === 'string'
      ? item.name
      : item.name?.en_US ?? item.name?.['en-US'];
  return isProtectedDefaultName(name) || isProtectedDefaultName(item.externalReferenceCode);
}

function isDeletableCustomField(field: ObjectField): boolean {
  if (field.system) {
    return false;
  }
  if (isRelationshipField(field) || isRelationshipDependentAggregationField(field)) {
    return false;
  }
  if (isProtectedDefaultName(field.name)) {
    return false;
  }
  return Boolean(field.externalReferenceCode);
}

function isOnlyRelationshipCustomFields(fields: ObjectField[]): boolean {
  const customFields = fields.filter((field) => !field.system);
  if (customFields.length === 0) {
    return false;
  }
  return customFields.every(
    (field) => isRelationshipField(field) || isRelationshipDependentAggregationField(field)
  );
}

function isSkippableDeleteError(error: unknown): boolean {
  if (isNotFoundError(error)) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  return (
    lower.includes('default cannot be deleted') ||
    lower.includes('only custom object field') ||
    lower.includes('active relationships')
  );
}

async function safeDelete(
  path: string,
  log: LogFn,
  resource: string,
  successMessage: string
): Promise<boolean> {
  try {
    await liferayDelete(path);
    log({
      phase: 'cleanup',
      resource,
      status: 'success',
      message: successMessage,
    });
    return true;
  } catch (error) {
    if (isNotFoundError(error)) {
      log({
        phase: 'cleanup',
        resource,
        status: 'skipped',
        message: 'Already removed.',
      });
      return true;
    }

    if (isSkippableDeleteError(error) || isRecoverableImportError(error)) {
      log({
        phase: 'cleanup',
        resource,
        status: 'skipped',
        message: error instanceof Error ? error.message : String(error),
      });
      return false;
    }

    log({
      phase: 'cleanup',
      resource,
      status: 'error',
      message: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

async function addCleanupPlaceholderField(objectErc: string, log: LogFn): Promise<void> {
  const suffix = Date.now();
  const fieldName = `cleanupPlaceholder${suffix}`;

  try {
    await liferayPost(API.objectFields(objectErc), {
      externalReferenceCode: `cleanup-placeholder-${suffix}`,
      name: fieldName,
      label: { en_US: 'Cleanup placeholder' },
      businessType: 'Text',
      type: 'String',
      required: false,
    });
    log({
      phase: 'cleanup',
      resource: objectErc,
      status: 'success',
      message: `Added temporary field on "${objectErc}" so links can be removed safely.`,
    });
  } catch (error) {
    log({
      phase: 'cleanup',
      resource: objectErc,
      status: 'skipped',
      message: `Could not add placeholder field: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

async function prepareObjectForRelationshipRemoval(objectErc: string, log: LogFn): Promise<void> {
  const definition = await loadObjectDetails(objectErc);
  if (!definition || definition.system) {
    return;
  }

  const fields = await fetchAllPages<ObjectField>(API.objectFields(objectErc));
  if (isOnlyRelationshipCustomFields(fields)) {
    await addCleanupPlaceholderField(objectErc, log);
  }
}

async function deleteRelationshipOnParent(
  parentErc: string,
  relationship: ObjectRelationship,
  log: LogFn
): Promise<void> {
  const relErc = relationship.externalReferenceCode;
  const relName = relationship.name ?? 'link';
  if (!relErc) {
    return;
  }

  const childErc = relationship.objectDefinitionExternalReferenceCode2;
  if (childErc) {
    await prepareObjectForRelationshipRemoval(childErc, log);
  }
  await prepareObjectForRelationshipRemoval(parentErc, log);

  await safeDelete(
    API.objectRelationshipByErc(parentErc, relErc),
    log,
    `${parentErc}.${relName}`,
    `Disconnected link "${relName}".`
  );
}

async function disconnectRelationshipsForTargets(
  targetErcs: Set<string>,
  definitions: ObjectDefinition[],
  log: LogFn
): Promise<void> {
  const processed = new Set<string>();

  for (const definition of definitions) {
    if (definition.system) {
      continue;
    }

    const parentErc = definition.externalReferenceCode;
    const relationships = await fetchAllPages<ObjectRelationship>(
      API.objectRelationships(parentErc)
    );

    for (const relationship of relationships) {
      const relErc = relationship.externalReferenceCode;
      if (!relErc) {
        continue;
      }

      const relKey = `${parentErc}::${relErc}`;
      if (processed.has(relKey)) {
        continue;
      }

      const childErc = relationship.objectDefinitionExternalReferenceCode2;
      const touchesTarget =
        targetErcs.has(parentErc) || (childErc ? targetErcs.has(childErc) : false);

      if (!touchesTarget) {
        continue;
      }

      processed.add(relKey);
      await deleteRelationshipOnParent(parentErc, relationship, log);
    }
  }
}

async function deleteObjectChildResources(
  objectErc: string,
  objectLabel: string,
  log: LogFn
): Promise<void> {
  const validationRules = await fetchAllPages<ObjectValidationRule>(
    API.objectValidationRules(objectErc)
  );
  for (const rule of validationRules) {
    if (!rule.externalReferenceCode) {
      continue;
    }
    await safeDelete(
      API.objectValidationRuleByErc(objectErc, rule.externalReferenceCode),
      log,
      `${objectErc}.rule.${rule.externalReferenceCode}`,
      `Removed validation rule on "${objectLabel}".`
    );
  }

  const actions = await fetchAllPages<ObjectAction>(API.objectActions(objectErc));
  for (const action of actions) {
    if (!action.externalReferenceCode) {
      continue;
    }
    await safeDelete(
      API.objectActionByErc(objectErc, action.externalReferenceCode),
      log,
      `${objectErc}.action.${action.externalReferenceCode}`,
      `Removed action on "${objectLabel}".`
    );
  }

  const layouts = await fetchAllPages<{ externalReferenceCode?: string; name?: string | Record<string, string> }>(
    API.objectLayouts(objectErc)
  );
  for (const layout of layouts) {
    if (!layout.externalReferenceCode || isProtectedLayoutOrView(layout)) {
      continue;
    }
    await safeDelete(
      API.objectLayoutByErc(objectErc, layout.externalReferenceCode),
      log,
      `${objectErc}.layout.${layout.externalReferenceCode}`,
      `Removed layout on "${objectLabel}".`
    );
  }

  const views = await fetchAllPages<{ externalReferenceCode?: string; name?: string | Record<string, string> }>(
    API.objectViews(objectErc)
  );
  for (const view of views) {
    if (!view.externalReferenceCode || isProtectedLayoutOrView(view)) {
      continue;
    }
    await safeDelete(
      API.objectViewByErc(objectErc, view.externalReferenceCode),
      log,
      `${objectErc}.view.${view.externalReferenceCode}`,
      `Removed view on "${objectLabel}".`
    );
  }
}

async function deleteRemainingCustomFields(
  objectErc: string,
  objectLabel: string,
  log: LogFn
): Promise<void> {
  const fields = await fetchAllPages<ObjectField>(API.objectFields(objectErc));

  for (const field of fields) {
    if (!isDeletableCustomField(field) || !field.externalReferenceCode) {
      continue;
    }
    await safeDelete(
      API.objectFieldByErc(objectErc, field.externalReferenceCode),
      log,
      `${objectErc}.field.${field.name}`,
      `Removed field "${field.name}" from "${objectLabel}".`
    );
  }
}

async function deleteObjectDefinition(
  objectErc: string,
  log: LogFn
): Promise<boolean> {
  const definition = await loadObjectDetails(objectErc);
  if (!definition?.id) {
    log({
      phase: 'cleanup',
      resource: objectErc,
      status: 'skipped',
      message: 'Object not found on server.',
    });
    return false;
  }

  if (definition.system) {
    log({
      phase: 'cleanup',
      resource: objectErc,
      status: 'skipped',
      message: 'Built-in system objects cannot be removed.',
    });
    return false;
  }

  const label = getLabel(definition);

  await deleteObjectChildResources(objectErc, label, log);
  await deleteRemainingCustomFields(objectErc, label, log);

  return safeDelete(
    API.objectDefinitionById(definition.id),
    log,
    objectErc,
    `Removed data object "${label}".`
  );
}

function collectTargetObjectErcs(
  options: CleanupOptions,
  definitions: ObjectDefinition[]
): Set<string> {
  const folderErcs = new Set(options.folderErcs ?? []);
  const targets = new Set<string>();

  for (const objectErc of options.objectErcs) {
    targets.add(objectErc);
  }

  for (const folderErc of folderErcs) {
    for (const definition of definitions) {
      if (definition.objectFolderExternalReferenceCode === folderErc) {
        targets.add(definition.externalReferenceCode);
      }
    }
  }

  return targets;
}

function sortObjectsForDeletion(
  objectErcs: string[],
  definitions: ObjectDefinition[]
): string[] {
  const definitionByErc = new Map(
    definitions.map((definition) => [definition.externalReferenceCode, definition])
  );

  return [...objectErcs].sort((left, right) => {
    const leftDef = definitionByErc.get(left);
    const rightDef = definitionByErc.get(right);
    const leftFields = leftDef?.objectFields?.filter((field) => !field.system).length ?? 0;
    const rightFields = rightDef?.objectFields?.filter((field) => !field.system).length ?? 0;
    return leftFields - rightFields;
  });
}

async function deleteFolderShell(folderErc: string, log: LogFn): Promise<boolean> {
  const folder = await liferayGet<{ id?: number; name?: string }>(
    API.objectFolderByErc(folderErc)
  );

  if (!folder?.id) {
    return true;
  }

  return safeDelete(
    API.objectFolderById(folder.id),
    log,
    folderErc,
    `Removed folder "${folder.name ?? folderErc}".`
  );
}

export async function runCleanup(options: CleanupOptions): Promise<CleanupResult> {
  const log: LogFn = (entry) => {
    options.onLog?.(entry);
  };

  resetResourceResolver();
  getResourceResolver().invalidateCache();

  const definitions = await fetchAllObjectDefinitions();
  const targetErcs = collectTargetObjectErcs(options, definitions);
  const folderTargets = Array.from(new Set(options.folderErcs ?? []));
  const objectTargets = sortObjectsForDeletion(Array.from(targetErcs), definitions);
  const totalSteps = objectTargets.length + folderTargets.length;
  let current = 0;
  let removed = 0;
  let errors = 0;

  if (targetErcs.size === 0 && folderTargets.length === 0) {
    return { removed: 0, errors: 0, aborted: false };
  }

  log({
    phase: 'cleanup',
    resource: 'cleanup',
    status: 'running',
    message: `Preparing to remove ${objectTargets.length} object(s) and ${folderTargets.length} folder(s). Links will be disconnected first.`,
  });

  assertNotAborted(options.signal);
  await disconnectRelationshipsForTargets(targetErcs, definitions, log);

  for (const objectErc of objectTargets) {
    assertNotAborted(options.signal);
    current += 1;
    const definition = definitions.find((item) => item.externalReferenceCode === objectErc);
    options.onProgress?.({
      current,
      total: totalSteps,
      label: definition ? getLabel(definition) : objectErc,
    });

    const result = await runSafely('cleanup', objectErc, log, async () => {
      const ok = await deleteObjectDefinition(objectErc, log);
      if (!ok) {
        throw new Error(`Could not remove "${definition ? getLabel(definition) : objectErc}".`);
      }
    });

    if (result.ok) {
      removed += 1;
    } else if (!result.skipped) {
      errors += 1;
    }
  }

  for (const folderErc of folderTargets) {
    assertNotAborted(options.signal);
    current += 1;
    options.onProgress?.({
      current,
      total: totalSteps,
      label: `Folder ${folderErc}`,
    });

    const result = await runSafely('cleanup', folderErc, log, async () => {
      const ok = await deleteFolderShell(folderErc, log);
      if (!ok) {
        throw new Error(`Could not remove folder "${folderErc}".`);
      }
    });

    if (result.ok) {
      removed += 1;
    } else if (!result.skipped) {
      errors += 1;
    }
  }

  log({
    phase: 'cleanup',
    resource: 'cleanup',
    status: errors > 0 ? 'error' : 'success',
    message:
      errors > 0
        ? `Removal finished with ${errors} error(s). Check the activity log.`
        : 'Removal finished successfully.',
  });

  return {
    removed,
    errors,
    aborted: Boolean(options.signal?.aborted),
  };
}

export async function deleteObjectsFromExport(
  objectErcs: string[],
  options: Omit<CleanupOptions, 'objectErcs'>
): Promise<CleanupResult> {
  return runCleanup({
    ...options,
    objectErcs,
  });
}
