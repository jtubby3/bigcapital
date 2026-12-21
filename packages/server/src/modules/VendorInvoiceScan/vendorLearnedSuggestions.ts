export interface Example {
  vendorId: number;
  code: string;
  itemId: number;
  description: string;
  pack: string;
  billingUnit: string;
  previousCode?: string | null;
  previousItemId?: number | null;
}

export interface LineContext {
  vendorId?: number | null;
  pack?: string;
  billingUnit?: string;
}

const aliases: Record<string, string> = {
  wht: 'white',
  blk: 'black',
  clr: 'clear',
  transparent: 'clear',
  hvy: 'heavy',
  mw: 'medium',
  med: 'medium',
  trans: 'translucent',
  comp: 'compartment',
  gal: 'gallon',
  unlam: 'unlaminated',
  cont: 'container',
  ozs: 'oz',
  tsp: 'teaspoon',
  brn: 'brown',
  polypro: 'pp',
};
const generic = new Set([
  'with',
  'and',
  'per',
  'pack',
  'each',
  'case',
  'the',
  'for',
  'cs',
  'weight',
  'plastic',
]);

function normalize(text: string) {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/(\d)\s*["”]?\s*[x×]\s*(?=\d)/g, '$1x')
    .replace(/(\d)\s*(?:fl\s*)?(?:ounces?|oz)\b/g, '$1oz')
    .replace(/(\d)\s*(?:"|”|inches\b|inch\b)/g, '$1in ')
    .replace(/(\d)\s*(?:'|′|feet\b|foot\b)/g, '$1ft ')
    .replace(/\b(tea|soup)\s+spoons?\b/g, '$1spoon')
    .replace(/\blow[\s-]*fold\b/g, 'lowfold')
    .replace(/\bcut[ -]*ter[ -]*box\b/g, 'cutterbox')
    .replace(/\b(\d+)[ -]*(?:compartments?|comp)\b/g, '$1compartment');
}

function profile(text: string) {
  const raw = normalize(text);
  const words = new Set<string>();
  for (const word of raw.match(/[a-z0-9]+(?:\.[0-9]+)*/g) || []) {
    const singular =
      !Object.prototype.hasOwnProperty.call(aliases, word) &&
      word.length > 3 &&
      /[^s]s$/.test(word)
        ? word.slice(0, -1)
        : word;
    const token = Object.prototype.hasOwnProperty.call(aliases, singular)
      ? aliases[singular]
      : singular;
    if (token.length > 1 && !generic.has(token)) words.add(token);
  }
  const features = new Map<string, number>();
  for (const token of words) {
    features.set(token, 1);
    // Small character features give partial credit to abbreviations and OCR errors.
    if (/^[a-z]{5,}$/.test(token)) {
      for (let i = 0; i <= token.length - 3; i++)
        features.set('#' + token.slice(i, i + 3), 0.25);
    }
  }
  const specs = new Map<string, Set<string>>();
  function add(key: string, value: string) {
    if (!specs.has(key)) specs.set(key, new Set());
    specs.get(key)!.add(value);
  }
  for (const m of raw.matchAll(
    /(\d+(?:\.\d+)?)\s*(oz|ml|in|ft|compartment|mil|gauge)\b/g,
  ))
    add(m[2], String(Number(m[1])));
  for (const m of raw.matchAll(
    /\b\d+(?:\.\d+)?(?:x\d+(?:\.\d+)?){1,2}(?=in\b|\b)/g,
  ))
    add('dimensions', m[0]);
  for (const m of raw.matchAll(
    /\b(\d+(?:\.\d+)?)\s*(gal(?:lon)?s?|ml|liters?)\b/g,
  )) {
    const factor = m[2].startsWith('gal') ? 3785.41 : m[2] === 'ml' ? 1 : 1000;
    add('volume', String(Math.round(Number(m[1]) * factor)));
  }
  for (const group of [
    'white black brown red clear translucent gold pink blue green yellow',
    'pet pp ps foam paper',
    'heavy medium light',
    'teaspoon soupspoon',
    'straw stirrer',
  ]) {
    for (const token of group.split(' '))
      if (words.has(token)) add(group, token);
  }
  if (words.has('lid')) add('shape', 'lid');
  else if (words.has('cup')) add('shape', 'cup');
  else if (words.has('container')) add('shape', 'container');
  else if (words.has('plate')) add('shape', 'plate');
  if (words.has('kit')) add('format', 'kit');
  else if (words.has('teaspoon') || words.has('soupspoon'))
    add('format', 'single');
  return { features, specs };
}

type Profile = ReturnType<typeof profile>;
function inconsistent(a: Profile, b: Profile) {
  for (const [key, values] of a.specs) {
    const other = b.specs.get(key);
    if (other && ![...values].some((value) => other.has(value))) return true;
  }
  return false;
}

function packKey(value: string) {
  const pack = value.toUpperCase().replace(/[,\s]/g, '');
  const counts = pack.match(/^(\d+)[X/×](\d+)$/);
  return counts ? String(Number(counts[1]) * Number(counts[2])) : pack;
}

// The database supplies events newest first. A correction also retires
// the old code, but never another vendor's use of that code.
export function latestExamples(history: Example[]) {
  const seen = new Set<string>();
  return history.filter((e) => {
    const key = e.vendorId + ':' + e.code;
    const superseded = !!e.code && seen.has(key);
    if (e.code) seen.add(key);
    if (e.previousCode) seen.add(e.vendorId + ':' + e.previousCode);
    return !superseded;
  });
}

// Local nearest-neighbor classifier. Fit binary TF-IDF on this tenant's
// confirmed descriptions only. No mutable cross-request or cross-tenant model.
export function learnedRanker(
  history: Example[],
  code: string,
  text: string,
  context: LineContext,
) {
  const input = profile(text);
  const frequency = new Map<string, number>();
  const examples = latestExamples(history).map((e) => {
    const doc = profile(e.description);
    for (const term of doc.features.keys())
      frequency.set(term, (frequency.get(term) || 0) + 1);
    return { e, doc };
  });
  function similarity(doc: Profile) {
    let dot = 0,
      left = 0,
      right = 0,
      overlap = 0;
    for (const term of new Set([
      ...input.features.keys(),
      ...doc.features.keys(),
    ])) {
      const weight =
        1 + Math.log((examples.length + 1) / (1 + (frequency.get(term) || 0)));
      const x = (input.features.get(term) || 0) * weight,
        y = (doc.features.get(term) || 0) * weight;
      dot += x * y;
      left += x * x;
      right += y * y;
      if (x && y && !term.startsWith('#')) overlap++;
    }
    return overlap >= 2 ? dot / Math.sqrt(left * right) : 0;
  }
  const nearest = new Map<
    number,
    { score: number; reason: string; exception: boolean }
  >();
  const rejected = new Set<number>();
  for (const { e, doc } of examples) {
    const vendor = !!context.vendorId && e.vendorId === context.vendorId;
    const sameCode = vendor && !!code && e.code === code;
    const sim = similarity(doc);
    if (inconsistent(input, doc) || (!sameCode && sim < 0.48)) continue;
    const comparePack = !!(context.pack && e.pack);
    const samePack = comparePack && packKey(context.pack!) === packKey(e.pack);
    const mismatch =
      (comparePack && !samePack) ||
      (context.billingUnit &&
        e.billingUnit &&
        context.billingUnit !== e.billingUnit);
    const substitute = /\b(?:sub for|substitut\w*|replacement for)\b/i.test(
      text + ' ' + e.description,
    );
    const score =
      (sameCode ? 14 : 2) +
      sim * 6 +
      (vendor ? 0.4 : 0) +
      (mismatch ? -1 : samePack ? 0.3 : 0);
    if (
      vendor &&
      e.previousItemId &&
      e.previousItemId !== e.itemId &&
      (sameCode || sim > 0.9)
    )
      rejected.add(e.previousItemId);
    const reason = sameCode
      ? 'Previously confirmed vendor code'
      : vendor
        ? 'Similar to a confirmed line from this vendor'
        : 'Similar to a confirmed invoice description';
    const warning = substitute
      ? '. Check substitution'
      : mismatch
        ? '. Check pack or billing unit'
        : samePack
          ? ' · matching pack count'
          : '';
    if ((nearest.get(e.itemId)?.score ?? 0) < score) {
      nearest.set(e.itemId, {
        score,
        reason: reason + warning,
        exception: vendor && (sameCode || sim > 0.96),
      });
    }
  }
  return (item: { id: number; name: string; description?: string | null }) => {
    const learned = nearest.get(item.id);
    if (rejected.has(item.id) && !learned) return null;
    const catalog = profile(item.name + ' ' + (item.description || ''));
    const conflict = inconsistent(input, catalog);
    if (conflict && !learned?.exception) return null;
    if (learned)
      return {
        score: learned.score,
        reason:
          learned.reason +
          (conflict ? '. Verify different product specifications' : ''),
      };
    // A generic description is insufficient evidence for a dimensioned item.
    if (input.specs.has('dimensions') && !catalog.specs.has('dimensions'))
      return null;
    const score = similarity(catalog);
    const variant = ['dimensions', 'compartment'].some(
      (key) => input.specs.has(key) && catalog.specs.has(key),
    );
    return score >= 0.43
      ? {
          score: Math.min(2, score * 2 + (variant ? 0.5 : 0)),
          reason: 'Similar product specifications',
        }
      : undefined;
  };
}
