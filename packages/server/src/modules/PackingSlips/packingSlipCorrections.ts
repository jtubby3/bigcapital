import { InvoiceCandidate } from './packingSlip.types';

export interface PackingSlipCorrection {
  id: number;
  kind: 'customer' | 'address';
  observed: string;
  corrected: string;
  customerId: number;
  customerName: string;
  shippingAddress: string;
  sourceSlipId: number;
}
export interface CorrectionContext {
  memories: PackingSlipCorrection[];
  knownCustomerNames: string[];
}
export interface CorrectionOption {
  key: string;
  kind: PackingSlipCorrection['kind'];
  observed: string;
  corrected: string;
}
export const correctionWords = (value: string) =>
  (value || '')
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const abbreviations: Record<string, string> = {
  ROAD: 'RD',
  STREET: 'ST',
  AVENUE: 'AVE',
  BOULEVARD: 'BLVD',
  DRIVE: 'DR',
  LANE: 'LN',
  COURT: 'CT',
  HIGHWAY: 'HWY',
  PARKWAY: 'PKWY',
  TERRACE: 'TER',
  PLACE: 'PL',
  CIRCLE: 'CIR',
  SUITE: 'STE',
  APARTMENT: 'APT',
  FLOOR: 'FL',
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
};
export function equivalentAddressWording(a: string, b: string): boolean {
  const key = (s: string) =>
    correctionWords(s)
      .replace(/\bUNITED STATES(?: OF AMERICA)?\b|\bUS\b/g, 'USA')
      .split(' ')
      .map((word) => abbreviations[word] || word)
      .join(' ');
  const digits = (s: string) => s.match(/\d+/g)?.join('|') || '';
  return !!digits(a) && digits(a) === digits(b) && key(a) === key(b);
}
export const correctionOptionKey = (kind: string, observed: string) =>
  `${kind}:${correctionWords(observed)}`;

export function correctionOptions(
  readings: { customers: string[]; addresses: string[] },
  invoice: InvoiceCandidate,
  knownCustomerNames: string[],
): CorrectionOption[] {
  const known = new Set(knownCustomerNames.map(correctionWords));
  const options: CorrectionOption[] = [];
  for (const kind of ['customer', 'address'] as const) {
    const corrected =
      kind === 'customer' ? invoice.customerName : invoice.shippingAddress;
    for (const observed of readings[
      kind === 'customer' ? 'customers' : 'addresses'
    ]) {
      if (
        !observed ||
        observed.length > 1000 ||
        !corrected ||
        correctionWords(observed) === correctionWords(corrected)
      )
        continue;
      if (
        kind === 'customer' &&
        (known.has(correctionWords(observed)) || !/[\p{L}]{3}/u.test(observed))
      )
        continue;
      if (kind === 'address' && !equivalentAddressWording(observed, corrected))
        continue;
      const option = {
        key: correctionOptionKey(kind, observed),
        kind,
        observed,
        corrected,
      };
      if (!options.some((existing) => existing.key === option.key))
        options.push(option);
    }
  }
  return options;
}
export function correctionResolver(
  context: CorrectionContext,
): (invoice: InvoiceCandidate) => PackingSlipCorrection[] {
  if (!context.memories.length) return () => [];
  const byCustomer = new Map<number, PackingSlipCorrection[]>();
  const targets = new Map<string, Set<string>>();
  for (const memory of context.memories) {
    const customer = byCustomer.get(memory.customerId) || [];
    customer.push(memory);
    byCustomer.set(memory.customerId, customer);
    const key = correctionOptionKey(memory.kind, memory.observed);
    const values = targets.get(key) || new Set<string>();
    values.add(`${memory.customerId}:${correctionWords(memory.corrected)}`);
    targets.set(key, values);
  }
  const known = new Set(context.knownCustomerNames.map(correctionWords));
  return (invoice) =>
    (byCustomer.get(invoice.customerId) || []).filter(
      (memory) =>
        memory.customerId === invoice.customerId &&
        memory.customerName === invoice.customerName &&
        memory.shippingAddress === invoice.shippingAddress &&
        targets.get(correctionOptionKey(memory.kind, memory.observed))?.size ===
          1 &&
        (memory.kind === 'customer'
          ? memory.corrected === invoice.customerName &&
            !known.has(correctionWords(memory.observed))
          : memory.corrected === invoice.shippingAddress &&
            equivalentAddressWording(memory.observed, memory.corrected)),
    );
}
