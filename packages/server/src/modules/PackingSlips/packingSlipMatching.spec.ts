import { analyzePages, matchSlip } from './packingSlipMatching';
import { InvoiceCandidate, ScanPage } from './packingSlip.types';

const invoice = (
  overrides: Partial<InvoiceCandidate> = {},
): InvoiceCandidate => ({
  id: 1,
  invoiceNo: 'INV-00017/A',
  customerId: 10,
  customerName: 'Orchard Market',
  shippingAddress: '18 Apple Road Albany NY 12201',
  referenceNo: 'PO-82719',
  trackingNo: '',
  shippingDate: '2026-11-12',
  invoiceDate: '2026-11-10',
  eligible: true,
  entries: [
    {
      code: 'APL-RED',
      name: 'Red apples',
      description: '',
      quantity: 12,
      unit: 'case',
    },
    {
      code: 'PEAR-GRN',
      name: 'Green pears',
      description: '',
      quantity: 4,
      unit: 'case',
    },
  ],
  ...overrides,
});
const page = (texts: string[], number = 1, confidence = 0.99): ScanPage => ({
  page: number,
  lines: texts.map((text, i) => ({
    text,
    confidence,
    x: 0.05,
    y: 0.03 + i * 0.055,
    width: 0.8,
    height: 0.025,
  })),
});
const primary = (no = 'INV-00017/A', name = 'Orchard Market', number = 1) =>
  page(['PACKING SLIP', `Invoice No: ${no}`, `Customer: ${name}`], number);
const fallback = (extra: string[] = [], number = 1) =>
  page(
    [
      'PACKING SLIP',
      'Customer: Orchard Market',
      'Ship to: 18 Apple Road Albany NY 12201',
      'PO: PO-82719',
      'APL-RED 6 case',
      ...extra,
    ],
    number,
  );
const review = (
  p: ScanPage[],
  candidates: InvoiceCandidate[] = [invoice()],
) => {
  const result = matchSlip(p, candidates);
  expect(result.verified).toBe(false);
  expect(result.route).toBe('review');
  expect(result.invoiceId).toBeUndefined();
  expect(result.reasons.length).toBeGreaterThan(0);
  return result;
};

describe('exact invoice number and customer name', () => {
  test('does not accept a customer-name prefix when no address is saved', () => {
    review(
      [
        page([
          'PACKING SLIP',
          'Invoice No: INV-00017/A',
          'Ship to: Orchard Market West',
        ]),
      ],
      [invoice({ shippingAddress: '' })],
    );
  });
  test('rejects a different ship-to account even when no address is saved', () => {
    const scan = primary();
    scan.lines.push({
      ...scan.lines[0],
      text: 'Ship to: Ocean Bakery',
      y: 0.7,
    });
    review([scan], [invoice({ shippingAddress: '' })]);
  });
  test('accepts a matching partial street without requiring the missing city and ZIP', () => {
    const scan = primary();
    scan.lines.push({
      ...scan.lines[0],
      text: 'Ship to: 18 Apple Road',
      y: 0.7,
    });
    expect(matchSlip([scan], [invoice()])).toMatchObject({
      verified: true,
      invoiceId: 1,
    });
  });
  test('a clear wrong street still conflicts when the next address line is uncertain', () => {
    const scan = primary();
    scan.lines.push(
      { ...scan.lines[0], text: 'Ship to: 90 Ocean Road', y: 0.7 },
      { ...scan.lines[0], text: 'unreadable city', y: 0.75, confidence: 0.3 },
    );
    review([scan]);
  });
  test('checks explicit invoice dates on continuation pages', () => {
    const head = primary();
    head.lines.push({ ...head.lines[0], text: 'Page 1 of 2', y: 0.8 });
    const tail = page(
      [
        'PACKING SLIP CONTINUED',
        'Invoice No: INV-00017/A',
        'Invoice date: 2026-11-12',
        'Page 2 of 2',
      ],
      2,
    );
    review([head, tail]);
  });
  test('recognizes a conflicting standard Date of Issue', () => {
    const scan = primary();
    scan.lines.push({
      ...scan.lines[0],
      text: 'Date of Issue 11/12/2026',
      y: 0.7,
    });
    review([scan]);
  });
  test('does not report missing saved optional values as conflicts on a verified match', () => {
    const scan = page([
      'PACKING SLIP',
      'Invoice No: INV-00017/A',
      'Customer: Orchard Market',
      'Ship to: 18 Apple Road',
      'PO: PO-98765',
      'Delivery date: 2026-11-12',
    ]);
    const result = matchSlip(
      [scan],
      [invoice({ shippingAddress: '', referenceNo: '', shippingDate: '' })],
    );
    expect(result.verified).toBe(true);
    expect(result.reasons.some((reason) => /conflicts/.test(reason))).toBe(
      false,
    );
  });

  test.each([
    'Ship to: unreadable address',
    'PO: unreadable reference',
    'Tracking: unreadable tracking',
    'Delivery date: unreadable date',
    'Customer: unreadable duplicate',
  ])(
    'accepts matching identity despite uncertain optional text: %s',
    (text) => {
      const scan = primary();
      scan.lines.push({ ...scan.lines[0], text, y: 0.7, confidence: 0.4 });
      expect(matchSlip([scan], [invoice()])).toMatchObject({
        verified: true,
        invoiceId: 1,
        route: 'invoice-number',
      });
    },
  );
  test('a shared customer name does not weaken a unique invoice number', () => {
    expect(
      matchSlip(
        [primary()],
        [
          invoice(),
          invoice({
            id: 2,
            invoiceNo: 'INV-999',
            customerId: 20,
          }),
        ],
      ),
    ).toMatchObject({ verified: true, invoiceId: 1 });
  });
  test('an exact explicit customer name can corroborate even a generic account name', () => {
    expect(
      matchSlip(
        [primary('INV-00017/A', 'Store')],
        [invoice({ customerName: 'Store' })],
      ),
    ).toMatchObject({ verified: true, invoiceId: 1 });
  });
  test('a printed reference or delivery date is not a contradiction when the invoice has none', () => {
    const scan = page([
      'PACKING SLIP',
      'Invoice No: INV-00017/A',
      'Customer: Orchard Market',
      'PO: PO-82719',
      'Delivery date: 2026-11-12',
    ]);
    expect(
      matchSlip([scan], [invoice({ referenceNo: '', shippingDate: '' })]),
    ).toMatchObject({ verified: true, invoiceId: 1 });
  });
  test.each([
    'Customer: Ocean Bakery',
    'Ship to: 90 Ocean Road Albany NY 12201',
    'PO: PO-99999',
    'Tracking: TRACK-99999',
    'Delivery date: 2026-11-20',
    'Invoice date: 2026-11-20',
    'APL-RED 13 case',
    'APL-RED 6 piece',
  ])('keeps a clear contradiction in review: %s', (text) => {
    const scan = primary();
    scan.lines.push({ ...scan.lines[0], text, y: 0.7 });
    review([scan], [invoice({ trackingNo: 'TRACK-82719' })]);
  });
  test('does not require a confident customer name when the invoice number matches', () => {
    const scan = primary();
    scan.lines[2].confidence = 0.4;
    expect(matchSlip([scan], [invoice()]).verified).toBe(true);
  });
});

