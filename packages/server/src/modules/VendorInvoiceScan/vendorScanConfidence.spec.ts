import { VendorInvoiceScanService } from './VendorInvoiceScan.service';

describe('vendor-specific match confidence', () => {
  const mappings = [
    { vendorId: 1, code: '001', itemId: 10, billingUnit: 'CS', pack: '100', casesPerUnit: '1' },
    { vendorId: 2, code: 'ALT', itemId: 10, billingUnit: 'EA', pack: '25', casesPerUnit: '0.25' },
    { vendorId: 2, code: '001', itemId: 11, billingUnit: 'CS', pack: '100', casesPerUnit: '1' },
  ];
  const db = (table: string) => ({
    where: ({ id, vendorId }) => ({
      first: async () => ({ id, displayName: 'Test vendor' }),
      whereIn: async () => mappings.filter(mapping => mapping.vendorId === vendorId),
      select: () => table === 'items' ? [{ id: 10 }, { id: 11 }] : { orderBy: async () => [] },
    }),
  });
  const service = Object.assign(Object.create(VendorInvoiceScanService.prototype), { db: () => db });

  async function score(mapping: typeof mappings[number], changes = {}) {
    const { vendorId, ...product } = mapping;
    const line = {
      ...product, page: 1, fileId: 1, description: 'Cups', shipped: '4', unitPrice: '8',
      amount: '32', confirmed: false, remember: false, ...changes,
    };
    const review = { vendorId, invoiceNumber: '123', billDate: '2026-12-01', currency: 'USD', lines: [line] };
    const before = JSON.stringify(review);
    const result = await service.view({ id: 1, status: 'review', review });
    expect(JSON.stringify(review)).toEqual(before);
    return result;
  }

  it('scores the same product with separate vendor codes, packs and case conversions', async () => {
    for (const mapping of mappings) {
      const result = await score(mapping);
      expect(result.lineConfidence[0]?.percent).toBe(100);
      expect(result.verifiedLineIndexes).toEqual([0]);
    }
  });

  it('does not borrow a product link or case factor from another vendor', async () => {
    const otherItem = await score(mappings[0], { itemId: 11 });
    expect(otherItem.lineConfidence).toEqual([null]);
    expect(otherItem.verifiedLineIndexes).toEqual([]);
    const otherPack = await score(mappings[1], { pack: '100', casesPerUnit: '1' });
    expect(otherPack.lineConfidence[0]).toMatchObject({ packaging: false, conversion: false });
    expect(otherPack.verifiedLineIndexes).toEqual([]);
  });

  it('keeps the original confidence when an uncertain match is manually confirmed', async () => {
    const result = await score(mappings[0], { attention: 'Check the scan', confirmed: true });
    expect(result.lineConfidence[0]?.percent).toBe(80);
    expect(result.verifiedLineIndexes).toEqual([]);
  });
});
