import {
  API,
  isAlreadyExistsError,
  liferayPost,
  liferayPut,
} from '@/lib/liferayApi';
import { runSafely } from '@/lib/safeImport';
import {
  mergeListTypeEntries,
  normalizeListTypeDefinition,
  toLabelMap,
} from '@/lib/payloadSanitizer';
import { getResourceResolver } from '@/services/resourceResolver';
import type { ImportLogEntry, ListTypeDefinition } from '@/types/liferay';

type LogFn = (entry: Omit<ImportLogEntry, 'timestamp'>) => void;

async function ensureListTypeDefinition(
  definition: ListTypeDefinition,
  log: LogFn
): Promise<void> {
  const exportErc = definition.externalReferenceCode;
  const normalized = normalizeListTypeDefinition(definition);
  const resolver = getResourceResolver();

  const lookup = await resolver.resolveListType(exportErc, definition.name);

  if (lookup.found && lookup.resolved) {
    const systemErc = lookup.resolved.externalReferenceCode;

    if (lookup.matchedBy === 'name' && systemErc !== exportErc) {
      log({
        phase: 'picklists',
        resource: exportErc,
        status: 'skipped',
        message: `Picklist "${definition.name}" already exists as ERC "${systemErc}" (export ERC "${exportErc}") — no duplicate created.`,
      });
    }

    const mergedEntries = mergeListTypeEntries(
      lookup.resolved.listTypeEntries ?? [],
      normalized.listTypeEntries ?? []
    );

    const onlyMissingEntries = mergedEntries.filter(
      (entry) =>
        !(lookup.resolved?.listTypeEntries ?? []).some(
          (existingEntry) => existingEntry.key === entry.key
        )
    );

    if (onlyMissingEntries.length === 0) {
      log({
        phase: 'picklists',
        resource: exportErc,
        status: 'skipped',
        message: `Picklist "${definition.name}" already up to date.`,
      });
      return;
    }

    await liferayPut(API.listTypeByErc(systemErc), {
      externalReferenceCode: systemErc,
      name: normalized.name,
      name_i18n: normalized.name_i18n ?? toLabelMap(undefined, normalized.name),
      listTypeEntries: mergedEntries,
    });

    log({
      phase: 'picklists',
      resource: exportErc,
      status: 'success',
      message: `Updated picklist "${definition.name}" with ${onlyMissingEntries.length} new entries.`,
    });
    return;
  }

  try {
    const created = await liferayPost<ListTypeDefinition>(API.listTypes(), normalized);
    if (created) {
      resolver.registerCreatedListType(exportErc, created);
    }
    log({
      phase: 'picklists',
      resource: exportErc,
      status: 'success',
      message: `Created picklist "${definition.name}".`,
    });
  } catch (error) {
    if (isAlreadyExistsError(error)) {
      const retry = await resolver.resolveListType(exportErc, definition.name);
      if (retry.found) {
        log({
          phase: 'picklists',
          resource: exportErc,
          status: 'skipped',
          message: `Picklist "${definition.name}" already exists (conflict handled).`,
        });
        return;
      }
    }
    throw error;
  }
}

export async function importPicklists(
  definitions: ListTypeDefinition[],
  log: LogFn,
  onItemProgress?: (current: number, total: number, label: string) => void
): Promise<{ errors: number }> {
  let errors = 0;

  for (let index = 0; index < definitions.length; index += 1) {
    const definition = definitions[index];
    onItemProgress?.(index + 1, definitions.length, definition.name);

    const result = await runSafely(
      'picklists',
      definition.externalReferenceCode,
      log,
      () => ensureListTypeDefinition(definition, log)
    );
    if (!result.ok && !result.skipped) {
      errors += 1;
    }
  }

  return { errors };
}