describe('invoice number is the primary identity', () => {
  test('matches a unique exact invoice number without any customer or address', () => {
    expect(
      matchSlip(
        [page(['PACKING SLIP', 'Invoice No: INV-00017/A'])],
        [invoice()],
      ),
    ).toMatchObject({ verified: true, invoiceId: 1, route: 'invoice-number' });
  });
  test('an uncertain customer reading does not block a confident invoice number', () => {
    const scan = primary();
    scan.lines[2].confidence = 0.4;
    expect(matchSlip([scan], [invoice()])).toMatchObject({
      verified: true,
      invoiceId: 1,
    });
  });
  test('still requires a confidently read invoice number when the customer is readable', () => {
    const scan = primary();
    scan.lines[1].confidence = 0.4;
    review([scan]);
  });
  test('customer name alone does not choose among that customer’s invoices', () => {
    review(
      [page(['PACKING SLIP', 'Customer: Orchard Market'])],
      [invoice(), invoice({ id: 2, invoiceNo: 'INV-00018/A' })],
    );
  });
  test('groups complete numbered continuation pages without a customer name', () => {
    const pages = [
      page(['PACKING SLIP', 'Invoice No: INV-00017/A', 'Page 1 of 2']),
      page(
        ['PACKING SLIP CONTINUED', 'Invoice No: INV-00017/A', 'Page 2 of 2'],
        2,
      ),
    ];
    expect(analyzePages(pages, [invoice()])).toMatchObject([
      {
        pages: [1, 2],
        result: { verified: true, invoiceId: 1, route: 'invoice-number' },
      },
    ]);
  });
});

describe('packing slip identity', () => {
  test('matches a labeled exact number and distinctive customer', () => {
    expect(matchSlip([primary()], [invoice()])).toMatchObject({
      invoiceId: 1,
      verified: true,
      route: 'invoice-number',
    });
  });
  test.each(['INV-17/A', 'INV00017/A', 'INV-00017-A', 'INV-OOO17/A'])(
    'preserves zeros, punctuation and confusables: %s',
    (no) => {
      review([primary(no)]);
    },
  );
  test('case and harmless whitespace normalize without collapsing records', () => {
    expect(matchSlip([primary('inv-00017/a')], [invoice()]).verified).toBe(
      true,
    );
    review(
      [primary()],
      [invoice(), invoice({ id: 2, invoiceNo: 'inv-00017/a' })],
    );
  });
  test('rejects draft invoices', () => {
    review([primary()], [invoice({ eligible: false })]);
  });
  test('recognizes invoice value in aligned next row without taking another column', () => {
    const p = primary();
    p.lines = [
      p.lines[0],
      { ...p.lines[1], text: 'Invoice No:', width: 0.25 },
      { ...p.lines[1], text: 'Date: 2026-11-12', x: 0.6, width: 0.35 },
      { ...p.lines[1], text: 'INV-00017/A', y: 0.12, width: 0.25 },
      { ...p.lines[2], y: 0.18 },
    ];
    expect(matchSlip([p], [invoice()]).verified).toBe(true);
  });
  test('rejects conflicting explicit customer even when address matches', () => {
    review([
      page([
        'PACKING SLIP',
        'Invoice No: INV-00017/A',
        'Customer: Ocean Bakery',
        'Ship to: 18 Apple Road Albany NY 12201',
      ]),
    ]);
  });
  test('blocks fallback when printed number resolves to another existing invoice', () => {
    review(
      [fallback(['Invoice No: INV-222'])],
      [
        invoice(),
        invoice({
          id: 2,
          invoiceNo: 'INV-222',
          customerId: 20,
          customerName: 'Ocean Bakery',
        }),
      ],
    );
  });
  test('multiple printed numbers never establish one invoice', () => {
    review(
      [primary(), primary('INV-222', 'Orchard Market', 2)],
      [invoice(), invoice({ id: 2, invoiceNo: 'INV-222' })],
    );
  });
  test('rejects conflicting customers across pages', () => {
    review([primary(), primary('INV-00017/A', 'Ocean Bakery', 2)], [invoice()]);
  });
  test('distinctive unique shipping address can corroborate an exact number', () => {
    expect(
      matchSlip(
        [
          page([
            'PACKING SLIP',
            'Invoice No: INV-00017/A',
            'Ship to: 18 Apple Road Albany NY 12201',
          ]),
        ],
        [invoice()],
      ).verified,
    ).toBe(true);
  });
  test('a shared address does not block a unique invoice number', () => {
    const p = page([
      'PACKING SLIP',
      'Invoice No: INV-00017/A',
      'Ship to: 18 Apple Road Albany NY 12201',
    ]);
    expect(
      matchSlip(
        [p],
        [
          invoice(),
          invoice({
            id: 2,
            customerId: 20,
            invoiceNo: 'INV-222',
            customerName: 'Ocean Bakery',
          }),
        ],
      ),
    ).toMatchObject({ verified: true, invoiceId: 1 });
  });
  test('low confidence identity does not authorize linking', () => {
    review([
      page(
        ['PACKING SLIP', 'Invoice No: INV-00017/A', 'Customer: Orchard Market'],
        1,
        0.5,
      ),
    ]);
    const p = primary();
    p.lines[1].confidence = 0.5;
    review([p]);
  });
  test.each(['INVOICE', 'PURCHASE ORDER', 'DELIVERY RECEIPT'])(
    'does not attach unrelated %s documents',
    (title) => {
      review([
        page([title, 'Invoice No: INV-00017/A', 'Customer: Orchard Market']),
      ]);
    },
  );
  test('invoice title conflicts with packing slip title', () => {
    review([
      page([
        'PACKING SLIP',
        'INVOICE',
        'Invoice No: INV-00017/A',
        'Customer: Orchard Market',
      ]),
    ]);
  });
  test('bounds review candidates and keeps auditable exclusions', () => {
    const result = review(
      [page(['PACKING SLIP', 'Customer: Orchard Market'])],
      Array.from({ length: 14 }, (_, i) =>
        invoice({ id: i + 1, invoiceNo: `INV-${i}` }),
      ),
    );
    expect(result.candidates.length).toBeLessThanOrEqual(10);
    expect(result.candidates.every((c) => c.reasons.length > 0)).toBe(true);
  });
});

