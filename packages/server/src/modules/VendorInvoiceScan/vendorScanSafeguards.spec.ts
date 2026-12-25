import { VendorInvoiceScanService } from './VendorInvoiceScan.service';
import { emptyReview, normalizeReview } from './vendorScanReview';
import { reconcileInvoice } from './vendorScanAccounting';

const line = {
  code: 'V1',
  billingUnit: 'CS',
  pack: '12',
  description: 'Cups',
  itemId: 44,
  confirmed: true,
  remember: true,
  casesPerUnit: '1',
  unitPrice: '12.00',
  shipped: '2',
  amount: '24.00',
  page: 0,
  fileId: 0,
};
const draft = {
  ...emptyReview(),
  vendorId: 7,
  invoiceNumber: '123',
  currency: 'USD',
  exchangeRate: '1',
  billDate: '2026-12-16',
  total: '24.00',
  tax: '0',
  discount: '0',
  shipping: '',
  receiptChecked: true,
  lines: [line],
};

function fixture(active = true, existing = [] as (typeof line)[]) {
  const history = jest.fn();
  const insert = jest.fn(() => ({
    onConflict: () => ({ merge: async () => undefined }),
  }));
  const trx = (table: string) => {
    const query = {
      where: (args: any) => ({
        ...query,
        select: async () => [],
        first: async () => ({ id: 7, displayName: 'Vendor' }),
        whereIn: () => ({
          ...query,
          select: async () =>
            args.active && !active
              ? []
              : [
                  { id: 44, name: 'Cups' },
                  { id: 55, name: 'Plates' },
                ],
          forUpdate: async () => existing,
        }),
      }),
      insert: table === 'vendor_invoice_learning' ? history : insert,
      update: async () => undefined,
    };
    return query;
  };
  const service = Object.assign(
    Object.create(VendorInvoiceScanService.prototype),
    {
      db: () => ({ transaction: async (fn) => fn(trx) }),
      access: async () => {},
      cls: { get: () => 1 },
      row: async () => ({ status: 'review', version: 1, review: draft }),
      get: async () => ({}),
    },
  ) as VendorInvoiceScanService;
  return { service, insert, history };
}

it.each([
  { itemId: 55 },
  { billingUnit: 'EA' },
  { pack: '15' },
  { casesPerUnit: '2' },
])(
  'checks conflicting rows even when only one is flagged %j',
  async (change) => {
    const { service, insert } = fixture();
    for (const lines of [
      [line, { ...line, ...change, remember: false }],
      [{ ...line, ...change, remember: false }, line],
    ]) {
      await expect(service.save(1, 1, { ...draft, lines })).rejects.toThrow(
        /conflict/i,
      );
    }
    expect(insert).not.toHaveBeenCalled();
  },
);

it('ignores removed conflicts and deduplicates identical lines', async () => {
  const { service, insert } = fixture();
  await service.save(1, 1, {
    ...draft,
    lines: [line, { ...line }, { ...line, itemId: 55, removed: true }],
  });
  expect(insert).toHaveBeenCalledTimes(1);
});

it('blocks replacing a known conversion with a blank while allowing new product-only links', async () => {
  const { service, insert } = fixture(true, [line]);
  const blank = { ...draft, lines: [{ ...line, casesPerUnit: '' }] };
  await expect(service.save(1, 1, blank)).rejects.toThrow(/conversion/i);
  expect(insert).not.toHaveBeenCalled();
  const fresh = fixture();
  await fresh.service.save(1, 1, blank);
  expect(fresh.insert).toHaveBeenCalledTimes(1);
  expect(fresh.history).toHaveBeenCalledWith([
    expect.objectContaining({ itemId: 44, casesPerUnit: null }),
  ]);
});

it('rejects inactive products before writing a vendor code', async () => {
  const { service, insert } = fixture(false);
  await expect(service.save(1, 1, draft)).rejects.toThrow(/active/i);
  expect(insert).not.toHaveBeenCalled();
});

it('treats missing shipping as zero on existing and new drafts but still checks invalid amounts', () => {
  expect(normalizeReview(draft).shipping).toBe('0.00');
  expect(reconcileInvoice(draft).issues).toEqual([]);
  expect(reconcileInvoice({ ...draft, shipping: '0.00' }).issues).toEqual([]);
  expect(reconcileInvoice({ ...draft, shipping: 'bogus' }).issues).toContain(
    'Review all charges and enter the invoice total.',
  );
  expect(
    reconcileInvoice({
      ...draft,
      shipping: '1.25',
      shippingItemId: 100,
      total: '25.25',
    }).issues,
  ).toEqual([]);
});

it('a one-time override changes only this review, even with a stale remember flag', async () => {
  const { service, insert, history } = fixture();
  const once = { ...draft, lines: [{ ...line, itemId: 55, oneTime: true }] };
  await service.save(1, 1, once);
  expect(insert).not.toHaveBeenCalled();
  expect(history).not.toHaveBeenCalled();
  expect(normalizeReview(once).lines[0]).toMatchObject({
    confirmed: true,
    oneTime: true,
    remember: false,
  });
});

it('a confirmed replacement saves the new vendor link and records the correction', async () => {
  const { service, insert, history } = fixture();
  await service.save(1, 1, { ...draft, lines: [{ ...line, itemId: 55 }] });
  expect(insert).toHaveBeenCalledWith(
    expect.objectContaining({ vendorId: 7, code: 'V1', itemId: 55 }),
  );
  expect(history).toHaveBeenCalledWith([
    expect.objectContaining({
      previousItemId: 44,
      itemId: 55,
      eventType: 'corrected',
    }),
  ]);
});
