import {
  API,
  isAlreadyExistsError,
  isRecoverableImportError,
  liferayGet,
  liferayPost,
} from '@/lib/liferayApi';
import { getErrorMessage } from '@/lib/errorClassification';
import { getLocalizedName, matchesErcOrName } from '@/lib/resourceMatch';
import { runSafely } from '@/lib/safeImport';
import { sanitizeValidationRule } from '@/lib/payloadSanitizer';
import { getResourceResolver } from '@/services/resourceResolver';
import type { ImportLogEntry, ObjectDefinition, ObjectValidationRule } from '@/types/liferay';

type LogFn = (entry: Omit<ImportLogEntry, 'timestamp'>) => void;

interface ValidationRulePage {
  items?: ObjectValidationRule[];
}

function getRuleName(rule: ObjectValidationRule): string {
  return getLocalizedName(rule.name as string | Record<string, string> | undefined) || rule.externalReferenceCode || 'rule';
}

async function listValidationRules(resolvedObjectErc: string): Promise<ObjectValidationRule[]> {
  const page = await liferayGet<ValidationRulePage>(
    API.objectValidationRules(resolvedObjectErc)
  );
  return page?.items ?? [];
}

async function validationRuleExists(
  resolvedObjectErc: string,
  rule: ObjectValidationRule,
  existingItems?: ObjectValidationRule[]
): Promise<boolean> {
  if (rule.externalReferenceCode) {
    const byErc = await liferayGet<ObjectValidationRule>(
      API.objectValidationRuleByErc(resolvedObjectErc, rule.externalReferenceCode)
    );
    if (byErc) {
      return true;
    }
  }

  const ruleName = getRuleName(rule);
  const items = existingItems ?? (await listValidationRules(resolvedObjectErc));

  return items.some((item) =>
    matchesErcOrName(
      { externalReferenceCode: item.externalReferenceCode, name: getRuleName(item) },
      rule.externalReferenceCode,
      ruleName
    )
  );
}

async function importValidationRulesForDefinition(
  definition: ObjectDefinition,
  log: LogFn
): Promise<void> {
  const exportErc = definition.externalReferenceCode;
  const rules = definition.objectValidationRules ?? [];

  if (rules.length === 0) {
    return;
  }

  const resolver = getResourceResolver();
  const lookup = await resolver.resolveObjectDefinition(exportErc, definition.name);

  if (!lookup.found || !lookup.resolved) {
    log({
      phase: 'validation-rules',
      resource: exportErc,
      status: 'skipped',
      message: `Object "${definition.name}" not found — cannot sync validation rules.`,
    });
    return;
  }

  const resolvedErc = lookup.resolvedErc;
  const existingRules = await listValidationRules(resolvedErc);

  for (const rule of rules) {
    if (rule.engine === 'groovy') {
      log({
        phase: 'validation-rules',
        resource: `${exportErc}.${getRuleName(rule)}`,
        status: 'skipped',
        message: `Groovy validation "${getRuleName(rule)}" skipped.`,
      });
      continue;
    }

    const ruleName = getRuleName(rule);
    const resource = `${exportErc}.${ruleName}`;

    if (await validationRuleExists(resolvedErc, rule, existingRules)) {
      log({
        phase: 'validation-rules',
        resource,
        status: 'skipped',
        message: `Validation rule "${ruleName}" already exists.`,
      });
      continue;
    }

    const payload = sanitizeValidationRule({
      ...rule,
      objectDefinitionExternalReferenceCode: resolvedErc,
    });

    try {
      await liferayPost(API.objectValidationRules(resolvedErc), payload);
      existingRules.push(rule);
      log({
        phase: 'validation-rules',
        resource,
        status: 'success',
        message: `Created validation rule "${ruleName}".`,
      });
    } catch (error) {
      if (isAlreadyExistsError(error) || isRecoverableImportError(error)) {
        log({
          phase: 'validation-rules',
          resource,
          status: 'skipped',
          message: `Validation rule "${ruleName}" skipped: ${getErrorMessage(error)}`,
        });
        continue;
      }
      throw error;
    }
  }
}

export async function importValidationRules(
  definitions: ObjectDefinition[],
  log: LogFn,
  onItemProgress?: (current: number, total: number, label: string) => void
): Promise<{ errors: number }> {
  let errors = 0;

  for (let index = 0; index < definitions.length; index += 1) {
    const definition = definitions[index];
    onItemProgress?.(index + 1, definitions.length, definition.name);

    const result = await runSafely(
      'validation-rules',
      definition.externalReferenceCode,
      log,
      () => importValidationRulesForDefinition(definition, log)
    );
    if (!result.ok && !result.skipped) {
      errors += 1;
    }
  }

  return { errors };
}

export function countValidationRules(definitions: ObjectDefinition[]): number {
  return definitions.reduce(
    (total, definition) => total + (definition.objectValidationRules?.length ?? 0),
    0
  );
}
