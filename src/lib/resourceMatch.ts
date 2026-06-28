export interface ErcNameItem {
  externalReferenceCode?: string;
  name?: string;
  label?: Record<string, string>;
}

export function normalizeMatchKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

export function getLocalizedName(
  value: string | Record<string, string> | undefined
): string {
  if (!value) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  return value.en_US ?? value['en-US'] ?? Object.values(value)[0] ?? '';
}

export function matchesErcOrName(
  item: ErcNameItem,
  erc?: string,
  name?: string
): boolean {
  if (erc && item.externalReferenceCode === erc) {
    return true;
  }

  if (!name) {
    return false;
  }

  const normalizedName = normalizeMatchKey(name);
  const itemName = normalizeMatchKey(item.name ?? '');
  const itemLabel = normalizeMatchKey(getLocalizedName(item.label));

  return itemName === normalizedName || itemLabel === normalizedName;
}
