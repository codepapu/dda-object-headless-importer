import { API, liferayGet } from '@/lib/liferayApi';
import { fetchAllPages } from '@/lib/liferayPagination';
import {
  isRelationshipDependentAggregationField,
  isRelationshipField,
  sanitizeObjectField,
  stripRelationshipFields,
  stripSystemFields,
} from '@/lib/payloadSanitizer';
import { getResourceResolver } from '@/services/resourceResolver';
import type { ObjectDefinition, ObjectField } from '@/types/liferay';

export async function fetchServerObjectFields(
  resolvedObjectErc: string
): Promise<ObjectField[]> {
  return fetchAllPages<ObjectField>(API.objectFields(resolvedObjectErc));
}

export function getImportableCustomFields(definition: ObjectDefinition): ObjectField[] {
  return stripRelationshipFields(stripSystemFields(definition.objectFields ?? []));
}

export function fieldExistsOnServer(
  serverFields: ObjectField[],
  desiredField: ObjectField
): boolean {
  return serverFields.some((field) => {
    if (field.name === desiredField.name) {
      return true;
    }
    if (
      desiredField.externalReferenceCode &&
      field.externalReferenceCode === desiredField.externalReferenceCode
    ) {
      return true;
    }
    return false;
  });
}

export async function prepareFieldForImport(field: ObjectField): Promise<ObjectField> {
  const resolver = getResourceResolver();
  let prepared = sanitizeObjectField(field);

  if (prepared.listTypeDefinitionExternalReferenceCode) {
    const exportPicklistErc = prepared.listTypeDefinitionExternalReferenceCode;
    const lookup = await resolver.resolveListType(exportPicklistErc, exportPicklistErc);
    if (lookup.found && lookup.resolved) {
      prepared = {
        ...prepared,
        listTypeDefinitionExternalReferenceCode:
          lookup.resolved.externalReferenceCode,
      };
    }
  }

  return prepared;
}

async function fieldExistsByErc(
  resolvedObjectErc: string,
  field: ObjectField
): Promise<boolean> {
  if (!field.externalReferenceCode) {
    return false;
  }

  const byErc = await liferayGet<ObjectField>(
    API.objectFieldByErc(resolvedObjectErc, field.externalReferenceCode)
  );
  return Boolean(byErc);
}

export async function getMissingImportableFields(
  resolvedObjectErc: string,
  desired: ObjectDefinition
): Promise<ObjectField[]> {
  const serverFields = await fetchServerObjectFields(resolvedObjectErc);
  const desiredFields = getImportableCustomFields(desired);
  const missing: ObjectField[] = [];

  for (const field of desiredFields) {
    if (fieldExistsOnServer(serverFields, field)) {
      continue;
    }

    if (await fieldExistsByErc(resolvedObjectErc, field)) {
      continue;
    }

    missing.push(field);
  }

  return missing;
}

export function isDeferredField(field: ObjectField): boolean {
  return isRelationshipField(field) || isRelationshipDependentAggregationField(field);
}

export async function loadObjectDefinitionDetails(
  exportErc: string
): Promise<ObjectDefinition | undefined> {
  return liferayGet<ObjectDefinition>(API.objectDefinitionByErc(exportErc));
}
