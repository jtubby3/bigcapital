import type { Review, ReviewLine } from './vendorScanTypes';

// Use the server's previous review, never a client-supplied "old" product.
// A removed/shifted row must not turn the next row into a correction.
function previousLine(
  lines: ReviewLine[],
  line: ReviewLine,
  index: number,
  sameLength: boolean,
) {
  const samePage = (old: ReviewLine) =>
    old.fileId === line.fileId && old.page === line.page;
  const candidates = lines.filter(
    (old) => samePage(old) && old.code === line.code,
  );
  if (candidates.length === 1) return candidates[0];
  const atIndex = lines[index];
  if (
    sameLength &&
    atIndex &&
    samePage(atIndex) &&
    (atIndex.code === line.code ||
      (!candidates.length && atIndex.description === line.description))
  ) {
    return atIndex;
  }
}

export function learningEvents(
  scanId: number,
  scanVersion: number,
  userId: number,
  original: Review,
  review: Review,
) {
  if (
    !review.vendorId ||
    (original.vendorId && original.vendorId !== review.vendorId)
  )
    return [];
  return review.lines.flatMap((line, lineIndex) => {
    if (line.oneTime || line.removed || !line.confirmed || !line.itemId)
      return [];
    const old = previousLine(
      original.lines,
      line,
      lineIndex,
      original.lines.length === review.lines.length,
    );
    const changed =
      old &&
      (old.itemId !== line.itemId ||
        old.code !== line.code ||
        old.description !== line.description ||
        old.billingUnit !== line.billingUnit ||
        old.pack !== line.pack ||
        old.casesPerUnit !== line.casesPerUnit);
    if (old?.confirmed && !old.oneTime && !changed && original.vendorId)
      return [];
    return [
      {
        scanId,
        scanVersion,
        lineIndex,
        userId,
        vendorId: review.vendorId,
        eventType: old?.itemId && changed ? 'corrected' : 'confirmed',
        itemId: line.itemId,
        code: line.code,
        description: line.description,
        billingUnit: line.billingUnit,
        pack: line.pack,
        casesPerUnit: line.casesPerUnit || null,
        previousItemId: old?.itemId ?? null,
        previousCode: old?.code ?? null,
        previousDescription: old?.description ?? null,
        previousPack: old?.pack ?? null,
        previousBillingUnit: old?.billingUnit ?? null,
        previousCasesPerUnit: old?.casesPerUnit || null,
      },
    ];
  });
}
