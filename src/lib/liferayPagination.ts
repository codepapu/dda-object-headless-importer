import { API, liferayGet } from '@/lib/liferayApi';
import type { ObjectDefinition, ObjectFolder } from '@/types/liferay';

interface PageResult<T> {
  items?: T[];
  lastPage?: number;
  page?: number;
}

export async function fetchAllPages<T>(listPath: string): Promise<T[]> {
  const collected: T[] = [];
  let page = 1;
  let lastPage = 1;

  while (page <= lastPage) {
    const response = await liferayGet<PageResult<T>>(
      `${listPath}?page=${page}&pageSize=100`
    );

    if (!response) {
      break;
    }

    collected.push(...(response.items ?? []));
    lastPage = response.lastPage ?? page;
    page += 1;
  }

  return collected;
}

export async function fetchAllObjectDefinitions(): Promise<ObjectDefinition[]> {
  return fetchAllPages<ObjectDefinition>(API.objectDefinitions());
}

export async function fetchAllObjectFolders(): Promise<ObjectFolder[]> {
  return fetchAllPages<ObjectFolder>(API.objectFolders());
}