describe('fallback verification', () => {
  test('unique PO, customer, address and equivalent partial quantities establish reference route', () => {
    expect(matchSlip([fallback()], [invoice()])).toMatchObject({
      invoiceId: 1,
      verified: true,
      route: 'reference',
    });
  });
  test('unknown printed number may use independently verified reference route', () => {
    expect(
      matchSlip([fallback(['Invoice No: MISSING-98'])], [invoice()]).route,
    ).toBe('reference');
  });
  test('exact distinctive tracking reference also establishes reference route', () => {
    const p = fallback();
    p.lines[3].text = 'Tracking: TRACK-887712';
    expect(
      matchSlip([p], [invoice({ referenceNo: '', trackingNo: 'TRACK-887712' })])
        .route,
    ).toBe('reference');
  });
  test('reused PO cannot be rescued by quantities or delivery date', () => {
    review(
      [fallback(['Delivery date: 2026-11-12', 'PEAR-GRN 4 case'])],
      [
        invoice(),
        invoice({
          id: 2,
          invoiceNo: 'INV-222',
          entries: [
            {
              code: 'OTHER',
              name: 'Other',
              description: '',
              quantity: 5,
              unit: 'case',
            },
          ],
        }),
      ],
    );
  });
  test('requires identity, address, distinctive reference and line evidence', () => {
    for (const index of [1, 2, 3, 4]) {
      const p = fallback();
      p.lines.splice(index, 1);
      review([p]);
    }
    review([fallback()], [invoice({ referenceNo: 'PO' })]);
  });
  test.each([
    'APL-RED 13 case',
    'APL-RED 6 piece',
    'APL-RED 6',
    'APL-RED six case',
    'APL-RED 0 case',
    'Unknown item 6 case',
  ])('rejects unsafe partial delivery line: %s', (line) => {
    const p = fallback();
    p.lines[4].text = line;
    review([p]);
  });
  test('matches explicit item, quantity, unit table columns spatially', () => {
    const p = fallback();
    p.lines[4].text = 'Item';
    p.lines.push(
      { ...p.lines[4], text: 'Quantity', x: 0.6, width: 0.15 },
      { ...p.lines[4], text: 'Unit', x: 0.8, width: 0.1 },
      { ...p.lines[4], text: 'APL-RED', y: 0.32, width: 0.3 },
      { ...p.lines[4], text: '6', x: 0.6, y: 0.32, width: 0.1 },
      { ...p.lines[4], text: 'case', x: 0.8, y: 0.32, width: 0.1 },
    );
    expect(matchSlip([p], [invoice()]).route).toBe('reference');
  });
  test('low-confidence quantity cannot verify fallback', () => {
    const p = fallback();
    p.lines[4].confidence = 0.5;
    review([p]);
  });
  const contents = () =>
    page([
      'PACKING SLIP',
      'Customer: Orchard Market',
      'Ship to: 18 Apple Road Albany NY 12201',
      'Delivery date: 2026-11-12',
      'APL-RED 12 case',
      'PEAR-GRN 4 case',
    ]);
  test('complete distinct multi-item quantities plus explicit same delivery date establish contents route', () => {
    expect(matchSlip([contents()], [invoice()])).toMatchObject({
      invoiceId: 1,
      verified: true,
      route: 'contents',
    });
  });
  test('identical orders on same date require review', () => {
    review([contents()], [invoice(), invoice({ id: 2, invoiceNo: 'INV-222' })]);
  });
  test('contents route cannot accept partial, single-item or invoice-date proximity', () => {
    const partial = contents();
    partial.lines[4].text = 'APL-RED 6 case';
    review([partial]);
    const single = contents();
    single.lines.pop();
    review([single], [invoice({ entries: [invoice().entries[0]] })]);
    const wrongDate = contents();
    wrongDate.lines[3].text = 'Invoice date: 2026-11-12';
    review([wrongDate]);
  });
  test('conflicting date or address blocks fallback', () => {
    review([fallback(['Delivery date: 2026-11-13'])]);
    const p = fallback();
    p.lines[2].text = 'Ship to: 19 Apple Road Albany NY 12201';
    review([p]);
  });
  test('unknown or conflicting extra items prevent fallback', () => {
    review([fallback(['MYSTERY 4 case'])]);
    review([fallback(['MYSTERY 4 box'])]);
    review([fallback(['PEAR-GRN 99 case'])]);
  });
  test('changed stored line and reference evidence revokes fallback', () => {
    review(
      [fallback()],
      [invoice({ entries: [{ ...invoice().entries[0], quantity: 2 }] })],
    );
    review([fallback()], [invoice({ referenceNo: 'PO-NEW' })]);
  });
});

describe('accountable conservative page grouping', () => {
  test('groups verified numbered continuation and preserves source page order', () => {
    const one = primary();
    one.lines.push({ ...one.lines[0], y: 0.8, text: 'Page 1 of 2' });
    const two = primary('INV-00017/A', 'Orchard Market', 2);
    two.lines.push({ ...two.lines[0], y: 0.8, text: 'Page 2 of 2' });
    expect(analyzePages([two, one], [invoice()]).map((p) => p.pages)).toEqual([
      [1, 2],
    ]);
  });
  test('accepts explicit aligned continuation with matching number without repeated customer', () => {
    const one = primary();
    one.lines.push({ ...one.lines[0], y: 0.8, text: 'Page 1 of 2' });
    const two = page(
      ['PACKING SLIP - CONTINUED', 'Invoice No: INV-00017/A', 'Page 2 of 2'],
      2,
    );
    expect(analyzePages([one, two], [invoice()])).toMatchObject([
      { pages: [1, 2], result: { verified: true, invoiceId: 1 } },
    ]);
  });
  test('does not join repeated complete single page slips for same invoice', () => {
    expect(
      analyzePages(
        [primary(), primary('INV-00017/A', 'Orchard Market', 2)],
        [invoice()],
      ).map((p) => p.pages),
    ).toEqual([[1], [2]]);
  });
  test('page 1 restarts and mixed customers stay separate', () => {
    const first = primary();
    first.lines.push({ ...first.lines[0], y: 0.8, text: 'Page 1 of 1' });
    const repeat = primary('INV-00017/A', 'Orchard Market', 2);
    repeat.lines.push({ ...repeat.lines[0], y: 0.8, text: 'Page 1 of 1' });
    expect(
      analyzePages([first, repeat], [invoice()]).map((p) => p.pages),
    ).toEqual([[1], [2]]);
    const other = invoice({
      id: 2,
      invoiceNo: 'INV-222',
      customerId: 20,
      customerName: 'Ocean Bakery',
    });
    expect(
      analyzePages(
        [primary(), primary('INV-222', 'Ocean Bakery', 2)],
        [invoice(), other],
      ).map((p) => p.pages),
    ).toEqual([[1], [2]]);
  });
  test('unreadable, blank and ambiguous continuation pages remain review once each', () => {
    const result = analyzePages(
      [
        primary(),
        page([], 2),
        page(['Continued', 'Page 2 of 2'], 3),
        page(['???'], 4, 0.2),
      ],
      [invoice()],
    );
    expect(result.map((p) => p.pages)).toEqual([[1], [2], [3], [4]]);
    expect(result.slice(1).every((p) => !p.result.verified)).toBe(true);
  });
  test('unidentified continuation never chooses between two possible slips', () => {
    const one = primary();
    one.lines.push({ ...one.lines[0], y: 0.8, text: 'Page 1 of 2' });
    const other = primary('INV-00017/A', 'Orchard Market', 2);
    other.lines.push({ ...other.lines[0], y: 0.8, text: 'Page 1 of 2' });
    const tail = page(['PACKING SLIP CONTINUED', 'Page 2 of 2'], 3);
    const result = analyzePages([one, other, tail], [invoice()]);
    expect(result.map((p) => p.pages)).toEqual([[1], [2], [3]]);
    expect(result[2].result.verified).toBe(false);
  });
  test('conflicting continuation cannot join a verified head', () => {
    const one = primary();
    one.lines.push({ ...one.lines[0], y: 0.8, text: 'Page 1 of 2' });
    const two = primary('INV-00017/A', 'Ocean Bakery', 2);
    two.lines.push({ ...two.lines[0], y: 0.8, text: 'Page 2 of 2' });
    expect(analyzePages([one, two], [invoice()]).map((p) => p.pages)).toEqual([
      [1],
      [2],
    ]);
  });
});

