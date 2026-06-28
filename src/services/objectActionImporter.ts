import {
  API,
  isAlreadyExistsError,
  isRecoverableImportError,
  liferayGet,
  liferayPost,
} from '@/lib/liferayApi';
import { getErrorMessage } from '@/lib/errorClassification';
import { matchesErcOrName } from '@/lib/resourceMatch';
import { runSafely } from '@/lib/safeImport';
import { sanitizeObjectAction } from '@/lib/payloadSanitizer';
import { getResourceResolver } from '@/services/resourceResolver';
import type { ImportLogEntry, ObjectAction, ObjectDefinition } from '@/types/liferay';

type LogFn = (entry: Omit<ImportLogEntry, 'timestamp'>) => void;

interface ObjectActionPage {
  items?: ObjectAction[];
}

function actionSignature(action: ObjectAction): string {
  return [
    action.name,
    action.objectActionExecutorKey ?? '',
    action.objectActionTriggerKey ?? '',
  ].join('::');
}

async function listObjectActions(resolvedObjectErc: string): Promise<ObjectAction[]> {
  const page = await liferayGet<ObjectActionPage>(API.objectActions(resolvedObjectErc));
  return page?.items ?? [];
}

async function objectActionExists(
  resolvedObjectErc: string,
  action: ObjectAction,
  existingItems?: ObjectAction[]
): Promise<boolean> {
  if (action.externalReferenceCode) {
    const byErc = await liferayGet<ObjectAction>(
      API.objectActionByErc(resolvedObjectErc, action.externalReferenceCode)
    );
    if (byErc) {
      return true;
    }
  }

  const items = existingItems ?? (await listObjectActions(resolvedObjectErc));
  const signature = actionSignature(action);

  return items.some(
    (item) =>
      matchesErcOrName(item, action.externalReferenceCode, action.name) ||
      actionSignature(item) === signature
  );
}

async function importActionsForDefinition(
  definition: ObjectDefinition,
  log: LogFn
): Promise<void> {
  const exportErc = definition.externalReferenceCode;
  const actions = definition.objectActions ?? [];

  if (actions.length === 0) {
    return;
  }

  const resolver = getResourceResolver();
  const lookup = await resolver.resolveObjectDefinition(exportErc, definition.name);

  if (!lookup.found || !lookup.resolved) {
    log({
      phase: 'object-actions',
      resource: exportErc,
      status: 'skipped',
      message: `Object "${definition.name}" not found — cannot sync actions.`,
    });
    return;
  }

  const resolvedErc = lookup.resolvedErc;
  const existingActions = await listObjectActions(resolvedErc);

  for (const action of actions) {
    if (action.objectActionExecutorKey === 'groovy') {
      log({
        phase: 'object-actions',
        resource: `${exportErc}.${action.name}`,
        status: 'skipped',
        message: `Groovy action "${action.name}" skipped (executor not supported via Headless).`,
      });
      continue;
    }

    const resource = `${exportErc}.${action.name}`;

    if (await objectActionExists(resolvedErc, action, existingActions)) {
      log({
        phase: 'object-actions',
        resource,
        status: 'skipped',
        message: `Action "${action.name}" (executor: ${action.objectActionExecutorKey ?? 'n/a'}) already exists.`,
      });
      continue;
    }

    const payload = sanitizeObjectAction({
      ...action,
      objectDefinitionExternalReferenceCode: resolvedErc,
    } as ObjectAction & { objectDefinitionExternalReferenceCode?: string });

    try {
      await liferayPost(API.objectActions(resolvedErc), payload);
      existingActions.push(action);
      log({
        phase: 'object-actions',
        resource,
        status: 'success',
        message: `Created action "${action.name}" with executor "${action.objectActionExecutorKey ?? 'default'}".`,
      });
    } catch (error) {
      if (isAlreadyExistsError(error) || isRecoverableImportError(error)) {
        log({
          phase: 'object-actions',
          resource,
          status: 'skipped',
          message: `Action "${action.name}" skipped: ${getErrorMessage(error)}`,
        });
        continue;
      }
      throw error;
    }
  }
}

export async function importObjectActions(
  definitions: ObjectDefinition[],
  log: LogFn,
  onItemProgress?: (current: number, total: number, label: string) => void
): Promise<{ errors: number }> {
  let errors = 0;

  for (let index = 0; index < definitions.length; index += 1) {
    const definition = definitions[index];
    onItemProgress?.(index + 1, definitions.length, definition.name);

    const result = await runSafely(
      'object-actions',
      definition.externalReferenceCode,
      log,
      () => importActionsForDefinition(definition, log)
    );
    if (!result.ok && !result.skipped) {
      errors += 1;
    }
  }

  return { errors };
}

export function countObjectActions(definitions: ObjectDefinition[]): number {
  return definitions.reduce((total, definition) => total + (definition.objectActions?.length ?? 0), 0);
}
