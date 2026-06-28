import { folderLookupNames } from '@/lib/folderMetadata';
import { API, liferayGet } from '@/lib/liferayApi';
import { fetchAllPages } from '@/lib/liferayPagination';
import type { ListTypeDefinition, ObjectDefinition, ObjectFolder } from '@/types/liferay';

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

function getLabelEn(item: { label?: Record<string, string>; name?: string }): string {
  return item.label?.en_US ?? item.label?.['en-US'] ?? item.name ?? '';
}

function folderMatchesExport(
  item: ObjectFolder,
  exportErc: string,
  lookupNames: string[]
): boolean {
  const folderName = normalizeKey(item.name);
  const folderLabel = normalizeKey(getLabelEn(item));
  const folderErc = normalizeKey(item.externalReferenceCode);
  const normalizedExportErc = normalizeKey(exportErc);

  const normalizedLookup = new Set(
    lookupNames.map((name) => normalizeKey(name)).filter(Boolean)
  );
  normalizedLookup.add(normalizedExportErc);

  for (const candidate of normalizedLookup) {
    if (
      folderName === candidate ||
      folderLabel === candidate ||
      folderErc === candidate
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Resolves export ERCs to the ERC that actually exists on this environment.
 * Prevents duplicates when dev/stg/prod use different ERCs for the same logical resource.
 */
export class ResourceResolver {
  private readonly listTypeByExportErc = new Map<string, ListTypeDefinition>();
  private readonly objectByExportErc = new Map<string, ObjectDefinition>();
  private readonly folderByExportErc = new Map<string, ObjectFolder>();

  private listTypesCache: ListTypeDefinition[] | null = null;
  private objectDefinitionsCache: ObjectDefinition[] | null = null;
  private objectFoldersCache: ObjectFolder[] | null = null;

  private async getListTypes(): Promise<ListTypeDefinition[]> {
    if (!this.listTypesCache) {
      this.listTypesCache = await fetchAllPages<ListTypeDefinition>(API.listTypes());
    }
    return this.listTypesCache;
  }

  private async getObjectDefinitions(): Promise<ObjectDefinition[]> {
    if (!this.objectDefinitionsCache) {
      this.objectDefinitionsCache = await fetchAllPages<ObjectDefinition>(
        API.objectDefinitions()
      );
    }
    return this.objectDefinitionsCache;
  }

  private async getObjectFolders(): Promise<ObjectFolder[]> {
    if (!this.objectFoldersCache) {
      this.objectFoldersCache = await fetchAllPages<ObjectFolder>(API.objectFolders());
    }
    return this.objectFoldersCache;
  }

  invalidateCache(): void {
    this.listTypesCache = null;
    this.objectDefinitionsCache = null;
    this.objectFoldersCache = null;
  }

  async resolveListType(
    exportErc: string,
    name: string
  ): Promise<{ found: boolean; resolved: ListTypeDefinition | undefined; matchedBy: 'erc' | 'name' | 'none' }> {
    const cached = this.listTypeByExportErc.get(exportErc);
    if (cached) {
      return { found: true, resolved: cached, matchedBy: 'erc' };
    }

    const byErc = await liferayGet<ListTypeDefinition>(API.listTypeByErc(exportErc));
    if (byErc) {
      this.listTypeByExportErc.set(exportErc, byErc);
      return { found: true, resolved: byErc, matchedBy: 'erc' };
    }

    const normalizedName = normalizeKey(name);
    const byName = (await this.getListTypes()).find(
      (item) =>
        normalizeKey(item.name) === normalizedName ||
        normalizeKey(item.externalReferenceCode) === normalizedName
    );

    if (byName) {
      this.listTypeByExportErc.set(exportErc, byName);
      return { found: true, resolved: byName, matchedBy: 'name' };
    }

    return { found: false, resolved: undefined, matchedBy: 'none' };
  }

  async resolveObjectFolder(
    exportErc: string,
    name: string,
    lookupNames: string[] = []
  ): Promise<{ found: boolean; resolved: ObjectFolder | undefined; matchedBy: 'erc' | 'name' | 'none' }> {
    const cached = this.folderByExportErc.get(exportErc);
    if (cached) {
      return { found: true, resolved: cached, matchedBy: 'erc' };
    }

    const byErc = await liferayGet<ObjectFolder>(API.objectFolderByErc(exportErc));
    if (byErc) {
      this.folderByExportErc.set(exportErc, byErc);
      return { found: true, resolved: byErc, matchedBy: 'erc' };
    }

    const namesToTry = lookupNames.length > 0 ? lookupNames : folderLookupNames(exportErc);
    if (name && !namesToTry.includes(name)) {
      namesToTry.push(name);
    }

    const byName = (await this.getObjectFolders()).find((item) =>
      folderMatchesExport(item, exportErc, namesToTry)
    );

    if (byName) {
      this.folderByExportErc.set(exportErc, byName);
      return { found: true, resolved: byName, matchedBy: 'name' };
    }

    return { found: false, resolved: undefined, matchedBy: 'none' };
  }

  async resolveObjectDefinition(
    exportErc: string,
    name: string
  ): Promise<{
    found: boolean;
    resolved: ObjectDefinition | undefined;
    resolvedErc: string;
    matchedBy: 'erc' | 'name' | 'none';
  }> {
    const cached = this.objectByExportErc.get(exportErc);
    if (cached) {
      return {
        found: true,
        resolved: cached,
        resolvedErc: cached.externalReferenceCode,
        matchedBy: 'erc',
      };
    }

    const byErc = await liferayGet<ObjectDefinition>(API.objectDefinitionByErc(exportErc));
    if (byErc) {
      this.objectByExportErc.set(exportErc, byErc);
      return {
        found: true,
        resolved: byErc,
        resolvedErc: byErc.externalReferenceCode,
        matchedBy: 'erc',
      };
    }

    const normalizedName = normalizeKey(name);
    const normalizedExportErc = normalizeKey(exportErc);

    const byName = (await this.getObjectDefinitions()).find((item) => {
      const objectName = normalizeKey(item.name);
      const objectLabel = normalizeKey(getLabelEn(item));
      const objectErc = normalizeKey(item.externalReferenceCode);

      return (
        objectName === normalizedName ||
        objectLabel === normalizedName ||
        objectErc === normalizedExportErc
      );
    });

    if (byName) {
      this.objectByExportErc.set(exportErc, byName);
      return {
        found: true,
        resolved: byName,
        resolvedErc: byName.externalReferenceCode,
        matchedBy: 'name',
      };
    }

    return { found: false, resolved: undefined, resolvedErc: exportErc, matchedBy: 'none' };
  }

  /** Map export ERC (from relationship JSON) to ERC that exists on this server. */
  async resolveObjectErc(exportErc: string, objectName?: string): Promise<string> {
    const name = objectName ?? exportErc;
    const result = await this.resolveObjectDefinition(exportErc, name);
    return result.resolvedErc;
  }

  registerCreatedObject(exportErc: string, created: ObjectDefinition): void {
    this.objectByExportErc.set(exportErc, created);
    this.objectDefinitionsCache = null;
  }

  registerCreatedListType(exportErc: string, created: ListTypeDefinition): void {
    this.listTypeByExportErc.set(exportErc, created);
    this.listTypesCache = null;
  }

  registerCreatedFolder(exportErc: string, created: ObjectFolder): void {
    this.folderByExportErc.set(exportErc, created);
    this.objectFoldersCache = null;
  }
}

let sharedResolver: ResourceResolver | null = null;

export function getResourceResolver(): ResourceResolver {
  if (!sharedResolver) {
    sharedResolver = new ResourceResolver();
  }
  return sharedResolver;
}

export function resetResourceResolver(): void {
  sharedResolver = new ResourceResolver();
}