describe('adversarial evidence and boundary conflicts', () => {
  test('uncertain extra identity text does not block a confident number and customer', () => {
    const p = primary();
    p.lines.push({
      ...p.lines[0],
      y: 0.5,
      text: 'Customer: Ocean Bakery',
      confidence: 0.5,
    });
    expect(matchSlip([p], [invoice()]).verified).toBe(true);
  });
  test('a different recipient on ship-to is a customer conflict', () => {
    review([
      page([
        'PACKING SLIP',
        'Invoice No: INV-00017/A',
        'Customer: Orchard Market',
        'Ship to: Ocean Bakery',
      ]),
    ]);
  });
  test('a conflicting billed recipient blocks linking even without a tenant candidate for that recipient', () => {
    const slip = page([
      'PACKING SLIP',
      'Invoice No: INV-00017/A',
      'Billed To',
      'Ocean Bakery',
      '10 Billing Lane',
      'Ship To: 18 Apple Road Albany NY 12201',
    ]);
    const result = review([slip]);
    expect(result.candidates[0].reasons).toContain('Customer conflicts.');
  });
  test('billing blocks with only a street address or PO box leave delivery corroboration available', () => {
    for (const billingAddress of ['10 Billing Lane', 'P.O. Box 827']) {
      const slip = page([
        'PACKING SLIP',
        'Invoice No: INV-00017/A',
        'Billed To',
        billingAddress,
        'Albany NY 12201',
        'Ship To: 18 Apple Road Albany NY 12201',
      ]);
      expect(matchSlip([slip], [invoice()])).toMatchObject({
        verified: true,
        invoiceId: 1,
        route: 'invoice-number',
      });
    }
  });
  test('confident contradictory products or quantities block even an exact number', () => {
    review([
      page([
        'PACKING SLIP',
        'Invoice No: INV-00017/A',
        'Customer: Orchard Market',
        'APL-RED 50 case',
      ]),
    ]);
    review([
      page([
        'PACKING SLIP',
        'Invoice No: INV-00017/A',
        'Customer: Orchard Market',
        'BANANA 4 case',
      ]),
    ]);
  });
  test('unrecognized item rows cannot disappear from fallback verification', () => {
    review([fallback(['MYSTERY unreadable case'])]);
    review([fallback(['PEAR-GRN ??? case'])]);
  });
  test('ambiguous invoice item identities cannot establish quantity verification', () => {
    review(
      [fallback()],
      [
        invoice({
          entries: [
            invoice().entries[0],
            { ...invoice().entries[0], quantity: 3 },
          ],
        }),
      ],
    );
  });
  test('a code is not repaired or matched by punctuation-insensitive fuzzy text', () => {
    const p = fallback();
    p.lines[4].text = 'APLRED 6 case';
    review([p]);
  });
  test('unmatched explicit continued page needs boundary review even with verified identity', () => {
    const tail = primary();
    tail.lines[0].text = 'PACKING SLIP CONTINUED';
    expect(analyzePages([tail], [invoice()])[0].result.verified).toBe(false);
  });
  test('duplicate or low-confidence page numbering never makes an apparently complete single page', () => {
    for (const confidence of [0.5, 0.99]) {
      const p = primary();
      p.lines.push({ ...p.lines[0], y: 0.7, text: 'Page 1 of 2', confidence });
      if (confidence === 0.99)
        p.lines.push({
          ...p.lines[0],
          y: 0.8,
          text: 'Page 2 of 3',
          confidence,
        });
      expect(analyzePages([p], [invoice()])[0].result.verified).toBe(false);
    }
  });
  test.each([
    'Page I of 2',
    'Page ? / 2',
    'Page 1 0f 2',
    'Page 1 of 1.5',
    'Page 2',
    'Page 1 of 1 Page I of 2',
  ])('keeps recognizable but malformed pagination in review: %s', (text) => {
    const slip = primary();
    slip.lines.push({ ...slip.lines[0], y: 0.8, text });
    expect(review([slip]).reasons.join(' ')).toContain('Page sequence');
    expect(analyzePages([slip], [invoice()])).toMatchObject([
      { pages: [1], result: { verified: false, route: 'review' } },
    ]);
  });
  test('two tails with the same printed page number cannot be arbitrarily assigned', () => {
    const one = primary();
    one.lines.push({ ...one.lines[0], y: 0.8, text: 'Page 1 of 2' });
    const two = primary('INV-00017/A', 'Orchard Market', 2);
    two.lines.push({ ...two.lines[0], y: 0.8, text: 'Page 2 of 2' });
    const three = primary('INV-00017/A', 'Orchard Market', 3);
    three.lines.push({ ...three.lines[0], y: 0.8, text: 'Page 2 of 2' });
    expect(
      analyzePages([one, two, three], [invoice()]).every(
        (p) => !p.result.verified,
      ),
    ).toBe(true);
  });
  test('each input page remains represented once in a shuffled mixed batch', () => {
    const pages = [
      page([], 8),
      primary('INV-00017/A', 'Orchard Market', 2),
      page(['Invoice'], 5),
      primary(),
      page(['???'], 4, 0.1),
    ];
    expect(
      analyzePages(pages, [invoice()]).flatMap((proposal) => proposal.pages),
    ).toEqual([1, 2, 4, 5, 8]);
  });
});

