import {
  API,
  isAlreadyExistsError,
  isRecoverableImportError,
  liferayGet,
  liferayPost,
} from '@/lib/liferayApi';
import { getErrorMessage } from '@/lib/errorClassification';
import { runSafely } from '@/lib/safeImport';
import { normalizeI18nKeys } from '@/lib/payloadSanitizer';
import { getResourceResolver } from '@/services/resourceResolver';
import type { ImportLogEntry, ObjectDefinition } from '@/types/liferay';

type LogFn = (entry: Omit<ImportLogEntry, 'timestamp'>) => void;

interface LayoutPage {
  items?: Array<{ name?: { en_US?: string }; externalReferenceCode?: string }>;
}

interface ViewPage {
  items?: Array<{ name?: { en_US?: string }; externalReferenceCode?: string }>;
}

async function layoutExists(
  resolvedObjectErc: string,
  layoutName: string,
  layoutErc?: string
): Promise<boolean> {
  if (layoutErc) {
    const byErc = await liferayGet(API.objectLayoutByErc(resolvedObjectErc, layoutErc));
    if (byErc) {
      return true;
    }
  }

  const page = await liferayGet<LayoutPage>(API.objectLayouts(resolvedObjectErc));
  return (page?.items ?? []).some(
    (item) =>
      item.name?.en_US === layoutName ||
      (layoutErc && item.externalReferenceCode === layoutErc)
  );
}

async function viewExists(
  resolvedObjectErc: string,
  viewName: string,
  viewErc?: string
): Promise<boolean> {
  if (viewErc) {
    const byErc = await liferayGet(API.objectViewByErc(resolvedObjectErc, viewErc));
    if (byErc) {
      return true;
    }
  }

  const page = await liferayGet<ViewPage>(API.objectViews(resolvedObjectErc));
  return (page?.items ?? []).some(
    (item) =>
      item.name?.en_US === viewName ||
      (viewErc && item.externalReferenceCode === viewErc)
  );
}

async function importLayoutsAndViewsForDefinition(
  definition: ObjectDefinition,
  log: LogFn
): Promise<void> {
  const exportErc = definition.externalReferenceCode;

  if (definition.system) {
    return;
  }

  const resolver = getResourceResolver();
  const lookup = await resolver.resolveObjectDefinition(exportErc, definition.name);

  if (!lookup.found || !lookup.resolved) {
    return;
  }

  const resolvedErc = lookup.resolvedErc;

  for (const layout of definition.objectLayouts ?? []) {
    const layoutRecord = layout as {
      name?: { en_US?: string };
      externalReferenceCode?: string;
    };
    const layoutName = layoutRecord.name?.en_US ?? 'Default';
    const layoutErc = layoutRecord.externalReferenceCode;

    if (await layoutExists(resolvedErc, layoutName, layoutErc)) {
      log({
        phase: 'layouts-views',
        resource: `${exportErc}.layout.${layoutName}`,
        status: 'skipped',
        message: `Layout "${layoutName}" already exists on ${definition.name}.`,
      });
      continue;
    }

    try {
      await liferayPost(
        API.objectLayouts(resolvedErc),
        normalizeI18nKeys({
          ...layout,
          objectDefinitionExternalReferenceCode: resolvedErc,
        })
      );
      log({
        phase: 'layouts-views',
        resource: `${exportErc}.layout.${layoutName}`,
        status: 'success',
        message: `Created layout "${layoutName}" on ${definition.name}.`,
      });
    } catch (error) {
      if (isAlreadyExistsError(error) || isRecoverableImportError(error)) {
        log({
          phase: 'layouts-views',
          resource: `${exportErc}.layout.${layoutName}`,
          status: 'skipped',
          message: `Layout "${layoutName}" skipped: ${getErrorMessage(error)}`,
        });
        continue;
      }
      throw error;
    }
  }

  for (const view of definition.objectViews ?? []) {
    const viewRecord = view as {
      name?: { en_US?: string };
      externalReferenceCode?: string;
    };
    const viewName = viewRecord.name?.en_US ?? 'Default';
    const viewErc = viewRecord.externalReferenceCode;

    if (await viewExists(resolvedErc, viewName, viewErc)) {
      log({
        phase: 'layouts-views',
        resource: `${exportErc}.view.${viewName}`,
        status: 'skipped',
        message: `View "${viewName}" already exists on ${definition.name}.`,
      });
      continue;
    }

    try {
      await liferayPost(
        API.objectViews(resolvedErc),
        normalizeI18nKeys({
          ...view,
          objectDefinitionExternalReferenceCode: resolvedErc,
        })
      );
      log({
        phase: 'layouts-views',
        resource: `${exportErc}.view.${viewName}`,
        status: 'success',
        message: `Created view "${viewName}" on ${definition.name}.`,
      });
    } catch (error) {
      if (isAlreadyExistsError(error) || isRecoverableImportError(error)) {
        log({
          phase: 'layouts-views',
          resource: `${exportErc}.view.${viewName}`,
          status: 'skipped',
          message: `View "${viewName}" skipped: ${getErrorMessage(error)}`,
        });
        continue;
      }
      throw error;
    }
  }
}

export async function importLayoutsAndViews(
  definitions: ObjectDefinition[],
  log: LogFn,
  onItemProgress?: (current: number, total: number, label: string) => void
): Promise<{ errors: number }> {
  let errors = 0;

  for (let index = 0; index < definitions.length; index += 1) {
    const definition = definitions[index];
    onItemProgress?.(index + 1, definitions.length, definition.name);

    const result = await runSafely(
      'layouts-views',
      definition.externalReferenceCode,
      log,
      () => importLayoutsAndViewsForDefinition(definition, log)
    );
    if (!result.ok && !result.skipped) {
      errors += 1;
    }
  }

  return { errors };
}
