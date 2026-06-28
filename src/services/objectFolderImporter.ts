import { folderLookupNames, resolveFolderSeed } from '@/lib/folderMetadata';
import {
  API,
  getErrorMessage,
  isAlreadyExistsError,
  liferayGet,
  liferayPatch,
  liferayPost,
  liferayPut,
} from '@/lib/liferayApi';
import { toLabelMap } from '@/lib/payloadSanitizer';
import { loadObjectDefinitionDetails } from '@/services/objectFieldService';
import { getResourceResolver } from '@/services/resourceResolver';
import type { ImportLogEntry, ObjectDefinition, ObjectFolder } from '@/types/liferay';

type LogFn = (entry: Omit<ImportLogEntry, 'timestamp'>) => void;
type ItemProgressFn = (current: number, total: number, label: string) => void;

export interface ResolvedFolder {
  erc: string;
  id?: number;
  name: string;
  label?: ObjectFolder['label'];
}

export function folderNameFromExportErc(erc: string): string {
  return (
    resolveFolderSeed(erc).name ?? (erc.replace(/[^a-zA-Z0-9]/g, '') || erc)
  );
}

export function resolveFolderMeta(
  exportFolderErc: string,
  explicit?: ObjectFolder
): ObjectFolder {
  return resolveFolderSeed(exportFolderErc, explicit);
}

export async function verifyFolderOnServer(
  exportErc: string,
  folderName: string,
  folderMeta?: ObjectFolder
): Promise<ObjectFolder | undefined> {
  const seed = resolveFolderSeed(exportErc, folderMeta);
  const byErc = await liferayGet<ObjectFolder>(API.objectFolderByErc(exportErc));
  if (byErc) {
    return byErc;
  }

  const resolver = getResourceResolver();
  const lookup = await resolver.resolveObjectFolder(
    exportErc,
    folderName || seed.name || folderNameFromExportErc(exportErc),
    folderLookupNames(exportErc, seed)
  );
  return lookup.resolved;
}

export async function resolveFolderForAssignment(
  exportFolderErc: string,
  folderName: string,
  folderMeta?: ObjectFolder
): Promise<ResolvedFolder | undefined> {
  const seed = resolveFolderSeed(exportFolderErc, folderMeta);
  const folder = await verifyFolderOnServer(
    exportFolderErc,
    folderName || seed.name || folderNameFromExportErc(exportFolderErc),
    seed
  );

  if (!folder) {
    return undefined;
  }

  return {
    erc: folder.externalReferenceCode,
    name: folder.name,
    id: folder.id,
    label: folder.label,
  };
}

/**
 * Ensures the export folder exists on the server and returns its resolved ERC + ID.
 * Never returns an unverified export ERC.
 */
export async function ensureAndResolveFolderForDefinition(
  exportFolderErc: string,
  folderMeta: ObjectFolder | undefined,
  log: LogFn
): Promise<ResolvedFolder | undefined> {
  const seed = resolveFolderSeed(exportFolderErc, folderMeta);

  try {
    const ensured = await ensureExportFolderExists(seed, log);
    return {
      erc: ensured.externalReferenceCode,
      id: ensured.id,
      name: ensured.name,
      label: ensured.label,
    };
  } catch {
    const resolved = await resolveFolderForAssignment(
      exportFolderErc,
      seed.name ?? folderNameFromExportErc(exportFolderErc),
      seed
    );
    return resolved;
  }
}

function buildObjectFolderUpdatePayload(
  freshObject: ObjectDefinition,
  folder: ResolvedFolder
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    externalReferenceCode: freshObject.externalReferenceCode,
    name: freshObject.name,
    label: freshObject.label ?? toLabelMap(undefined, freshObject.name),
    pluralLabel:
      freshObject.pluralLabel ??
      freshObject.label ??
      toLabelMap(undefined, freshObject.name),
    scope: freshObject.scope ?? 'company',
    objectFolderExternalReferenceCode: folder.erc,
    enableCategorization: freshObject.enableCategorization ?? false,
    enableComments: freshObject.enableComments ?? false,
    enableIndexSearch: freshObject.enableIndexSearch ?? true,
    enableLocalization: freshObject.enableLocalization ?? false,
    enableObjectEntryDraft: freshObject.enableObjectEntryDraft ?? false,
    enableObjectEntryHistory: freshObject.enableObjectEntryHistory ?? false,
    panelCategoryKey: freshObject.panelCategoryKey ?? 'control_panel.object',
    portlet: freshObject.portlet ?? true,
    titleObjectFieldName: freshObject.titleObjectFieldName,
    parameterRequired: freshObject.parameterRequired ?? false,
    defaultLanguageId: freshObject.defaultLanguageId ?? 'en_US',
  };

  if (folder.id) {
    payload.objectFolderId = folder.id;
  }

  return payload;
}