describe('Bigcapital template layouts', () => {
  const spatial = (fields: [string, number, number, number][]) => ({
    page: 1,
    lines: fields
      .map(([text, x, y, width]) => ({
        text,
        x,
        y,
        width,
        height: 0.014,
        confidence: 0.99,
      }))
      .reverse(),
  });

  test('reads the split invoice number and multi-line Ship To block among separate columns', () => {
    const slip = spatial([
      ['Packing Slip', 0.06, 0.04, 0.19],
      ['Billed To', 0.06, 0.16, 0.07],
      ['Ship To', 0.35, 0.16, 0.05],
      ['Invoice number', 0.67, 0.16, 0.1],
      ['INV-00017/A', 0.79, 0.16, 0.11],
      ['Accounts Payable', 0.06, 0.18, 0.14],
      ['Orchard Market', 0.35, 0.18, 0.1],
      ['Date', 0.73, 0.18, 0.04],
      ['11/10/2026', 0.79, 0.18, 0.08],
      ['10 Billing Lane', 0.06, 0.2, 0.13],
      ['18 Apple Road', 0.35, 0.2, 0.1],
      ['Albany, NY 12201', 0.35, 0.22, 0.11],
      ['Item', 0.06, 0.3, 0.04],
      ['Quantity', 0.76, 0.3, 0.09],
      ['Red apples', 0.06, 0.33, 0.08],
      ['6', 0.78, 0.33, 0.01],
    ]);
    expect(matchSlip([slip], [invoice()])).toMatchObject({
      verified: true,
      invoiceId: 1,
      route: 'invoice-number',
    });
  });

  test('does not use a different column to corroborate a customer or discard a wrong printed number', () => {
    const slip = spatial([
      ['Packing Slip', 0.06, 0.04, 0.19],
      ['Customer: Orchard Market', 0.06, 0.09, 0.21],
      ['Ship To: 18 Apple Road Albany NY 12201', 0.06, 0.13, 0.33],
      ['Customer PO: PO-82719', 0.06, 0.18, 0.17],
      ['Invoice number', 0.67, 0.2, 0.1],
      ['INV-222', 0.79, 0.2, 0.06],
      ['APL-RED', 0.06, 0.26, 0.08],
      ['6 case', 0.76, 0.26, 0.09],
    ]);
    expect(matchSlip([slip], [invoice()]).route).toBe('reference');
    const result = review(
      [slip],
      [
        invoice(),
        invoice({
          id: 2,
          invoiceNo: 'INV-222',
          customerId: 20,
          customerName: 'Ocean Bakery',
        }),
      ],
    );
    expect(result.reasons.join(' ')).toContain('fallback is blocked');
  });

  test('reads the template reference field and a US-formatted explicit delivery date', () => {
    const slip = fallback();
    slip.lines[3].text = 'Customer PO / reference: PO-82719';
    expect(matchSlip([slip], [invoice()]).route).toBe('reference');
    slip.lines[3].text = 'Ship date: 11/12/2026';
    slip.lines[4].text = 'APL-RED 12 case';
    slip.lines.push({ ...slip.lines[4], y: 0.36, text: 'PEAR-GRN 4 case' });
    expect(matchSlip([slip], [invoice()]).route).toBe('contents');
  });

  test('quantity-only template rows cannot prove fallback when no unit is printed', () => {
    const slip = fallback();
    slip.lines[4].text = 'APL-RED 6';
    review([slip]);
    slip.lines.push({
      ...slip.lines[4],
      y: 0.36,
      text: 'Invoice number INV-00017/A',
    });
    expect(matchSlip([slip], [invoice()]).route).toBe('invoice-number');
  });

  test('a repeated packing slip title in footer prose cannot classify an invoice', () => {
    review([
      page([
        'INVOICE # INV-00017/A',
        'Customer: Orchard Market',
        'Please include this packing slip with your return.',
      ]),
    ]);
  });

  test('direct verification requires complete pagination and rejects multiple complete slips', () => {
    review([
      page([
        'PACKING SLIP CONTINUED',
        'Invoice No: INV-00017/A',
        'Customer: Orchard Market',
      ]),
    ]);
    review([
      page([
        'PACKING SLIP',
        'Invoice No: INV-00017/A',
        'Customer: Orchard Market',
        'Page 1 of 2',
      ]),
    ]);
    review([primary(), primary('INV-00017/A', 'Orchard Market', 2)]);
  });

  test('recognizes the standard template with a billing name, invoice-specific shipping snapshot and printed month', () => {
    const slip = spatial([
      ['Packing Slip', 0.04, 0.032, 0.198],
      ['Customer PO / reference', 0.037, 0.116, 0.162],
      ['PO-82719', 0.216, 0.116, 0.113],
      ['Shipping date 12 Nov 2026', 0.037, 0.157, 0.24],
      ['Tracking no.', 0.037, 0.178, 0.079],
      ['TRACK-887712', 0.199, 0.178, 0.142],
      ['Invoice number', 0.038, 0.199, 0.099],
      ['INV-00017/A', 0.2, 0.199, 0.067],
      ['Date of Issue 10 Nov 2026', 0.038, 0.22, 0.24],
      ['Billed To', 0.511, 0.273, 0.059],
      ['Orchard Market', 0.51, 0.293, 0.153],
      ['Ship To', 0.668, 0.356, 0.052],
      ['RECEIVING DESK', 0.668, 0.377, 0.16],
      ['18 Apple Road Albany NY 12201', 0.668, 0.397, 0.19],
      ['Item', 0.038, 0.425, 0.026],
      ['Qty', 0.941, 0.424, 0.022],
      ['Red apples', 0.038, 0.456, 0.173],
      ['0.50', 0.935, 0.457, 0.027],
    ]);
    const candidate = invoice({
      shippingAddress: 'RECEIVING DESK\n18 Apple Road Albany NY 12201',
      trackingNo: 'TRACK-887712',
    });
    const result = matchSlip([slip], [candidate]);
    expect(result).toMatchObject({
      verified: true,
      invoiceId: 1,
      route: 'invoice-number',
    });
    expect(result.reasons).toContain('Explicit delivery date matched.');
  });

  test('rejects an explicitly labeled different customer in split OCR cells', () => {
    const slip = spatial([
      ['Packing Slip', 0.04, 0.032, 0.198],
      ['Invoice number', 0.038, 0.199, 0.099],
      ['INV-00017/A', 0.2, 0.199, 0.067],
      ['Customer name', 0.038, 0.24, 0.1],
      ['Ocean Bakery', 0.2, 0.24, 0.09],
      ['Ship To: 18 Apple Road Albany NY 12201', 0.04, 0.3, 0.3],
    ]);
    review([slip]);
  });

  test('direct verification requires the same confident labeled invoice number on every continuation', () => {
    const one = page([
      'PACKING SLIP',
      'Invoice No: INV-00017/A',
      'Customer: Orchard Market',
      'Page 1 of 2',
    ]);
    review([one, page(['PACKING SLIP CONTINUED', 'Page 2 of 2'], 2)]);
    const tail = page(
      ['PACKING SLIP CONTINUED', 'Invoice No: INV-00017/A', 'Page 2 of 2'],
      2,
    );
    tail.lines[1].confidence = 0.5;
    review([one, tail]);
  });
});

describe('printed packing-slip recipient blocks', () => {
  const printed = (
    options: {
      wrongCustomer?: boolean;
      reference?: boolean;
      uncertainAddress?: boolean;
    } = {},
  ): ScanPage => ({
    page: 3,
    lines: [
      ['Packing Slip', 0.08, 0.174, 0.99],
      ['BILL TO', 0.085, 0.215, 0.99],
      ['SHIP TO', 0.348, 0.213, 0.99],
      [
        options.reference ? 'PO: PO-82719' : 'INVOICE # 3277',
        0.664,
        0.213,
        0.99,
      ],
      ['Mr. Alex Smith', 0.085, 0.235, 0.98],
      ['Mr. Alex Smith', 0.345, 0.233, 0.98],
      [
        options.wrongCustomer ? 'Ocean Bakery' : 'Orchard Market',
        0.085,
        0.25,
        0.98,
      ],
      ['Orchard Market', 0.35, 0.248, 0.98],
      ['18 Apple Road', 0.345, 0.265, options.uncertainAddress ? 0.44 : 0.98],
      ['Albany NY 12201 USA', 0.345, 0.282, 0.98],
      ['DESCRIPTION', 0.373, 0.429, 0.98],
      ['QTY', 0.872, 0.429, 0.98],
      ['APL-RED 6 case', 0.088, 0.453, 0.98],
    ].map(([text, x, y, confidence]) => ({
      text: String(text),
      x: Number(x),
      y: Number(y),
      confidence: Number(confidence),
      width: 0.17,
      height: 0.014,
    })),
  });
  const target = invoice({
    invoiceNo: '3277',
    shippingAddress: '18 Apple Road Albany NY 12201 USA',
  });

  test('reads the account below the named contact in both columns', () => {
    expect(matchSlip([printed()], [target]).route).toBe('invoice-number');
  });
  test('uses the same recipient extraction for a fully corroborated secondary reference', () => {
    expect(matchSlip([printed({ reference: true })], [target]).route).toBe(
      'reference',
    );
  });
  test('does not treat a different billed account as the contact', () => {
    expect(
      matchSlip([printed({ wrongCustomer: true })], [target]).verified,
    ).toBe(false);
  });
  test('recognizes company evidence even when an address detail cannot be read', () => {
    const result = matchSlip([printed({ uncertainAddress: true })], [target]);
    expect(result.candidates[0].reasons).toContain(
      'Customer matched: Orchard Market.',
    );
    expect(result.verified).toBe(true);
  });
  test('shows a readable but low-confidence invoice number ahead of unrelated candidates for review', () => {
    const p = printed();
    p.lines.find((line) => line.text === 'INVOICE # 3277').confidence = 0.72;
    const alternatives = Array.from({ length: 12 }, (_, i) =>
      invoice({
        id: i + 10,
        customerId: i + 10,
        invoiceNo: String(i + 100),
        customerName: 'Other Customer ' + i,
        shippingAddress: '',
        entries: [],
      }),
    );
    const result = matchSlip([p], [...alternatives, { ...target, id: 100 }]);
    expect(result.verified).toBe(false);
    expect(result.candidates[0].invoiceNo).toBe('3277');
  });
  test('compares the printed item and quantity columns without inventing units', () => {
    const p = printed({ reference: true });
    p.lines = p.lines.filter((line) => line.text !== 'APL-RED 6 case');
    p.lines.push(
      {
        text: 'APL-RED',
        x: 0.08,
        y: 0.46,
        width: 0.1,
        height: 0.015,
        confidence: 0.99,
      },
      {
        text: 'Printed product description',
        x: 0.37,
        y: 0.46,
        width: 0.25,
        height: 0.015,
        confidence: 0.99,
      },
      {
        text: '12',
        x: 0.88,
        y: 0.46,
        width: 0.02,
        height: 0.015,
        confidence: 0.99,
      },
    );
    const result = matchSlip([p], [target]);
    expect(result.verified).toBe(false);
    expect(result.candidates[0].reasons.join(' ')).toContain(
      'Printed item and quantity matched',
    );
    p.lines[p.lines.length - 1].text = '12 case';
    expect(matchSlip([p], [target]).route).toBe('reference');
  });

  test('accepts an exact invoice when both recipient blocks and the whole delivery address agree', () => {
    const p = printed();
    p.lines.find((line) => line.text === 'SHIP TO').confidence = 0.895;
    p.lines.find((line) => line.x === 0.085 && line.y === 0.25).confidence =
      0.898;
    p.lines.find((line) => line.text === '18 Apple Road').confidence = 0.863;
    expect(matchSlip([p], [target]).route).toBe('invoice-number');

    const noNumber = {
      ...p,
      lines: p.lines.map((line) => ({
        ...line,
        text: line.text === 'INVOICE # 3277' ? 'PO: PO-82719' : line.text,
      })),
    };
    expect(matchSlip([noNumber], [target]).verified).toBe(false);

    const street = p.lines.find((line) => line.text === '18 Apple Road');
    street.text = '19 Apple Road';
    street.confidence = 0.99;
    expect(matchSlip([p], [target]).verified).toBe(false);
    street.text = '18 Apple Road';
    street.confidence = 0.82;
    expect(matchSlip([p], [target]).verified).toBe(true);
  });
});

