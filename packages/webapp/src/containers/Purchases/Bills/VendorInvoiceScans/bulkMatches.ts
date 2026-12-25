import { isEqual } from 'lodash';
import type { Option, Review, Scan, ScanLine } from './useVendorInvoiceScans';

// Vendor links are shared across scans and may change without a draft version bump.
// Never apply indexes from a different version to an unsaved edit.
export function currentRememberedIndexes(scan: Scan, saved: Scan) {
  return (scan.version === saved.version ? scan : saved)
    .remembered_line_indexes;
}

// Only a user action can queue a vendor link. Opening an existing review
// or editing an amount must never turn old confirmations into new writes.
export function confirmProduct(line: ScanLine, confirmed: boolean) {
  return { ...line, confirmed, remember: confirmed && !line.one_time };
}

export function assignProduct(line: ScanLine, item: Option) {
  if (line.item_id === item.id) return line;
  return confirmProduct(
    {
      ...line,
      item_id: item.id,
      item_name: item.name,
      cases_per_unit: line.item_id ? '' : line.cases_per_unit,
    },
    true,
  );
}

export function rememberProduct(line: ScanLine, remember: boolean) {
  return { ...line, remember, one_time: !remember };
}

function canRemember(line: ScanLine, vendor: Review['vendor_id']) {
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
  const protectedCodes = new Set<string>();
  if (saved.vendor_id === review.vendor_id) {
    for (const index of rememberedIndexes) {
      const current = review.lines[index];
      const original = saved.lines[index];
      if (original?.cases_per_unit.trim())
        protectedCodes.add(original.code.trim());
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
  const missingFactor = (line: ScanLine) =>
    !line.cases_per_unit.trim() && protectedCodes.has(line.code.trim());
  for (const line of eligible) {
    if (missingFactor(line)) eligible.delete(line);
  }
  // A later edit may have invalidated a previously checked row.
  const linesForSave = review.lines.map((line) =>
    line.remember && !eligible.has(line)
      ? {
          ...line,
          remember: false,
          ...((conflicts.has(line.code.trim()) || missingFactor(line)) && {
            one_time: true,
          }),
        }
      : line,
  );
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
    canRemember: (line: ScanLine) => eligible.has(line),
    missingFactor,
    linesForSave,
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
        return restore(confirmProduct(line, checked), index);
      });
    },
    remember(checked: boolean) {
      return linesForSave.map((line, index) =>
        eligible.has(line) && !!line.remember !== checked
          ? restore(rememberProduct(line, checked), index)
          : line,
      );
    },
  };
}
