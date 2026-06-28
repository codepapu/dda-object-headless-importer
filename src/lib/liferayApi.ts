import {
  getErrorMessage,
  isAlreadyExistsError,
  isNotFoundError,
  isRecoverableImportError,
} from '@/lib/errorClassification';

export class LiferayApiError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, body: string, message?: string) {
    super(message ?? `HTTP ${status}: ${body}`);
    this.status = status;
    this.body = body;
    this.name = 'LiferayApiError';
  }
}

export function getPortalUrl(): string {
  if (typeof window !== 'undefined' && window.Liferay?.ThemeDisplay) {
    return window.Liferay.ThemeDisplay.getPortalURL();
  }
  return '';
}

export function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };

  if (typeof window !== 'undefined' && window.Liferay?.authToken) {
    headers['X-CSRF-Token'] = window.Liferay.authToken;
  }

  return headers;
}

export {
  getErrorMessage,
  isAlreadyExistsError,
  isNotFoundError,
  isRecoverableImportError,
};

const REQUEST_TIMEOUT_MS = 120_000;

async function liferayFetch(path: string, init: RequestInit): Promise<Response> {
  const url = `${getPortalUrl()}${path}`;
  const fetchFn = window.Liferay?.Util?.fetch ?? fetch;
  const timeoutController = new AbortController();
  const timeoutId = window.setTimeout(() => timeoutController.abort(), REQUEST_TIMEOUT_MS);

  const signals = [timeoutController.signal];
  if (init.signal) {
    signals.push(init.signal);
  }

  const signal =
    typeof AbortSignal !== 'undefined' && 'any' in AbortSignal
      ? AbortSignal.any(signals)
      : timeoutController.signal;

  try {
    return await fetchFn(url, {
      ...init,
      credentials: 'include',
      signal,
    });
  } finally {
    window.clearTimeout(timeoutId);
  }
}

async function parseResponse<T>(response: Response): Promise<T | undefined> {
  const text = await response.text();

  if (!response.ok) {
    throw new LiferayApiError(response.status, text);
  }

  if (!text) {
    return undefined;
  }

  return JSON.parse(text) as T;
}

export async function liferayGet<T>(path: string): Promise<T | undefined> {
  const response = await liferayFetch(path, {
    method: 'GET',
    headers: getAuthHeaders(),
  });

  if (response.status === 404) {
    return undefined;
  }

  return parseResponse<T>(response);
}

export async function liferayPost<T>(
  path: string,
  body: unknown
): Promise<T | undefined> {
  const response = await liferayFetch(path, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(body),
  });

  return parseResponse<T>(response);
}

export async function liferayPut<T>(
  path: string,
  body: unknown
): Promise<T | undefined> {
  const response = await liferayFetch(path, {
    method: 'PUT',
    headers: getAuthHeaders(),
    body: JSON.stringify(body),
  });

  return parseResponse<T>(response);
}

export async function liferayPatch<T>(
  path: string,
  body: unknown
): Promise<T | undefined> {
  const response = await liferayFetch(path, {
    method: 'PATCH',
    headers: getAuthHeaders(),
    body: JSON.stringify(body),
  });

  return parseResponse<T>(response);
}

export async function liferayDelete(path: string): Promise<void> {
  const response = await liferayFetch(path, {
    method: 'DELETE',
    headers: getAuthHeaders(),
  });

  if (response.status === 404) {
    return;
  }

  if (!response.ok) {
    const text = await response.text();
    throw new LiferayApiError(response.status, text);
  }
}

export const API = {
  listTypeByErc: (erc: string) =>
    `/o/headless-admin-list-type/v1.0/list-type-definitions/by-external-reference-code/${encodeURIComponent(erc)}`,
  listTypes: () => `/o/headless-admin-list-type/v1.0/list-type-definitions`,
  objectFolderByErc: (erc: string) =>
    `/o/object-admin/v1.0/object-folders/by-external-reference-code/${encodeURIComponent(erc)}`,
  objectFolders: () => `/o/object-admin/v1.0/object-folders`,
  objectFolderById: (id: number | string) => `/o/object-admin/v1.0/object-folders/${id}`,
  objectFolderPutByErc: (erc: string) =>
    `/o/object-admin/v1.0/object-folders/by-external-reference-code/${encodeURIComponent(erc)}`,
  objectDefinitionByErc: (erc: string) =>
    `/o/object-admin/v1.0/object-definitions/by-external-reference-code/${encodeURIComponent(erc)}`,
  objectDefinitions: () => `/o/object-admin/v1.0/object-definitions`,
  objectDefinitionById: (id: number | string) =>
    `/o/object-admin/v1.0/object-definitions/${id}`,
  publishObject: (erc: string) =>
    `/o/object-admin/v1.0/object-definitions/by-external-reference-code/${encodeURIComponent(erc)}/publish`,
  publishObjectById: (id: number | string) =>
    `/o/object-admin/v1.0/object-definitions/${id}/publish`,
  objectRelationships: (erc: string) =>
    `/o/object-admin/v1.0/object-definitions/by-external-reference-code/${encodeURIComponent(erc)}/object-relationships`,
  objectRelationshipByErc: (objectErc: string, relationshipErc: string) =>
    `/o/object-admin/v1.0/object-definitions/by-external-reference-code/${encodeURIComponent(objectErc)}/object-relationships/by-external-reference-code/${encodeURIComponent(relationshipErc)}`,
  objectFields: (erc: string) =>
    `/o/object-admin/v1.0/object-definitions/by-external-reference-code/${encodeURIComponent(erc)}/object-fields`,
  objectFieldByErc: (objectErc: string, fieldErc: string) =>
    `/o/object-admin/v1.0/object-definitions/by-external-reference-code/${encodeURIComponent(objectErc)}/object-fields/by-external-reference-code/${encodeURIComponent(fieldErc)}`,
  objectLayouts: (erc: string) =>
    `/o/object-admin/v1.0/object-definitions/by-external-reference-code/${encodeURIComponent(erc)}/object-layouts`,
  objectViews: (erc: string) =>
    `/o/object-admin/v1.0/object-definitions/by-external-reference-code/${encodeURIComponent(erc)}/object-views`,
  objectLayoutByErc: (objectErc: string, layoutErc: string) =>
    `/o/object-admin/v1.0/object-definitions/by-external-reference-code/${encodeURIComponent(objectErc)}/object-layouts/by-external-reference-code/${encodeURIComponent(layoutErc)}`,
  objectViewByErc: (objectErc: string, viewErc: string) =>
    `/o/object-admin/v1.0/object-definitions/by-external-reference-code/${encodeURIComponent(objectErc)}/object-views/by-external-reference-code/${encodeURIComponent(viewErc)}`,
  objectActions: (erc: string) =>
    `/o/object-admin/v1.0/object-definitions/by-external-reference-code/${encodeURIComponent(erc)}/object-actions`,
  objectActionByErc: (objectErc: string, actionErc: string) =>
    `/o/object-admin/v1.0/object-definitions/by-external-reference-code/${encodeURIComponent(objectErc)}/object-actions/by-external-reference-code/${encodeURIComponent(actionErc)}`,
  objectValidationRules: (erc: string) =>
    `/o/object-admin/v1.0/object-definitions/by-external-reference-code/${encodeURIComponent(erc)}/object-validation-rules`,
  objectValidationRuleByErc: (objectErc: string, ruleErc: string) =>
    `/o/object-admin/v1.0/object-definitions/by-external-reference-code/${encodeURIComponent(objectErc)}/object-validation-rules/by-external-reference-code/${encodeURIComponent(ruleErc)}`,
} as const;