describe('corroboration from side-by-side printed addresses', () => {
  const target = invoice({
    invoiceNo: '3282',
    customerName: 'Orchard Market East',
    shippingAddress: '18 Apple Road\nAlbany\nNY\n12201\nUSA',
    invoiceDate: '2026-10-28',
  });
  const mirrored = (title = 0.92, number = 0.91): ScanPage => ({
    page: 1,
    lines: [
      ['Packing Slip', 0.1, 0.17, title],
      ['BILL TO', 0.1, 0.22, 0.78],
      ['SHIP TO', 0.37, 0.22, 0.86],
      ['INVOICE # 3282', 0.68, 0.22, number],
      ['DATE 10/28/2026', 0.72, 0.239, 0.92],
      ...[0.1, 0.37].flatMap((x) => [
        ['Alex Smith', x, 0.24, 0.94],
        ['Orchard Market -', x, 0.26, 0.93],
        ['East', x, 0.277, 0.92],
        ['18 Apple Road', x, 0.296, 0.92],
        ['Albany NY 12201 USA', x, 0.316, 0.91],
      ]),
    ].map(([text, x, y, confidence]) => ({
      text: String(text),
      x: Number(x),
      y: Number(y),
      confidence: Number(confidence),
      width: 0.15,
      height: 0.012,
    })),
  });

  test('recognizes a repeated account that wraps across lines after a contact', () => {
    expect(matchSlip([mirrored()], [target]).route).toBe('invoice-number');
  });

  test('uses a unique printed date to corroborate a borderline invoice number', () => {
    const page = mirrored(0.91, 0.899);
    expect(matchSlip([page], [target]).route).toBe('invoice-number');
    review([page], [target, { ...target, id: 20, invoiceNo: '3291' }]);
    review([page], [{ ...target, invoiceDate: '2026-10-29' }]);
  });

  test('corroborates a borderline packing slip title only with a strong number', () => {
    expect(matchSlip([mirrored(0.897)], [target]).route).toBe('invoice-number');
    review([mirrored(0.897, 0.899)], [target]);
    const page = mirrored(0.897);
    page.lines.push({
      ...page.lines[0],
      y: 0.195,
      text: 'Tax Invoice',
      confidence: 0.99,
    });
    review([page], [target]);
  });

  test('allows unreadable recipient details but reviews clear conflicts', () => {
    const page = mirrored();
    const city = page.lines.find(
      (line) => line.x === 0.37 && line.text.includes('12201'),
    );
    city.text = 'Albany NY 12201 U<.A';
    city.confidence = 0.036;
    expect(matchSlip([page], [target]).verified).toBe(true);
    city.confidence = 0.92;
    for (const text of ['Albany NY 12202 USA', 'Albany NY 12202']) {
      city.text = text;
      review([page], [target]);
    }
    city.text = 'Albany NY 12201';
    expect(matchSlip([page], [target]).verified).toBe(true);
    city.text = 'Albany NY 12201 USA';
    const conflicting = {
      ...page.lines[2],
      text: 'Customer: Ocean Bakery',
      y: 0.35,
      confidence: 0.96,
    };
    page.lines.push(conflicting);
    review([page], [target]);
  });
  test('does not attach a borderline first page by itself when a continuation is present', () => {
    const head = mirrored(0.897);
    const tail = page(['Packing Slip Continued', 'Invoice # 3282'], 2);
    const proposals = analyzePages([head, tail], [target]);
    expect(proposals.map((p) => p.pages)).toEqual([[1], [2]]);
    expect(proposals.every((p) => !p.result.verified)).toBe(true);
  });
  test('lets a conflicting explicit invoice date veto the borderline number', () => {
    const scan = mirrored(0.91, 0.899);
    scan.lines.push({
      ...scan.lines[0],
      x: 0.62,
      y: 0.31,
      text: 'INVOICE DATE 10/27/2026',
      confidence: 0.99,
    });
    review([scan], [target]);
  });

  test('cannot move words from the street line into the customer name', () => {
    const scan = mirrored(0.91, 0.899);
    scan.lines = scan.lines.filter(
      (line) => line.text !== 'East' && line.text !== 'Alex Smith',
    );
    scan.lines.find((line) => line.text === 'Orchard Market -').text =
      'Orchard Market';
    scan.lines
      .filter((line) => line.text === 'Orchard Market -')
      .forEach((line) => (line.text = 'Orchard Market'));
    scan.lines
      .filter((line) => line.text === '18 Apple Road')
      .forEach((line) => (line.text = 'Highway 7 East Road'));
    review(
      [scan],
      [
        {
          ...target,
          customerName: 'Orchard Market Highway',
          shippingAddress: '7 East Road Albany NY 12201 USA',
        },
        {
          ...target,
          id: 2,
          customerId: 11,
          invoiceNo: '3283',
          customerName: 'Orchard Market',
          shippingAddress: 'Highway 7 East Road Albany NY 12201 USA',
        },
      ],
    );
  });
});