async function linkObjectToFolderViaFolderApi(
  folder: ResolvedFolder,
  resolvedObjectErc: string,
  log: LogFn
): Promise<boolean> {
  const payload = {
    externalReferenceCode: folder.erc,
    name: folder.name,
    label: folder.label ?? toLabelMap(undefined, folder.name),
    objectFolderItems: [
      {
        objectDefinitionExternalReferenceCode: resolvedObjectErc,
        linkedObjectDefinition: false,
        positionX: 0,
        positionY: 0,
      },
    ],
  };

  try {
    if (folder.id) {
      await liferayPut(API.objectFolderById(folder.id), payload);
    } else {
      await liferayPut(API.objectFolderPutByErc(folder.erc), payload);
    }
    return true;
  } catch (error) {
    log({
      phase: 'folders',
      resource: resolvedObjectErc,
      status: 'running',
      message: `Folder link via object-folder API failed: ${getErrorMessage(error)}`,
    });
    return false;
  }
}

export async function ensureExportFolderExists(
  folder: ObjectFolder,
  log: LogFn
): Promise<ObjectFolder> {
  const exportErc = folder.externalReferenceCode;
  const resolver = getResourceResolver();

  const existing = await verifyFolderOnServer(exportErc, folder.name, folder);
  if (existing) {
    resolver.registerCreatedFolder(exportErc, existing);
    const systemErc = existing.externalReferenceCode;
    const message =
      systemErc !== exportErc
        ? `Folder "${folder.label?.en_US ?? folder.name}" already exists (server ERC: "${systemErc}").`
        : `Folder "${folder.label?.en_US ?? folder.name}" already exists.`;

    log({
      phase: 'folders',
      resource: exportErc,
      status: 'skipped',
      message,
    });
    return existing;
  }

  const payload = {
    externalReferenceCode: exportErc,
    name: folder.name,
    label: toLabelMap(folder.label, folder.name),
  };

  log({
    phase: 'folders',
    resource: exportErc,
    status: 'running',
    message: `Creating folder "${folder.label?.en_US ?? folder.name}"…`,
  });

  try {
    const created = await liferayPost<ObjectFolder>(API.objectFolders(), payload);
    const verified =
      created ??
      (await liferayGet<ObjectFolder>(API.objectFolderByErc(exportErc))) ??
      (await verifyFolderOnServer(exportErc, folder.name, folder));

    if (!verified) {
      throw new Error(
        `Folder "${folder.label?.en_US ?? folder.name}" was not found after create.`
      );
    }

    resolver.registerCreatedFolder(exportErc, verified);
    log({
      phase: 'folders',
      resource: exportErc,
      status: 'success',
      message: `Created folder "${folder.label?.en_US ?? folder.name}".`,
    });
    return verified;
  } catch (error) {
    if (isAlreadyExistsError(error)) {
      const retry = await verifyFolderOnServer(exportErc, folder.name, folder);
      if (retry) {
        resolver.registerCreatedFolder(exportErc, retry);
        log({
          phase: 'folders',
          resource: exportErc,
          status: 'skipped',
          message: `Folder "${folder.name}" already exists (conflict handled).`,
        });
        return retry;
      }
    }

    log({
      phase: 'folders',
      resource: exportErc,
      status: 'error',
      message: `Could not create folder "${folder.label?.en_US ?? folder.name}": ${getErrorMessage(error)}`,
    });
    throw error;
  }
}

export async function importObjectFolders(
  folders: ObjectFolder[],
  log: LogFn,
  onItemProgress?: ItemProgressFn
): Promise<{ errors: number }> {
  let errors = 0;

  for (let index = 0; index < folders.length; index += 1) {
    const folder = folders[index];
    onItemProgress?.(index + 1, folders.length, folder.name);

    try {
      await ensureExportFolderExists(folder, log);
    } catch {
      errors += 1;
    }
  }

  return { errors };
}

export async function ensureFoldersForDefinitions(
  definitions: ObjectDefinition[],
  explicitFolders: ObjectFolder[],
  log: LogFn
): Promise<{ errors: number }> {
  let errors = 0;
  const folderByErc = new Map(
    explicitFolders.map((folder) => [folder.externalReferenceCode, folder])
  );

  const neededErcs = new Set<string>();
  for (const definition of definitions) {
    const erc = definition.objectFolderExternalReferenceCode;
    if (erc) {
      neededErcs.add(erc);
    }
  }

  for (const erc of neededErcs) {
    const explicit = folderByErc.get(erc);
    const folder = resolveFolderSeed(erc, explicit);

    try {
      await ensureExportFolderExists(folder, log);
    } catch {
      errors += 1;
    }
  }

  return { errors };
}

