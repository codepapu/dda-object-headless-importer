import {
  API,
  isAlreadyExistsError,
  isRecoverableImportError,
  liferayGet,
  liferayPost,
} from '@/lib/liferayApi';
import { getErrorMessage } from '@/lib/errorClassification';
import { runSafely } from '@/lib/safeImport';
import {
  isRelationshipDependentAggregationField,
  isRelationshipField,
} from '@/lib/payloadSanitizer';
import {
  fetchServerObjectFields,
  fieldExistsOnServer,
  prepareFieldForImport,
} from '@/services/objectFieldService';
import { getResourceResolver } from '@/services/resourceResolver';
import type { ImportLogEntry, ObjectDefinition, ObjectField } from '@/types/liferay';

type LogFn = (entry: Omit<ImportLogEntry, 'timestamp'>) => void;

function getRelationshipDependentFields(definition: ObjectDefinition): ObjectField[] {
  return (definition.objectFields ?? []).filter(
    (field) =>
      isRelationshipField(field) || isRelationshipDependentAggregationField(field)
  );
}

async function fieldExistsOnObject(
  resolvedObjectErc: string,
  field: ObjectField
): Promise<boolean> {
  if (field.externalReferenceCode) {
    const byErc = await liferayGet<ObjectField>(
      API.objectFieldByErc(resolvedObjectErc, field.externalReferenceCode)
    );
    if (byErc) {
      return true;
    }
  }

  const existingFields = await fetchServerObjectFields(resolvedObjectErc);
  return fieldExistsOnServer(existingFields, field);
}

async function importAggregationFieldsForDefinition(
  definition: ObjectDefinition,
  log: LogFn
): Promise<void> {
  const exportErc = definition.externalReferenceCode;
  const dependentFields = getRelationshipDependentFields(definition);

  if (dependentFields.length === 0) {
    return;
  }

  const resolver = getResourceResolver();
  const lookup = await resolver.resolveObjectDefinition(exportErc, definition.name);

  if (!lookup.found || !lookup.resolved) {
    return;
  }

  const resolvedErc = lookup.resolvedErc;
  const existingFields = await fetchServerObjectFields(resolvedErc);

  for (const field of dependentFields) {
    const resource = `${exportErc}.${field.name}`;

    if (await fieldExistsOnObject(resolvedErc, field)) {
      log({
        phase: 'aggregation-fields',
        resource,
        status: 'skipped',
        message: `Field "${field.name}" (${field.businessType}) already exists.`,
      });
      continue;
    }

    try {
      const prepared = await prepareFieldForImport(field);
      await liferayPost(API.objectFields(resolvedErc), prepared);
      existingFields.push(field);
      log({
        phase: 'aggregation-fields',
        resource,
        status: 'success',
        message: `Added ${field.businessType} field "${field.name}".`,
      });
    } catch (error) {
      if (isAlreadyExistsError(error) || isRecoverableImportError(error)) {
        log({
          phase: 'aggregation-fields',
          resource,
          status: 'skipped',
          message: `Field "${field.name}" skipped: ${getErrorMessage(error)}`,
        });
        continue;
      }
      throw error;
    }
  }
}

export async function importAggregationFields(
  definitions: ObjectDefinition[],
  log: LogFn,
  onItemProgress?: (current: number, total: number, label: string) => void
): Promise<{ errors: number }> {
  let errors = 0;

  for (let index = 0; index < definitions.length; index += 1) {
    const definition = definitions[index];
    onItemProgress?.(index + 1, definitions.length, definition.name);

    const result = await runSafely(
      'aggregation-fields',
      definition.externalReferenceCode,
      log,
      () => importAggregationFieldsForDefinition(definition, log)
    );
    if (!result.ok && !result.skipped) {
      errors += 1;
    }
  }

  return { errors };
}

export function countAggregationFields(definitions: ObjectDefinition[]): number {
  return definitions.reduce(
    (total, definition) => total + getRelationshipDependentFields(definition).length,
    0
  );
}