describe('invoice-number OCR confidence', () => {
  test('reports the actual number reading without mixing in customer confidence', () => {
    const scan = primary();
    scan.lines[1].confidence = 0.934;
    scan.lines[2].confidence = 0.3;
    expect(matchSlip([scan], [invoice()])).toMatchObject({
      verified: true,
      invoiceNumberConfidence: 0.934,
    });
  });
  test('uses the weaker reading when number label and value are separate', () => {
    const scan = page(['PACKING SLIP', 'Invoice No:', 'INV-00017/A']);
    scan.lines[1].confidence = 0.98;
    scan.lines[2].confidence = 0.923;
    expect(matchSlip([scan], [invoice()])).toMatchObject({
      verified: true,
      invoiceNumberConfidence: 0.923,
    });
  });
  test('uses the weakest invoice reading across complete continuation pages', () => {
    const one = page([
      'PACKING SLIP',
      'Invoice No: INV-00017/A',
      'Page 1 of 2',
    ]);
    const two = page(
      ['PACKING SLIP CONTINUED', 'Invoice No: INV-00017/A', 'Page 2 of 2'],
      2,
    );
    one.lines[1].confidence = 0.98;
    two.lines[1].confidence = 0.91;
    expect(analyzePages([one, two], [invoice()])).toMatchObject([
      {
        pages: [1, 2],
        result: { verified: true, invoiceNumberConfidence: 0.91 },
      },
    ]);
  });
  test('keeps the real low reading on a slip that still needs review', () => {
    const scan = primary();
    scan.lines[1].confidence = 0.45;
    expect(matchSlip([scan], [invoice()])).toMatchObject({
      verified: false,
      invoiceNumberConfidence: 0.45,
    });
  });
  test('a clear OCR reading never overrides a conflicting customer', () => {
    expect(
      matchSlip([primary('INV-00017/A', 'Ocean Bakery')], [invoice()]),
    ).toMatchObject({ verified: false, invoiceNumberConfidence: 0.99 });
  });
  test('does not invent a number confidence when matching by other evidence', () => {
    expect(
      matchSlip([fallback()], [invoice()]).invoiceNumberConfidence,
    ).toBeUndefined();
  });
  test('does not invent a reading for an empty invoice label', () => {
    expect(
      matchSlip([page(['PACKING SLIP', 'Invoice No:'])], [invoice()])
        .invoiceNumberConfidence,
    ).toBeUndefined();
  });
});

describe('packing-slip parser regressions', () => {
  const target = invoice({ referenceNo: '', shippingDate: '' });
  const block = (numberConfidence = 0.99): ScanPage => ({
    page: 1,
    lines: [
      ['PACKING SLIP', 0.05, 0.03, 0.99],
      ['Invoice No: INV-00017/A', 0.65, 0.1, numberConfidence],
      ['SHIP TO', 0.35, 0.1, 0.99],
      ['Alex Smith', 0.35, 0.14, 0.99],
      ['Orchard Market', 0.35, 0.18, 0.99],
      ['18 Apple Road', 0.35, 0.22, 0.99],
      ['Albany NY 12201', 0.35, 0.26, 0.99],
    ].map(([text, x, y, confidence]) => ({
      text: String(text),
      x: Number(x),
      y: Number(y),
      confidence: Number(confidence),
      width: 0.18,
      height: 0.014,
    })),
  });
  test('recognizes a contact above the matching account and full address in one delivery block', () => {
    expect(matchSlip([block()], [target]).verified).toBe(true);
  });
  test.each(['19 Apple Road', 'Albany NY 12202'])(
    'keeps a real delivery conflict: %s',
    (text) => {
      const scan = block();
      scan.lines.find(
        (l) =>
          l.text ===
          (text.startsWith('19') ? '18 Apple Road' : 'Albany NY 12201'),
      ).text = text;
      review([scan], [target]);
    },
  );
  test('does not discard another known customer as a contact', () => {
    const scan = block();
    scan.lines.find((l) => l.text === 'Alex Smith').text = 'Ocean Bakery';
    review(
      [scan],
      [
        target,
        invoice({
          id: 2,
          customerId: 20,
          invoiceNo: 'OTHER',
          customerName: 'Ocean Bakery',
        }),
      ],
    );
  });
  test('uses a unique confidently read full address for a borderline exact invoice number', () => {
    const scan = block(0.897);
    scan.lines.find((l) => l.text === 'Alex Smith').text = 'Mr Alex Smith';
    scan.lines.find((l) => l.text === 'Orchard Market').confidence = 0.7;
    expect(matchSlip([scan], [target])).toMatchObject({
      verified: true,
      invoiceId: 1,
      route: 'invoice-number',
    });
    expect(matchSlip([scan], [target]).invoiceNumberConfidence).toBe(0.897);
  });
  test.each([
    'low number',
    'uncertain address',
    'partial address',
    'shared address',
    'conflicting customer',
  ])('reviews address backup with %s', (problem) => {
    const scan = block(0.897);
    scan.lines.find((l) => l.text === 'Alex Smith').text = 'Mr Alex Smith';
    scan.lines.find((l) => l.text === 'Orchard Market').confidence = 0.7;
    const candidates = [target];
    if (problem === 'low number')
      scan.lines.find((l) => l.text.startsWith('Invoice')).confidence = 0.87;
    if (problem === 'uncertain address')
      scan.lines.find((l) => l.text === '18 Apple Road').confidence = 0.89;
    if (problem === 'partial address')
      scan.lines = scan.lines.filter((l) => l.text !== 'Albany NY 12201');
    if (problem === 'shared address')
      candidates.push(
        invoice({
          id: 2,
          customerId: 20,
          invoiceNo: 'OTHER',
          customerName: 'Ocean Bakery',
        }),
      );
    if (problem === 'conflicting customer')
      scan.lines.push({
        ...scan.lines[0],
        text: 'Customer: Ocean Bakery',
        y: 0.35,
      });
    review([scan], candidates);
  });
  test.each([14, 15])(
    'reads the separate quantity column when its heading is missing: %s',
    (quantity) => {
      const scan = primary();
      const line = (text: string, x: number, y: number) => ({
        ...scan.lines[0],
        text,
        x,
        y,
        width: 0.15,
        height: 0.014,
      });
      scan.lines.push(
        line('DESCRIPTION', 0.35, 0.4),
        line('Tray 5-Comp', 0.08, 0.45),
        line('Tray 5 Comp 250cs', 0.35, 0.45),
        line(String(quantity), 0.88, 0.45),
      );
      const candidate = invoice({
        entries: [
          {
            code: 'TRAY',
            name: 'Tray 5-Comp',
            description: 'Tray 5 Comp 250cs',
            quantity: 14,
            unit: 'piece',
          },
        ],
      });
      expect(matchSlip([scan], [candidate]).verified).toBe(quantity === 14);
    },
  );
});

