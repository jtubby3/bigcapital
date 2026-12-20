import {
  Example,
  learnedRanker,
  LineContext,
} from './vendorLearnedSuggestions';

interface CatalogItem {
  id: number;
  name: string;
  code?: string | null;
  description?: string | null;
}

const ignoredWords = new Set([
  'and',
  'case',
  'each',
  'for',
  'from',
  'pack',
  'per',
  'the',
  'with',
]);

export function descriptionWords(text: string) {
  const words =
    text
      .normalize('NFKD')
      .toLowerCase()
      .replace(/\p{M}/gu, '')
      .match(/\p{L}{3,}/gu) || [];
  return [
    ...new Set(
      words
        .map((word) =>
          word.length > 3 && /[^s]s$/.test(word) ? word.slice(0, -1) : word,
        )
        .filter((word) => !ignoredWords.has(word)),
    ),
  ];
}

const units = {
  '"': 'in',
  '”': 'in',
  in: 'in',
  inch: 'in',
  inches: 'in',
  "'": 'ft',
  '′': 'ft',
  ft: 'ft',
  foot: 'ft',
  feet: 'ft',
  oz: 'oz',
  ounce: 'oz',
  ounces: 'oz',
  ml: 'ml',
};

function sizes(text: string) {
  const found = new Map<string, Set<number>>();
  const dimensions =
    /(\d+(?:\.\d+)?)\s*(?:fl\s*)?(inch(?:es)?\b|in\b|foot\b|feet\b|ft\b|ounces?\b|oz\b|ml\b|["”'′])/gi;
  for (const match of text.matchAll(dimensions)) {
    const unit = units[match[2].toLowerCase()];
    const values = found.get(unit) ?? new Set<number>();
    values.add(Number(match[1]));
    found.set(unit, values);
  }
  return found;
}

export function rankItemSuggestions(
  items: CatalogItem[],
  code: string,
  description: string,
  history: Example[] = [],
  context: LineContext = {},
) {
  const rank = history.length
    ? learnedRanker(history, code, description, context)
    : undefined;
  const invoiceWords = new Set(descriptionWords(description));
  const invoiceSizes = sizes(description);
  const candidates = items.flatMap((item) => {
    const learned = rank?.(item);
    if (learned === null) return [];
    // Exact vendor history outranks an internal SKU. Other confirmed text
    // evidence ranks above fuzzy codes and catalog-only matches (at most 2).
    if (learned && learned.score > 10) return [{ item, ...learned }];
    if (code && item.code?.trim().toLowerCase() === code.toLowerCase()) {
      return [
        {
          item,
          score: 10,
          reason:
            learned && learned.score > 2
              ? learned.reason
              : 'Matching inventory code',
        },
      ];
    }

    if (learned && learned.score > 2) return [{ item, ...learned }];
    if (
      code &&
      /[0o]/i.test(code) &&
      item.code?.trim().toUpperCase().replace(/O/g, '0') ===
        code.toUpperCase().replace(/O/g, '0')
    ) {
      return [
        {
          item,
          score: 5,
          reason: 'Possible O/0 code reading. Verify against the invoice.',
        },
      ];
    }

    // A size mismatch in the same unit is poor evidence for a new link.
    for (const [unit, itemSizes] of sizes(
      `${item.name} ${item.description ?? ''}`,
    )) {
      const expected = invoiceSizes.get(unit);
      if (expected && [...itemSizes].every((value) => !expected.has(value)))
        return [];
    }
    const score = Math.max(
      ...[item.name, item.description ?? ''].map((text) => {
        const words = descriptionWords(text);
        const shared = words.filter((word) => invoiceWords.has(word)).length;
        if (
          shared < 2 ||
          shared / Math.min(invoiceWords.size, words.length) < 2 / 3
        )
          return 0;
        return shared / words.length + shared / invoiceWords.size;
      }),
    );
    if (learned && learned.score > score) return [{ item, ...learned }];
    return score ? [{ item, score, reason: 'Similar item description' }] : [];
  });
  return candidates
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.item.name.localeCompare(b.item.name) ||
        a.item.id - b.item.id,
    )
    .slice(0, 3)
    .map(({ item, reason }) => ({ ...item, reason }));
}
