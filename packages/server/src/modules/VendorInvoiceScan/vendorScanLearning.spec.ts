import { VendorInvoiceScanService } from './VendorInvoiceScan.service';
import { emptyReview } from './vendorScanReview';
import { learningEvents } from './vendorScanLearning';
import { seedExamples } from '../../database/tenant/migrations/20261220143000_create_vendor_invoice_learning';

const line = {
  code: '0012',
  itemId: 3,
  description: 'PET lids',
  billingUnit: 'CS',
  pack: '10/100',
  casesPerUnit: '1',
  confirmed: true,
  remember: false,
  fileId: 4,
  page: 1,
  shipped: '10',
  unitPrice: '12',
  amount: '120',
};
const draft = { ...emptyReview(), vendorId: 8, lines: [line] };
const scan = { id: 2, version: 17, review: JSON.stringify(draft) };
const match = { ...line, vendorId: 8, userId: 6 };
const events = (before = {}, after = {}) =>
  learningEvents(
    2,
    18,
    6,
    { ...draft, lines: [{ ...line, ...before }] },
    { ...draft, lines: [{ ...line, ...after }] },
  );

it('seeds only exact confirmed vendor links, preserving leading zeroes and unknown factors', () => {
  const lines = Array.from({ length: 23 }, (_, i) => ({
    ...line,
    code: String(i).padStart(4, '0'),
    casesPerUnit: i < 5 ? '' : '1',
  }));
  const links = [
    ...lines.map((l) => ({ ...match, ...l })),
    { ...match, code: 'extra' },
  ];
  const rows = seedExamples(
    { ...scan, review: JSON.stringify({ ...draft, lines }) },
    links,
  );
  expect(rows).toHaveLength(23);
  expect(rows.filter((r) => r.casesPerUnit === null)).toHaveLength(5);
  expect(rows[0]).toMatchObject({
    eventType: 'seed',
    code: '0000',
    description: 'PET lids',
    scanVersion: 17,
  });
  for (const change of [
    { vendorId: 7 },
    { code: '12' },
    { itemId: 9 },
    { billingUnit: 'EA' },
    { pack: '90' },
    { casesPerUnit: '' },
  ]) {
    expect(seedExamples(scan, [{ ...match, ...change }])).toEqual([]);
  }
  for (const change of [{ removed: true }, { confirmed: false }]) {
    expect(
      seedExamples(
        { ...scan, review: { ...draft, lines: [{ ...line, ...change }] } },
        [match],
      ),
    ).toEqual([]);
  }
});

it('records a newly approved suggestion without treating it as a correction', () => {
  const [row] = events({ confirmed: false });
  expect(row).toMatchObject({
    eventType: 'confirmed',
    itemId: 3,
    vendorId: 8,
    scanId: 2,
    scanVersion: 18,
    lineIndex: 0,
    userId: 6,
    previousItemId: 3,
  });
  for (const key of ['unitPrice', 'amount', 'shipped'])
    expect(row).not.toHaveProperty(key);
});

it('keeps the earlier suggestion, description and pack when correcting the choice', () => {
  expect(
    events(
      { confirmed: false },
      { itemId: 5, description: 'Clear lids', pack: '12/100' },
    )[0],
  ).toMatchObject({
    eventType: 'corrected',
    itemId: 5,
    previousItemId: 3,
    previousDescription: 'PET lids',
    description: 'Clear lids',
    previousPack: '10/100',
    pack: '12/100',
  });
  expect(events({}, { casesPerUnit: '' })[0]).toMatchObject({
    eventType: 'corrected',
    casesPerUnit: null,
    previousCasesPerUnit: '1',
  });
  expect(events({}, { code: '00O2' })[0]).toMatchObject({
    previousCode: '0012',
    code: '00O2',
  });
});

it('ignores unconfirmed, removed, unrelated, repeated and shifted rows', () => {
  for (const patch of [
    {},
    { confirmed: false },
    { removed: true },
    { itemId: null },
    { unitPrice: '13', shipped: '5' },
    { remember: true },
  ])
    expect(events({}, patch)).toEqual([]);
  expect(learningEvents(2, 18, 6, draft, { ...draft, vendorId: 9 })).toEqual(
    [],
  );
  expect(
    learningEvents(
      2,
      18,
      6,
      { ...draft, lines: [{ ...line, code: 'A' }, line] },
      draft,
    ),
  ).toEqual([]);
  expect(events({ removed: true })).toEqual([]);
});

it('writes history inside the save transaction and aborts on a history failure', async () => {
  const history = jest.fn().mockRejectedValue(new Error('history failed'));
  const update = jest.fn();
  const trx = (table: string) => {
    const query = {
      where: () => query,
      whereIn: () => query,
      first: async () => ({ displayName: 'Vendor' }),
      select: async () =>
        table === 'items'
          ? [{ id: 3, name: 'Lids' }]
          : [{ id: 4, pageCount: 1 }],
      insert:
        table === 'vendor_invoice_learning'
          ? history
          : () => {
              throw Error('unexpected mapping write');
            },
      update,
    };
    return query;
  };
  const service = Object.assign(
    Object.create(VendorInvoiceScanService.prototype),
    {
      db: () => ({ transaction: async (fn) => fn(trx) }),
      access: async () => {},
      cls: { get: () => 6 },
      row: async () => ({
        ...scan,
        status: 'review',
        review: { ...draft, lines: [{ ...line, confirmed: false }] },
      }),
    },
  );
  await expect(service.save(2, 17, draft)).rejects.toThrow('history failed');
  expect(history).toHaveBeenCalledTimes(1);
  expect(update).not.toHaveBeenCalled();
});

it('excludes an invoice-only override, then learns when explicitly promoted', () => {
  expect(events({}, { oneTime: true, itemId: 9 })).toEqual([]);
  expect(events({ oneTime: true }, { remember: true })).toHaveLength(1);
});
