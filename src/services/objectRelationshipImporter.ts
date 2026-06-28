import {
  API,
  isAlreadyExistsError,
  isRecoverableImportError,
  liferayGet,
  liferayPost,
} from '@/lib/liferayApi';
import { getErrorMessage } from '@/lib/errorClassification';
import { runSafely } from '@/lib/safeImport';
import { sanitizeRelationship } from '@/lib/payloadSanitizer';
import { getResourceResolver } from '@/services/resourceResolver';
import type { ImportLogEntry, ObjectDefinition, ObjectRelationship } from '@/types/liferay';

type LogFn = (entry: Omit<ImportLogEntry, 'timestamp'>) => void;

interface RelationshipPage {
  items?: ObjectRelationship[];
}

function relationshipKey(relationship: ObjectRelationship): string {
  return [
    relationship.objectDefinitionExternalReferenceCode1,
    relationship.name,
    relationship.objectDefinitionExternalReferenceCode2,
    relationship.type,
  ].join('::');
}

export function collectRelationships(
  definitions: ObjectDefinition[]
): ObjectRelationship[] {
  const map = new Map<string, ObjectRelationship>();

  for (const definition of definitions) {
    for (const relationship of definition.objectRelationships ?? []) {
      const parentErc =
        relationship.objectDefinitionExternalReferenceCode1 || definition.externalReferenceCode;

      const normalized: ObjectRelationship = {
        ...relationship,
        objectDefinitionExternalReferenceCode1: parentErc,
      };

      map.set(relationshipKey(normalized), normalized);
    }
  }

  return Array.from(map.values());
}

async function relationshipExists(
  parentResolvedErc: string,
  relationship: ObjectRelationship
): Promise<boolean> {
  const page = await liferayGet<RelationshipPage>(
    API.objectRelationships(parentResolvedErc)
  );
  const items = page?.items ?? [];

  return items.some(
    (item) =>
      item.name === relationship.name ||
      item.externalReferenceCode === relationship.externalReferenceCode
  );
}

async function importSingleRelationship(
  relationship: ObjectRelationship,
  definitions: ObjectDefinition[],
  log: LogFn
): Promise<void> {
  const resolver = getResourceResolver();
  const exportParentErc = relationship.objectDefinitionExternalReferenceCode1;
  const exportChildErc = relationship.objectDefinitionExternalReferenceCode2;

  const parentDefinition = definitions.find(
    (d) => d.externalReferenceCode === exportParentErc
  );
  const childDefinition = definitions.find(
    (d) => d.externalReferenceCode === exportChildErc
  );

  const parentName = parentDefinition?.name ?? exportParentErc;
  const childName =
    relationship.objectDefinitionName2 ?? childDefinition?.name ?? exportChildErc;

  const parentLookup = await resolver.resolveObjectDefinition(exportParentErc, parentName);
  const childLookup = await resolver.resolveObjectDefinition(exportChildErc, childName);

  const resource = `${exportParentErc}.${relationship.name}`;

  if (!parentLookup.found || !childLookup.found) {
    log({
      phase: 'relationships',
      resource,
      status: 'skipped',
      message: `Skipped "${relationship.name}" — parent or child object not found on this environment.`,
    });
    return;
  }

  const parentResolvedErc = parentLookup.resolvedErc;
  const childResolvedErc = childLookup.resolvedErc;

  if (await relationshipExists(parentResolvedErc, relationship)) {
    log({
      phase: 'relationships',
      resource,
      status: 'skipped',
      message: `Relationship "${relationship.name}" already exists.`,
    });
    return;
  }

  const payload = sanitizeRelationship({
    ...relationship,
    objectDefinitionExternalReferenceCode1: parentResolvedErc,
    objectDefinitionExternalReferenceCode2: childResolvedErc,
  });

  try {
    await liferayPost(API.objectRelationships(parentResolvedErc), payload);
    log({
      phase: 'relationships',
      resource,
      status: 'success',
      message: `Created relationship "${relationship.name}" (${relationship.type}).`,
    });
  } catch (error) {
    if (isAlreadyExistsError(error) || isRecoverableImportError(error)) {
      log({
        phase: 'relationships',
        resource,
        status: 'skipped',
        message: `Relationship "${relationship.name}" skipped: ${getErrorMessage(error)}`,
      });
      return;
    }
    throw error;
  }
}

export async function importRelationships(
  definitions: ObjectDefinition[],
  log: LogFn
): Promise<{ errors: number }> {
  const relationships = collectRelationships(definitions);
  let errors = 0;

  for (const relationship of relationships) {
    const resource = `${relationship.objectDefinitionExternalReferenceCode1}.${relationship.name}`;
    const result = await runSafely('relationships', resource, log, () =>
      importSingleRelationship(relationship, definitions, log)
    );
    if (!result.ok && !result.skipped) {
      errors += 1;
    }
  }

  return { errors };
}
