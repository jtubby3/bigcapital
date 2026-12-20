// The stored invoice total includes delivery. Only the review field excludes it.
// Keep tax and discount in the amount and use integer cents like reconciliation.
function cents(value: string) {
  const match = /^(\d{1,8})(?:\.(\d{1,2})0{0,6})?$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
}

export function adjustShipping(
  total: string,
  delivery: string,
  mode: 'include' | 'exclude',
): string | null {
  const shipping = cents(delivery.trim() || '0');
  if (shipping === null) return null;
  if (!total.trim()) return '';
  const amount = cents(total.trim());
  if (amount === null) return null;
  const result = amount + (mode === 'include' ? shipping : -shipping);
  if (result < 0 || result > 9999999999) return null;
  return (result / 100).toFixed(2);
}