export async function assignObjectToFolder(
  exportObjectErc: string,
  exportFolderErc: string,
  objectName: string,
  folderMeta: ObjectFolder | undefined,
  log: LogFn
): Promise<void> {
  const resolver = getResourceResolver();
  const objectLookup = await resolver.resolveObjectDefinition(exportObjectErc, objectName);

  if (!objectLookup.found) {
    log({
      phase: 'folders',
      resource: exportObjectErc,
      status: 'skipped',
      message: `Object "${objectName}" not found — cannot assign folder.`,
    });
    return;
  }

  const resolvedObjectErc = objectLookup.resolvedErc;
  const freshObject =
    (await loadObjectDefinitionDetails(resolvedObjectErc)) ?? objectLookup.resolved;

  if (!freshObject) {
    return;
  }

  const seed = resolveFolderSeed(exportFolderErc, folderMeta);
  let folder = await resolveFolderForAssignment(
    exportFolderErc,
    seed.name ?? folderNameFromExportErc(exportFolderErc),
    seed
  );

  if (!folder) {
    try {
      await ensureExportFolderExists(seed, log);
    } catch {
      /* logged in ensureExportFolderExists */
    }
    folder = await resolveFolderForAssignment(
      exportFolderErc,
      seed.name ?? folderNameFromExportErc(exportFolderErc),
      seed
    );
  }

  if (!folder) {
    log({
      phase: 'folders',
      resource: exportObjectErc,
      status: 'error',
      message: `Folder "${exportFolderErc}" not found — assign "${objectName}" manually.`,
    });
    return;
  }

  const currentFolderErc = freshObject.objectFolderExternalReferenceCode;
  if (currentFolderErc === folder.erc) {
    log({
      phase: 'folders',
      resource: exportObjectErc,
      status: 'skipped',
      message: `"${objectName}" is already in folder "${folder.name}".`,
    });
    return;
  }

  const objectId = freshObject.id;
  if (!objectId) {
    log({
      phase: 'folders',
      resource: exportObjectErc,
      status: 'error',
      message: `Could not assign folder for "${objectName}" — missing object ID.`,
    });
    return;
  }

  const updatePayload = buildObjectFolderUpdatePayload(freshObject, folder);
  const assignmentErrors: string[] = [];

  const linkedViaFolderApi = await linkObjectToFolderViaFolderApi(
    folder,
    resolvedObjectErc,
    log
  );
  if (!linkedViaFolderApi) {
    assignmentErrors.push('object-folder PUT failed');
  }

  let verify = await loadObjectDefinitionDetails(resolvedObjectErc);
  if (verify?.objectFolderExternalReferenceCode !== folder.erc) {
    try {
      await liferayPut(API.objectDefinitionById(objectId), updatePayload);
    } catch (putError) {
      assignmentErrors.push(`PUT: ${getErrorMessage(putError)}`);
      try {
        await liferayPut(API.objectDefinitionByErc(resolvedObjectErc), updatePayload);
      } catch (ercPutError) {
        assignmentErrors.push(`PUT by ERC: ${getErrorMessage(ercPutError)}`);
        try {
          await liferayPatch(API.objectDefinitionById(objectId), {
            objectFolderExternalReferenceCode: folder.erc,
            ...(folder.id ? { objectFolderId: folder.id } : {}),
          });
        } catch (patchError) {
          assignmentErrors.push(`PATCH: ${getErrorMessage(patchError)}`);
        }
      }
    }
    verify = await loadObjectDefinitionDetails(resolvedObjectErc);
  }

  if (verify?.objectFolderExternalReferenceCode === folder.erc) {
    resolver.registerCreatedObject(exportObjectErc, {
      ...freshObject,
      objectFolderExternalReferenceCode: folder.erc,
    });

    log({
      phase: 'folders',
      resource: exportObjectErc,
      status: 'success',
      message: `Assigned "${objectName}" to folder "${folder.name}".`,
    });
    return;
  }

  log({
    phase: 'folders',
    resource: exportObjectErc,
    status: 'error',
    message:
      assignmentErrors.length > 0
        ? `Folder assignment for "${objectName}" failed: ${assignmentErrors.join(' | ')}`
        : `Folder assignment for "${objectName}" did not stick — still in "${verify?.objectFolderExternalReferenceCode ?? 'default'}".`,
  });
}

export async function assignDefinitionToExportFolder(
  definition: ObjectDefinition,
  folderMeta: ObjectFolder | undefined,
  log: LogFn
): Promise<void> {
  const folderErc = definition.objectFolderExternalReferenceCode;
  if (!folderErc) {
    return;
  }

  const seed = resolveFolderSeed(folderErc, folderMeta);

  await assignObjectToFolder(
    definition.externalReferenceCode,
    folderErc,
    definition.name,
    seed,
    log
  );
}
