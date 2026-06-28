import type { ObjectFolder } from '@/types/liferay';

/**
 * Canonical object-folder metadata aligned with object-batch-site-initializer.
 * Used when exports lack an explicit Object_Folder JSON file.
 */
const CANONICAL_FOLDERS: Record<string, ObjectFolder> = {
  'data-and-statistics-objects': {
    externalReferenceCode: 'data-and-statistics-objects',
    name: 'DataAndStatistics',
    label: { en_US: 'Data and Statistics' },
  },
  'dda-objects': {
    externalReferenceCode: 'dda-objects',
    name: 'DDA',
    label: { en_US: 'DDA' },
  },
  'Statistical Survey': {
    externalReferenceCode: 'Statistical Survey',
    name: 'StatisticalSurvey',
    label: { en_US: 'Statistical Survey' },
  },
};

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
