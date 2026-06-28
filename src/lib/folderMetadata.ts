import type { ObjectFolder } from '@/types/liferay';

/**
 * Optional fallback folder metadata when exports lack an explicit Object_Folder JSON file.
 * Add project-specific entries here if needed; otherwise resolveFolderSeed derives names from ERC.
 */
const CANONICAL_FOLDERS: Record<string, ObjectFolder> = {};

export function getCanonicalFolderMetadata(exportErc: string): ObjectFolder | undefined {
  return CANONICAL_FOLDERS[exportErc];
}

export function resolveFolderSeed(exportErc: string, explicit?: ObjectFolder): ObjectFolder {
  if (explicit) {
    return explicit;
  }

  const canonical = getCanonicalFolderMetadata(exportErc);
  if (canonical) {
    return { ...canonical };
  }

  const compact = exportErc.replace(/[^a-zA-Z0-9]/g, '');
  return {
    externalReferenceCode: exportErc,
    name: compact || exportErc,
    label: {
      en_US: exportErc
        .replace(/-/g, ' ')
        .replace(/\b\w/g, (char) => char.toUpperCase()),
    },
  };
}

export function folderLookupNames(exportErc: string, explicit?: ObjectFolder): string[] {
  const seed = resolveFolderSeed(exportErc, explicit);
  const names = new Set<string>();

  if (seed.name) {
    names.add(seed.name);
  }
  if (seed.label?.en_US) {
    names.add(seed.label.en_US);
  }
  names.add(exportErc);

  const compact = exportErc.replace(/[^a-zA-Z0-9]/g, '');
  if (compact) {
    names.add(compact);
  }

  return Array.from(names);
}
