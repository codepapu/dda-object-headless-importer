export type I18nMap = Record<string, string>;

export type ImportStatus = 'pending' | 'running' | 'success' | 'skipped' | 'error';

export interface ImportLogEntry {
  phase: string;
  resource: string;
  status: ImportStatus;
  message: string;
  timestamp: number;
}

export interface ListTypeEntry {
  externalReferenceCode?: string;
  key: string;
  name: string;
  name_i18n?: I18nMap;
  type?: string;
}

export interface ListTypeDefinition {
  externalReferenceCode: string;
  name: string;
  name_i18n?: I18nMap;
  system?: boolean;
  listTypeEntries?: ListTypeEntry[];
}

export interface ObjectField {
  id?: number;
  name: string;
  externalReferenceCode?: string;
  system?: boolean;
  businessType?: string;
  type?: string;
  label?: I18nMap;
  objectRelationshipExternalReferenceCode?: string;
  objectFieldSettings?: Array<{ name: string; value: string }>;
  listTypeDefinitionExternalReferenceCode?: string;
  [key: string]: unknown;
}

export interface ObjectRelationship {
  id?: number;
  name: string;
  externalReferenceCode: string;
  type: string;
  label?: I18nMap;
  deletionType?: string;
  reverse?: boolean;
  objectDefinitionExternalReferenceCode1: string;
  objectDefinitionExternalReferenceCode2: string;
  objectDefinitionName2?: string;
  parameterObjectFieldName?: string;
  objectField?: ObjectField;
}

export interface ObjectAction {
  name: string;
  externalReferenceCode?: string;
  objectActionExecutorKey?: string;
  objectActionTriggerKey?: string;
  active?: boolean;
  description?: string;
  label?: I18nMap;
  parameters?: Record<string, unknown>;
  conditionExpression?: string;
  errorMessage?: I18nMap;
  status?: { label?: string; code?: number };
}

export interface ObjectValidationRule {
  externalReferenceCode?: string;
  name?: I18nMap | string;
  engine?: string;
  engineLabel?: string;
  active?: boolean;
  script?: string;
  outputType?: string;
  errorLabel?: I18nMap;
  objectDefinitionExternalReferenceCode?: string;
  objectValidationRuleSettings?: Array<{ name: string; value: string }>;
  system?: boolean;
}

export interface ObjectDefinition {
  id?: number;
  externalReferenceCode: string;
  name: string;
  label?: I18nMap;
  pluralLabel?: I18nMap;
  objectFolderExternalReferenceCode?: string;
  system?: boolean;
  modifiable?: boolean;
  active?: boolean;
  enableLocalization?: boolean;
  enableCategorization?: boolean;
  enableComments?: boolean;
  enableIndexSearch?: boolean;
  enableObjectEntryHistory?: boolean;
  enableObjectEntryDraft?: boolean;
  accountEntryRestricted?: boolean;
  accountEntryRestrictedObjectFieldName?: string;
  defaultLanguageId?: string;
  panelCategoryKey?: string;
  portlet?: boolean;
  scope?: string;
  titleObjectFieldName?: string;
  parameterRequired?: boolean;
  objectFields?: ObjectField[];
  objectRelationships?: ObjectRelationship[];
  objectActions?: ObjectAction[];
  objectValidationRules?: ObjectValidationRule[];
  objectLayouts?: Record<string, unknown>[];
  objectViews?: Record<string, unknown>[];
  status?: { code?: number; label?: string };
  actions?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ObjectFolder {
  id?: number;
  externalReferenceCode: string;
  name: string;
  label?: I18nMap;
}

export interface ImportPhase {
  id: string;
  label: string;
  description: string;
}

export interface ImportProgress {
  phaseId: string;
  current: number;
  total: number;
  label: string;
}

declare global {
  interface Window {
    Liferay?: {
      ThemeDisplay: {
        getPortalURL: () => string;
        getUserId: () => string;
      };
      authToken: string;
      Util?: {
        fetch: (url: string, init?: RequestInit) => Promise<Response>;
      };
    };
  }
}

export {};
