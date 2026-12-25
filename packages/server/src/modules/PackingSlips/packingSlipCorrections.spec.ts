import {
  correctionOptions,
  equivalentAddressWording,
} from './packingSlipCorrections';
import { readPackingCorrectionOptions } from './packingSlipMatching';
const invoice = {
  id: 1,
  invoiceNo: '17',
  customerId: 10,
  customerName: 'Orchard Market',
  shippingAddress: '18 Apple Road Albany NY 12201',
  referenceNo: '',
  trackingNo: '',
  shippingDate: '',
  invoiceDate: '2026-11-01',
  eligible: true,
  entries: [],
};
test.each([
  ['18 Apple Rd Albany NY 12201', true],
  ['18 Apple Road Albany NY 12202', false],
  ['19 Apple Road Albany NY 12201', false],
  ['18 West Road Albany NY 12201', false],
  ['Apple Road Albany NY', false],
  ['18 Apple Road Albany NY 12201 Suite 2', false],
])('address memory requires equivalent wording: %s', (address, want) => {
  expect(
    equivalentAddressWording(address as string, invoice.shippingAddress),
  ).toBe(want);
});
test('offers only source customer aliases and equivalent address wording, not known other customers', () => {
  expect(
    correctionOptions(
      {
        customers: ['Orchard Markct', 'Ocean Bakery', invoice.customerName],
        addresses: [
          '18 Apple Rd Albany NY 12201',
          '19 Apple Road Albany NY 12201',
        ],
      },
      invoice,
      ['Ocean Bakery'],
    ),
  ).toEqual([
    {
      kind: 'customer',
      key: 'customer:ORCHARD MARKCT',
      observed: 'Orchard Markct',
      corrected: 'Orchard Market',
    },
    {
      kind: 'address',
      key: 'address:18 APPLE RD ALBANY NY 12201',
      observed: '18 Apple Rd Albany NY 12201',
      corrected: invoice.shippingAddress,
    },
  ]);
});
test('extracts correction choices from original labeled text, ignoring uncertain or unlabeled prose', () => {
  const scan = {
    page: 1,
    lines: [
      'PACKING SLIP',
      'Invoice No: 17',
      'Customer: Orchard Markct',
      'Ship to: 18 Apple Rd Albany NY 12201',
      'Notes: Ocean Bakery',
    ].map((text, i) => ({
      text,
      x: 0.05,
      y: 0.03 + i * 0.06,
      width: 0.8,
      height: 0.02,
      confidence: 0.99,
    })),
  };
  const original = JSON.stringify(scan);
  expect(
    readPackingCorrectionOptions([scan], invoice, []).map((o) => o.kind),
  ).toEqual(['customer', 'address']);
  scan.lines[2].confidence = 0.5;
  expect(
    readPackingCorrectionOptions([scan], invoice, []).map((o) => o.kind),
  ).toEqual(['address']);
  scan.lines[2].confidence = 0.99;
  expect(JSON.stringify(scan)).toBe(original);
});
