import { VendorInvoiceScanService } from './VendorInvoiceScan.service';
import { emptyReview } from './vendorScanReview';

it('removes only the chosen review line and retains the remaining confirmations and warnings', async () => {
  const first = {
    code: 'A001',
    description: 'First product',
    billingUnit: 'CS',
    pack: '100',
    shipped: '2',
    unitPrice: '10.00',
    amount: '20.00',
    casesPerUnit: '1',
    itemId: 10,
    confirmed: true,
    remember: false,
    fileId: 7,
    page: 1,
    attention: 'Check the first product.',
  };
  const second = {
    ...first,
    code: 'A002',
    description: 'Second product',
    itemId: 11,
    attention: 'Verify the case conversion.',
  };
  const original = { ...emptyReview(), vendorId: 5, lines: [first, second] };
  let saved;
  const tables: string[] = [];
  const transaction = (table: string) => {
    tables.push(table);
    const query = {
      where: () => query,
      whereIn: () => query,
      first: async () => ({ id: 5, displayName: 'Vendor' }),
      select: async () => {
        if (table === 'vendor_invoice_scan_files')
          return [{ id: 7, pageCount: 1 }];
        if (table === 'items')
          return [
            { id: 10, name: 'First product' },
            { id: 11, name: 'Second product' },
          ];
        throw new Error('Unexpected table read');
      },
      update: async (value) => {
        expect(table).toBe('vendor_invoice_scans');
        saved = value;
      },
    };
    return query;
  };
  const service = Object.assign(
    Object.create(VendorInvoiceScanService.prototype),
    {
      cls: { get: () => 1 },
      access: async () => undefined,
      db: () => ({ transaction: async (action) => action(transaction) }),
      row: async () => ({
        id: 1,
        version: 4,
        status: 'review',
        review: JSON.stringify(original),
      }),
      get: async () => ({ review: JSON.parse(saved.review) }),
    },
  ) as VendorInvoiceScanService;
  const result = await service.save(1, 4, { ...original, lines: [second] });
  expect(result.review.lines).toHaveLength(1);
  expect(result.review.lines[0]).toMatchObject({
    code: 'A002',
    itemId: 11,
    confirmed: true,
    remember: false,
    shipped: '2',
    unitPrice: '10.00',
    amount: '20.00',
    attention: 'Verify the case conversion.',
  });
  expect(tables).not.toContain('vendor_invoice_item_matches');
  expect(tables).not.toContain('bills');
  expect(saved.version).toBe(5);
  const retained = await service.save(1, 4, {
    ...original,
    lines: [{ ...first, itemId: 999, removed: true, remember: true }, second],
  });
  expect(retained.review.lines).toHaveLength(2);
  expect(retained.review.lines[0]).toMatchObject({
    code: 'A001',
    itemId: 999,
    removed: true,
    remember: false,
    shipped: '2',
    unitPrice: '10.00',
    amount: '20.00',
  });
  const restored = await service.save(1, 4, {
    ...original,
    lines: [{ ...first, removed: false }, second],
  });
  expect(restored.review.lines[0].removed).not.toBe(true);
  expect(restored.review.lines[0].confirmed).toBe(true);
  expect(tables).not.toContain('vendor_invoice_learning');
});
