import { isEqual } from 'lodash';
import type { Review, ScanLine } from './useVendorInvoiceScans';

export function canRemember(line: ScanLine, vendor: Review['vendor_id']) {
  const cases = line.cases_per_unit.trim();
  return Boolean(
    vendor &&
      line.item_id &&
      line.confirmed &&
      !line.removed &&
      line.code.trim() &&
      line.billing_unit.trim() &&
      (!cases || (/^\d{1,8}(?:\.\d{1,8})?$/.test(cases) && Number(cases) > 0)),
  );
}

export function bulkMatches(
  review: Review,
  saved: Review,
  rememberedIndexes: number[] = [],
) {
  const products = review.lines.filter((line) => !line.removed && line.item_id);
  const confirmed = products.filter((line) => line.confirmed);
  // One vendor code can store only one product and case conversion.
  const mappings = new Map<string, string>();
  const conflicts = new Set<string>();
  for (const line of products) {
    const code = line.code.trim();
    if (!code) continue;
    const mapping = JSON.stringify([
      line.item_id,
      line.billing_unit.trim().toUpperCase(),
      line.pack.trim(),
      line.cases_per_unit.trim(),
    ]);
    if (mappings.has(code) && mappings.get(code) !== mapping)
      conflicts.add(code);
    mappings.set(code, mapping);
  }
  const eligible = new Set(
    confirmed.filter(
      (line) =>
        canRemember(line, review.vendor_id) && !conflicts.has(line.code.trim()),
    ),
  );
  const stored = new Set<ScanLine>();
  if (saved.vendor_id === review.vendor_id) {
    for (const index of rememberedIndexes) {
      const current = review.lines[index];
      const original = saved.lines[index];
      if (
        current &&
        original &&
        !current.removed &&
        current.item_id &&
        current.code === original.code &&
        current.item_id === original.item_id &&
        current.billing_unit === original.billing_unit &&
        current.pack === original.pack &&
        current.cases_per_unit === original.cases_per_unit
      ) {
        stored.add(current);
        eligible.delete(current);
      }
    }
  }
  const pending = confirmed.filter(
    (line) => eligible.has(line) && line.remember,
  ).length;
  const savedMatch = (line: ScanLine, index: number) => {
    const original = saved.lines[index];
    return (
      review.vendor_id === saved.vendor_id &&
      original?.confirmed &&
      original.item_id === line.item_id
    );
  };
  // The review recognizes untouched verified lines by their saved object identity.
  function restore(line: ScanLine, index: number) {
    const original = saved.lines[index];
    return original &&
      isEqual({ remember: false, ...line }, { remember: false, ...original })
      ? original
      : line;
  }
  return {
    products: products.length,
    confirmed: confirmed.length,
    canUndo: review.lines.some(
      (line, index) =>
        !line.removed &&
        line.item_id &&
        line.confirmed &&
        !savedMatch(line, index),
    ),
    stored,
    pending,
    eligible: eligible.size,
    remembered: stored.size + pending,
    codeCount: products.filter((line) => line.code.trim()).length,
    conflicts: conflicts.size,
    confirm(checked: boolean) {
      return review.lines.map((line, index) => {
        if (
          line.removed ||
          !line.item_id ||
          line.confirmed === checked ||
          (!checked && savedMatch(line, index))
        )
          return line;
        return restore({ ...line, confirmed: checked, remember: false }, index);
      });
    },
    remember(checked: boolean) {
      return review.lines.map((line, index) =>
        eligible.has(line) && !!line.remember !== checked
          ? restore({ ...line, remember: checked }, index)
          : line,
      );
    },
  };
}
