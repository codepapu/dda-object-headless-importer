import type {
  I18nMap,
  ListTypeDefinition,
  ListTypeEntry,
  ObjectAction,
  ObjectDefinition,
  ObjectField,
  ObjectRelationship,
  ObjectValidationRule,
} from '@/types/liferay';

const I18N_KEY_PATTERN = /-/g;

export function normalizeI18nKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeI18nKeys);
  }

  if (value && typeof value === 'object') {
    const input = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};

    for (const [key, nested] of Object.entries(input)) {
      const normalizedKey = key.includes('-') ? key.replace(I18N_KEY_PATTERN, '_') : key;
      output[normalizedKey] = normalizeI18nKeys(nested);
    }

    return output;
  }

  return value;
}

export function trimDescription(value: string, max = 75): string {
  if (value.length <= max) {
    return value;
  }
  return value.slice(0, max);
}

export function normalizeListTypeDefinition(
  definition: ListTypeDefinition
): ListTypeDefinition {
  const normalized = normalizeI18nKeys(definition) as ListTypeDefinition;

  normalized.listTypeEntries = (normalized.listTypeEntries ?? []).map((entry) =>
    normalizeListTypeEntry(entry)
  );

  return normalized;
}

export function normalizeListTypeEntry(entry: ListTypeEntry): ListTypeEntry {
  const normalized = normalizeI18nKeys(entry) as ListTypeEntry;

  if (normalized.key) {
    normalized.externalReferenceCode = normalized.key;
  }

  return normalized;
}

export function isRelationshipField(field: ObjectField): boolean {
  if (field.businessType === 'Relationship') {
    return true;
  }

  return Boolean(field.objectRelationshipExternalReferenceCode);
}

export function isRelationshipDependentAggregationField(field: ObjectField): boolean {
  if (field.businessType !== 'Aggregation') {
    return false;
  }

  const settings = field.objectFieldSettings ?? [];

  return settings.some(
    (setting) =>
      setting.name === 'objectRelationshipName' && Boolean(setting.value)
  );
}

export function filterGroovyObjectActions(
  actions: ObjectAction[] | undefined
): ObjectAction[] {
  return (actions ?? []).filter(
    (action) => action.objectActionExecutorKey !== 'groovy'
  );
}

export function sanitizeObjectAction(action: ObjectAction): ObjectAction {
  const copy = normalizeI18nKeys({ ...action }) as ObjectAction;

  if (copy.description && copy.description.length > 75) {
    copy.description = trimDescription(copy.description);
  }

  delete (copy as unknown as Record<string, unknown>).status;

  return copy;
}

export function sanitizeObjectActions(actions: ObjectAction[] | undefined): ObjectAction[] {
  return filterGroovyObjectActions(actions).map(sanitizeObjectAction);
}

export function sanitizeValidationRule(rule: ObjectValidationRule): ObjectValidationRule {
  const copy = normalizeI18nKeys({ ...rule }) as ObjectValidationRule;
  delete (copy as Record<string, unknown>).id;
  return copy;
}

export function sanitizeValidationRules(
  rules: ObjectValidationRule[] | undefined
): ObjectValidationRule[] {
  return (rules ?? [])
    .filter((rule) => rule.engine !== 'groovy')
    .map(sanitizeValidationRule);
}

export function stripRelationshipFields(fields: ObjectField[]): ObjectField[] {
  return fields.filter(
    (field) =>
      !isRelationshipField(field) && !isRelationshipDependentAggregationField(field)
  );
}

export function stripSystemFields(fields: ObjectField[]): ObjectField[] {
  return fields.filter((field) => !field.system);
}

export function sanitizeObjectField(field: ObjectField): ObjectField {
  const copy = normalizeI18nKeys({ ...field }) as ObjectField;
  const mutable = copy as Record<string, unknown>;

  delete mutable.id;
  delete mutable.state;
  delete mutable.status;

  if (typeof copy.readOnly === 'string') {
    copy.readOnly = copy.readOnly === 'true';
  }

  if (copy.objectFieldSettings) {
    copy.objectFieldSettings = copy.objectFieldSettings.map((setting) => ({
      name: setting.name,
      value:
        setting.value === null || setting.value === undefined
          ? ''
          : String(setting.value),
    }));
  }

  if (copy.readOnlyConditionExpression === '') {
    delete mutable.readOnlyConditionExpression;
  }

  if (copy.indexedLanguageId === '') {
    delete mutable.indexedLanguageId;
  }

  return copy;
}

export function buildObjectDefinitionCreatePayload(
  definition: ObjectDefinition,
  options: {
    includeRelationships?: boolean;
    includeLayouts?: boolean;
    includeViews?: boolean;
    includeValidationRules?: boolean;
    includeActions?: boolean;
    customFieldsOnly?: boolean;
  } = {}
): ObjectDefinition {
  const {
    includeRelationships = false,
    includeLayouts = false,
    includeViews = false,
    includeValidationRules = true,
    includeActions = true,
    customFieldsOnly = false,
  } = options;

  const payload = normalizeI18nKeys({
    ...definition,
    objectFields: definition.objectFields ?? [],
  }) as ObjectDefinition;

  delete payload.actions;
  delete payload.status;
  delete (payload as Record<string, unknown>).id;

  let fields = payload.objectFields ?? [];

  if (customFieldsOnly) {
    fields = stripSystemFields(fields);
  }

  fields = stripRelationshipFields(fields);
  payload.objectFields = fields.map(sanitizeObjectField);

  if (!includeRelationships) {
    delete payload.objectRelationships;
  } else if (payload.objectRelationships) {
    payload.objectRelationships = payload.objectRelationships.map(
      sanitizeRelationship
    );
  }

  if (!includeLayouts) {
    delete payload.objectLayouts;
  }

  if (!includeViews) {
    delete payload.objectViews;
  }

  if (!includeValidationRules) {
    delete payload.objectValidationRules;
  } else if (payload.objectValidationRules) {
    payload.objectValidationRules = sanitizeValidationRules(
      payload.objectValidationRules as ObjectValidationRule[]
    );
  }

  if (!includeActions) {
    delete payload.objectActions;
  } else {
    payload.objectActions = sanitizeObjectActions(payload.objectActions);
  }

  return payload;
}

export function sanitizeRelationship(
  relationship: ObjectRelationship
): ObjectRelationship {
  const copy = normalizeI18nKeys({ ...relationship }) as ObjectRelationship;

  const mutable = copy as unknown as Record<string, unknown>;
  delete mutable.objectField;
  delete mutable.objectDefinitionSystem2;
  delete mutable.objectDefinitionModifiable2;

  return copy;
}

export function mergeListTypeEntries(
  existing: ListTypeEntry[],
  desired: ListTypeEntry[]
): ListTypeEntry[] {
  const byKey = new Map<string, ListTypeEntry>();

  for (const entry of existing) {
    byKey.set(entry.key, entry);
  }

  for (const entry of desired) {
    byKey.set(entry.key, normalizeListTypeEntry(entry));
  }

  return Array.from(byKey.values());
}

export function toLabelMap(label: I18nMap | undefined, fallback: string): I18nMap {
  if (label && Object.keys(label).length > 0) {
    return label;
  }

  return { en_US: fallback };
}