describe('explicit customer and address correction memory', () => {
  const target = invoice();
  const memory = {
    id: 5,
    kind: 'customer',
    observed: 'Orchard Markct',
    corrected: 'Orchard Market',
    customerId: target.customerId,
    customerName: target.customerName,
    shippingAddress: target.shippingAddress,
    sourceSlipId: 17,
  };
  const run = (
    scan = primary(target.invoiceNo, memory.observed),
    memories = [memory],
    candidates = [target],
  ) =>
    (matchSlip as any)([scan], candidates, {
      memories,
      knownCustomerNames: candidates.map((c) => c.customerName),
    });
  test('reuses a reviewed customer spelling with an independent exact invoice number', () => {
    const scan = primary(target.invoiceNo, memory.observed);
    expect(run(scan)).toMatchObject({
      verified: true,
      invoiceId: 1,
      correctionMemoryIds: [5],
      invoiceNumberConfidence: 0.99,
    });
    expect(scan.lines[2].text).toContain(memory.observed);
  });
  test('does not teach itself from an ordinary successful match', () => {
    expect(run(undefined, []).verified).toBe(false);
  });
  test.each([
    'changed customer',
    'changed address',
    'ambiguous',
    'known customer',
    'low number',
    'wrong number',
    'wrong street',
  ])('does not hide %s using memory', (scenario) => {
    const scan = primary(target.invoiceNo, memory.observed);
    let memories = [memory],
      candidates = [target];
    if (scenario === 'changed customer')
      candidates = [{ ...target, customerName: 'Orchard Market New' }];
    if (scenario === 'changed address')
      candidates = [
        { ...target, shippingAddress: '19 Apple Road Albany NY 12201' },
      ];
    if (scenario === 'ambiguous')
      memories = [memory, { ...memory, id: 6, customerId: 20 }];
    if (scenario === 'known customer')
      candidates.push(
        invoice({
          id: 20,
          customerId: 20,
          invoiceNo: 'OTHER',
          customerName: memory.observed,
        }),
      );
    if (scenario === 'low number') scan.lines[1].confidence = 0.7;
    if (scenario === 'wrong number')
      scan.lines[1].text = 'Invoice No: DIFFERENT';
    if (scenario === 'wrong street')
      scan.lines.push({
        ...scan.lines[0],
        text: 'Ship to: 90 Ocean Road',
        y: 0.7,
      });
    expect(run(scan, memories, candidates).verified).toBe(false);
  });
  test('remembers address wording without changing street or ZIP digits', () => {
    const scan = primary();
    scan.lines.push({
      ...scan.lines[0],
      text: 'Ship to: 18 Apple Rd Albany NY 12201',
      y: 0.7,
    });
    const correction = {
      ...memory,
      kind: 'address',
      observed: '18 Apple Rd Albany NY 12201',
      corrected: target.shippingAddress,
    };
    expect(run(scan, [correction])).toMatchObject({
      verified: true,
      correctionMemoryIds: [5],
    });
    expect(
      run(scan, [{ ...correction, observed: '19 Apple Rd Albany NY 12201' }])
        .verified,
    ).toBe(false);
  });
  test('never reuses an address correction with different digits', () => {
    const scan = primary();
    scan.lines.push({
      ...scan.lines[0],
      text: 'Ship to: 19 Apple Rd Albany NY 12201',
      y: 0.7,
    });
    expect(
      run(scan, [
        {
          ...memory,
          kind: 'address',
          observed: '19 Apple Rd Albany NY 12201',
          corrected: target.shippingAddress,
        },
      ]).verified,
    ).toBe(false);
  });
});

describe('specific packing-slip review explanations', () => {
  test('shows the printed and saved customer directly on a conflicting row', () => {
    const result = matchSlip(
      [primary('INV-00017/A', 'Ocean Bakery')],
      [invoice()],
    );
    expect(result.reasons.join(' ')).toContain('Ocean Bakery');
    expect(result.reasons.join(' ')).toContain('Orchard Market');
  });
  test('shows the actual address difference directly on the row', () => {
    const scan = primary();
    scan.lines.push({
      ...scan.lines[0],
      text: 'Ship to: 90 Ocean Road',
      y: 0.7,
    });
    const result = matchSlip([scan], [invoice()]);
    expect(result.reasons.join(' ')).toContain('90 Ocean Road');
    expect(result.reasons.join(' ')).toContain('18 Apple Road');
  });
  test('shows the actual number reading and threshold for a confidence hold', () => {
    const scan = primary();
    scan.lines[1].confidence = 0.897;
    expect(matchSlip([scan], [invoice()]).reasons.join(' ')).toMatch(
      /89\.7%.*90(?:\.0)?%/,
    );
  });
  test('compares excessive shipped quantity with the saved invoice line', () => {
    const scan = primary();
    scan.lines.push({ ...scan.lines[0], text: 'APL-RED 15 case', y: 0.7 });
    const result = matchSlip([scan], [invoice()]);
    expect(result.reasons.join(' ')).toMatch(/APL-RED.*15.*12/);
  });
  test('explains conflicting units without assuming a conversion', () => {
    const scan = primary();
    scan.lines.push({ ...scan.lines[0], text: 'APL-RED 2 piece', y: 0.7 });
    expect(matchSlip([scan], [invoice()]).reasons.join(' ')).toMatch(
      /piece.*case/,
    );
  });
  test('an arbitrary same-number street change cannot be remembered', () => {
    const target = invoice({ shippingAddress: '18 East Road Albany NY 12201' });
    const scan = primary();
    scan.lines.push({
      ...scan.lines[0],
      text: 'Ship to: 18 West Road Albany NY 12201',
      y: 0.7,
    });
    const memory = {
      id: 2,
      kind: 'address',
      observed: '18 West Road Albany NY 12201',
      corrected: target.shippingAddress,
      customerId: target.customerId,
      customerName: target.customerName,
      shippingAddress: target.shippingAddress,
      sourceSlipId: 1,
    };
    expect(
      (matchSlip as any)([scan], [target], {
        memories: [memory],
        knownCustomerNames: [],
      }).verified,
    ).toBe(false);
  });
});

test('a remembered customer alias cannot rewrite a city inside the delivery address', () => {
  const target = invoice({
    invoiceNo: '17',
    shippingAddress: '18 Apple Road Albany NY 12201',
  });
  const scan = page([
    'PACKING SLIP',
    'Invoice No: 17',
    'Ship to: Orchard Market',
    '18 Apple Road',
    'Buffalo NY',
    '12201',
  ]);
  const memory = {
    id: 7,
    kind: 'customer',
    observed: 'Buffalo NY',
    corrected: target.customerName,
    customerId: target.customerId,
    customerName: target.customerName,
    shippingAddress: target.shippingAddress,
    sourceSlipId: 1,
  };
  expect(
    matchSlip([scan], [target], {
      memories: [memory as any],
      knownCustomerNames: [],
    }).verified,
  ).toBe(false);
});

test('customer memory cannot enable fallback over a different printed invoice number', () => {
  const target = invoice();
  const scan = fallback(['Invoice No: WRONG']);
  scan.lines[1].text = 'Customer: Orchard Markct';
  const memory = {
    id: 1,
    kind: 'customer',
    observed: 'Orchard Markct',
    corrected: target.customerName,
    customerId: target.customerId,
    customerName: target.customerName,
    shippingAddress: target.shippingAddress,
    sourceSlipId: 1,
  };
  expect(
    matchSlip([scan], [target], {
      memories: [memory as any],
      knownCustomerNames: [],
    }).verified,
  ).toBe(false);
});
test('invoice date review shows the printed and saved dates', () => {
  const scan = primary();
  scan.lines.push({
    ...scan.lines[0],
    text: 'Invoice date: 2026-11-09',
    y: 0.7,
  });
  const reasons = matchSlip([scan], [invoice()]).reasons.join(' ');
  expect(reasons).toContain('2026-11-09');
  expect(reasons).toContain('2026-11-10');
});
