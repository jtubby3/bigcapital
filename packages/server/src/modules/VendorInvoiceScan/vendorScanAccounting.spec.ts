import { reconcileInvoice, verifiedMatchIndexes, lineConfidence } from './vendorScanAccounting';
import { Review } from './vendorScanTypes';

const review: Review = {
  vendorId: 1,
  vendorName: 'Vendor',
  invoiceNumber: '0012',
  billDate: '2026-11-22',
  dueDate: '',
  currency: 'USD',
  exchangeRate: '1',
  total: '28.00',
  tax: '0',
  shipping: '0',
  discount: '0',
  receiptChecked: true,
  warnings: [],
  lines: [
    {
      code: '001',
      description: 'Cups',
      billingUnit: 'CS',
      pack: '100/case',
      shipped: '2',
      unitPrice: '14.00',
      amount: '28.00',
      page: 1,
      fileId: 1,
      confirmed: true,
      remember: false,
      casesPerUnit: '1',
      itemId: 10,
    },
  ],
};
describe('vendor invoice accounting', () => {
  it('records shipped cases and the invoice cost per case', () => {
    expect(reconcileInvoice(review)).toMatchObject({
      issues: [],
      entries: [{ itemId: 10, quantity: 2, rate: 14 }],
    });
  });
  it('converts a confirmed non-case unit while preserving total', () => {
    const line = { ...review.lines[0], billingUnit: 'EA', casesPerUnit: '0.5' };
    expect(reconcileInvoice({ ...review, lines: [line] })).toMatchObject({
      issues: [],
      entries: [{ itemId: 10, quantity: 1, rate: 28 }],
    });
    expect(
      reconcileInvoice({ ...review, lines: [{ ...line, casesPerUnit: '' }] })
        .issues,
    ).toContain(
      'Line 1: confirm the number of inventory cases per billed unit.',
    );
  });
  it('blocks mismatched totals and unconfirmed matches or prior receipts', () => {
    const result = reconcileInvoice({
      ...review,
      total: '27.99',
      receiptChecked: false,
      lines: [{ ...review.lines[0], confirmed: false }],
    });
    expect(result.issues).toEqual(
      expect.arrayContaining([
        'Line 1: confirm an inventory item.',
        'Confirm the stock has not already been recorded.',
        'The reviewed invoice total does not match its lines and charges.',
      ]),
    );
  });
  it('excludes removed rows from quantities, amounts, validation, and inventory entries', () => {
    const removed = {
      ...review.lines[0],
      code: 'EXTRA',
      itemId: 999,
      removed: true,
      confirmed: false,
      remember: true,
      shipped: '',
      unitPrice: '',
      amount: '',
      casesPerUnit: '',
    };
    expect(
      reconcileInvoice({ ...review, lines: [removed, review.lines[0]] }),
    ).toMatchObject({
      issues: [],
      entries: [{ itemId: 10, quantity: 2, rate: 14 }],
    });
    const result = reconcileInvoice({
      ...review,
      total: '0',
      lines: [removed],
    });
    expect(result.entries).toEqual([]);
    expect(result.issues).toContain('Add at least one inventory line.');
  });
});

describe('verified product matches', () => {
  const line = { ...review.lines[0], confirmed: false };
  const draft = { ...review, lines: [line] };

  it('uses current prices and a live vendor match without persisting confirmation', () => {
    const current = { ...line, unitPrice: '15.00', amount: '30.00' };
    expect(verifiedMatchIndexes({ ...draft, lines: [current] }, [line])).toEqual([0]);
    expect(current.confirmed).toBe(false);
    expect(verifiedMatchIndexes({ ...draft, vendorId: null }, [line])).toEqual([]);
  });

  it.each([
    { removed: true }, { confirmed: true }, { itemId: null }, { fileId: 0 },
    { page: 0 }, { code: '' }, { pack: '' }, { casesPerUnit: '' },
    { casesPerUnit: '2' }, { unitPrice: '0' }, { amount: '27.99' },
    { shipped: '0' }, { attention: 'Check low-confidence values.' },
    { description: 'This item is a sub for 1234' },
  ])('holds out a changed or uncertain row %j', (patch) => {
    const lines = [{ ...line, ...patch }];
    expect(verifiedMatchIndexes({ ...draft, lines }, [line])).toEqual([]);
  });

  it.each([
    { itemId: undefined }, { itemId: 99 }, { casesPerUnit: '' },
    { attention: 'The vendor billing unit or pack changed.' },
  ])('requires a matching vendor link and conversion %j', (patch) => {
    expect(verifiedMatchIndexes(draft, [{ ...line, ...patch }])).toEqual([]);
  });

  it('preserves the original indexes and rejects unrepresentable case quantities', () => {
    const lines = [{ ...line, casesPerUnit: '0.00001' }, line, { ...line, removed: true }];
    expect(verifiedMatchIndexes({ ...draft, lines }, lines)).toEqual([1]);
  });
});

describe('vendor match confidence', () => {
  const line = { ...review.lines[0], confirmed: false };
  const score = (changes = {}, match = line, packaging = true) =>
    lineConfidence(review, { ...line, ...changes }, match, packaging);

  it('reports five independent checks without making a confirmation', () => {
    expect(score()).toEqual({
      percent: 100, product: true, packaging: true, conversion: true, amounts: true, scan: true,
    });
    expect(line.confirmed).toBe(false);
    expect(score({ confirmed: true })).toEqual(score());
    expect(score({ attention: 'Check low-confidence values.' })).toMatchObject({ percent: 80, scan: false });
    expect(score({ description: 'Substitute for 123' })).toMatchObject({ percent: 80, scan: false });
    expect(score({ amount: '20.00' })).toMatchObject({ percent: 80, amounts: false });
    expect(score({ pack: 'new' }, line, false)).toMatchObject({ percent: 60, packaging: false, conversion: false });
    expect(score({ casesPerUnit: '', attention: 'Check conversion.' })).toMatchObject({ percent: 60, conversion: false, scan: false });
  });

  it('does not score missing selections, removed lines or unlinked products', () => {
    expect(score({ removed: true })).toBeNull();
    expect(score({ itemId: null })).toBeNull();
    expect(score({ itemId: 33 })).toBeNull();
    expect(score({ code: '' })).toBeNull();
    expect(lineConfidence({ ...review, vendorId: null }, line, line, true)).toBeNull();
  });

  it('checks decimal precision and the current invoice independently of old prices', () => {
    expect(score({ unitPrice: '9.45', amount: '18.90' })?.percent).toBe(100);
    expect(score({ shipped: '0' })?.amounts).toBe(false);
    expect(score({ unitPrice: 'bad' })?.amounts).toBe(false);
    const fractional = { ...line, casesPerUnit: '0.00001' };
    expect(score(fractional, fractional)?.conversion).toBe(false);
    expect(score({ attention: 'Check the scan.', confirmed: true })?.percent).toBe(80);
  });
});
