import { VendorInvoiceScanService } from './VendorInvoiceScan.service';

it('reports only exact saved vendor links, never seed suggestions or pending writes', async () => {
  const mapping = {
    code: 'V1',
    itemId: 11,
    billingUnit: 'CS',
    pack: '20',
    casesPerUnit: '1',
  };
  const line = {
    ...mapping,
    confirmed: true,
    remember: false,
    shipped: '1',
    unitPrice: '4',
    amount: '4',
  };
  const review = {
    invoiceNumber: '123',
    vendorId: 7,
    lines: [
      line,
      { ...line, itemId: 12 },
      { ...line, pack: '8' },
      { ...line, casesPerUnit: '3' },
      { ...line, removed: true },
      { ...line, code: 'OTHER' },
    ],
  };
  const service = Object.create(VendorInvoiceScanService.prototype);
  service.db = () => (table: string) => ({
    where: (query: any) => ({
      first: async () => ({ id: 7, displayName: 'Vendor' }),
      whereIn: async () => {
        expect(query.vendorId).toBe(7);
        return [mapping];
      },
      select: () =>
        table === 'items' ? [{ id: 11, name: 'Cups' }] : { orderBy: () => [] },
    }),
  });
  const result = await service.view({ status: 'review', review });
  expect(result.rememberedLineIndexes).toEqual([0]);
  expect(result.review.lines.every((entry: any) => !entry.remember)).toBe(true);
});
