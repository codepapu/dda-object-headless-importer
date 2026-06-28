import { API, liferayGet } from '@/lib/liferayApi';
import {
  fetchAllObjectDefinitions,
  fetchAllObjectFolders,
  fetchAllPages,
} from '@/lib/liferayPagination';
import type {
  ObjectAction,
  ObjectDefinition,
  ObjectField,
  ObjectFolder,
  ObjectRelationship,
  ObjectValidationRule,
} from '@/types/liferay';

export interface ServerObjectItem {
  id: number;
  erc: string;
  name: string;
  label: string;
  folderErc?: string;
  folderName?: string;
  system: boolean;
  canDelete: boolean;
  outgoingLinks: number;
  incomingLinks: number;
}

export interface ServerFolderGroup {
  id?: number;
  erc: string;
  name: string;
  label: string;
  objects: ServerObjectItem[];
}

export interface ServerInventory {
  folders: ServerFolderGroup[];
  ungrouped: ServerObjectItem[];
  totalObjects: number;
  totalDeletable: number;
}

export interface InventoryProgress {
  current: number;
  total: number;
  label: string;
}

function getLabel(item: { label?: Record<string, string>; name?: string }): string {
  return item.label?.en_US ?? item.label?.['en-US'] ?? item.name ?? 'Unnamed';
}

function isDeletableObject(definition: ObjectDefinition): boolean {
  if (definition.system) {
    return false;
  }
  const name = definition.name?.toUpperCase() ?? '';
  if (name === 'L_USER' || name === 'L_ACCOUNT' || name === 'L_ORGANIZATION') {
    return false;
  }
  return Boolean(definition.id);
}

export async function scanServerInventory(
  onProgress?: (progress: InventoryProgress) => void
): Promise<ServerInventory> {
  const [folders, definitions] = await Promise.all([
    fetchAllObjectFolders(),
    fetchAllObjectDefinitions(),
  ]);

  const folderByErc = new Map<string, ObjectFolder>();
  for (const folder of folders) {
    folderByErc.set(folder.externalReferenceCode, folder);
  }

  const deletable = definitions.filter(isDeletableObject);
  const incomingCounts = new Map<string, number>();
  const outgoingCounts = new Map<string, number>();

  let current = 0;
  const total = deletable.length;

  for (const definition of deletable) {
    current += 1;
    onProgress?.({
      current,
      total,
      label: getLabel(definition),
    });

    const relationships = await fetchAllPages<ObjectRelationship>(
      API.objectRelationships(definition.externalReferenceCode)
    );

    outgoingCounts.set(definition.externalReferenceCode, relationships.length);

    for (const relationship of relationships) {
      const childErc = relationship.objectDefinitionExternalReferenceCode2;
      if (childErc) {
        incomingCounts.set(childErc, (incomingCounts.get(childErc) ?? 0) + 1);
      }
    }
  }

  const toServerItem = (definition: ObjectDefinition): ServerObjectItem => {
    const folderErc = definition.objectFolderExternalReferenceCode;
    const folder = folderErc ? folderByErc.get(folderErc) : undefined;

    return {
      id: definition.id as number,
      erc: definition.externalReferenceCode,
      name: definition.name,
      label: getLabel(definition),
      folderErc,
      folderName: folder ? getLabel(folder) : undefined,
      system: Boolean(definition.system),
      canDelete: isDeletableObject(definition),
      outgoingLinks: outgoingCounts.get(definition.externalReferenceCode) ?? 0,
      incomingLinks: incomingCounts.get(definition.externalReferenceCode) ?? 0,
    };
  };

  const items = deletable.map(toServerItem);
  const grouped = new Map<string, ServerObjectItem[]>();
  const ungrouped: ServerObjectItem[] = [];

  for (const item of items) {
    if (item.folderErc) {
      const list = grouped.get(item.folderErc) ?? [];
      list.push(item);
      grouped.set(item.folderErc, list);
    } else {
      ungrouped.push(item);
    }
  }

  const folderGroups: ServerFolderGroup[] = folders.map((folder) => ({
    id: folder.id,
    erc: folder.externalReferenceCode,
    name: folder.name,
    label: getLabel(folder),
    objects: grouped.get(folder.externalReferenceCode) ?? [],
  }));

  for (const [folderErc, objects] of grouped) {
    if (!folderByErc.has(folderErc)) {
      ungrouped.push(...objects);
    }
  }

  return {
    folders: folderGroups.filter((group) => group.objects.length > 0 || group.id),
    ungrouped,
    totalObjects: items.length,
    totalDeletable: items.filter((item) => item.canDelete).length,
  };
}

export async function loadObjectDetails(
  objectErc: string
): Promise<ObjectDefinition | undefined> {
  return liferayGet<ObjectDefinition>(API.objectDefinitionByErc(objectErc));
}

export interface RelationshipRef {
  parentErc: string;
  parentLabel: string;
  relationshipErc: string;
  relationshipName: string;
  relationshipId?: number;
}

export async function listIncomingRelationships(
  targetErc: string,
  definitions: ObjectDefinition[]
): Promise<RelationshipRef[]> {
  const refs: RelationshipRef[] = [];

  for (const definition of definitions) {
    if (definition.system || !isDeletableObject(definition)) {
      continue;
    }

    const relationships = await fetchAllPages<ObjectRelationship>(
      API.objectRelationships(definition.externalReferenceCode)
    );

    for (const relationship of relationships) {
      if (relationship.objectDefinitionExternalReferenceCode2 !== targetErc) {
        continue;
      }

      refs.push({
        parentErc: definition.externalReferenceCode,
        parentLabel: getLabel(definition),
        relationshipErc: relationship.externalReferenceCode,
        relationshipName: relationship.name,
        relationshipId: relationship.id,
      });
    }
  }

  return refs;
}

export type { ObjectAction, ObjectField, ObjectRelationship, ObjectValidationRule };
