import { parseVendorInvoice, pjpMatches } from './vendorInvoiceParser';

const cell = (text: string, x: number, y: number, width = .035) =>
  ({ text, x, y, width, height: .01, confidence: 1 });

function invoice(number = '00001234') {
  return {
    page: 1,
    lines: [
      cell('Penn Jersey Paper Co.', .2, .08, .179),
      cell('DATE', .05, .2, .04),
      cell('INVOICE NO. ROUTE STOP', .75, .2, .2),
      cell('11-4-2026', .04, .23, .07),
      cell('SO-123 ' + number, .65, .23, .16),
      cell('PAYMENT DUE', .03, .32, .10),
      cell('12-4-2026', .04, .35, .07),
      cell('ITEM NO.', .025, .416), cell('DESCRIPTION', .23, .416),
      cell('UM DESC', .384, .416), cell('UM', .468, .416),
      cell('ORDERED', .529, .416), cell('SHIPPED', .616, .416),
      cell('UNIT PRICE', .78, .416), cell('EXTENDED', .883, .416),
      cell('035540', .031, .48), cell('Cups', .20, .48),
      cell('25/100', .39, .48), cell('CS', .468, .48),
      cell('8', .554, .48), cell('2', .632, .48),
      cell('$63.40', .777, .48), cell('$126.80', .877, .48),
      cell('Other product', .20, .52),
      cell('INP', .468, .52), cell('7', .554, .52),
      cell('$11.20', .777, .52), cell('$33.60', .877, .52),
      cell('MERCHANDISE TOTAL', .588, .73), cell('$160.40', .872, .73),
      cell('DELIVERY FEE', .649, .78), cell('$10.75', .897, .78),
      cell('TAXES', .712, .81), cell('$0.00', .903, .81),
      cell('INVOICE TOTAL', .641, .85), cell('$171.15', .872, .85),
    ],
  };
}

describe('vendor invoice extraction', () => {
  it('keeps leading zeroes, reads shipped rather than ordered, and identifies freight separately', () => {
    const scan = parseVendorInvoice([invoice()]);
    expect(scan).toMatchObject({
      vendorName: 'Penn Jersey Paper Co.',
      invoiceNumber: '00001234',
      billDate: '2026-11-04',
      dueDate: '2026-12-04',
      total: '171.15',
      shipping: '10.75',
      tax: '0.00',
    });
    expect(scan.lines).toHaveLength(2);
    expect(scan.lines[0]).toMatchObject({
      code: '035540', shipped: '2', unitPrice: '63.40', amount: '126.80',
      billingUnit: 'CS', pack: '25/100',
    });
    expect(scan.lines[1]).toMatchObject({
      code: '', shipped: '3', billingUnit: 'INP', attention: expect.stringMatching(/shipped.*calculated/i),
    });
  });

  it('preserves a conflicting shipped quantity for review rather than correcting it silently', () => {
    const page = invoice();
    page.lines.find((line) => line.text === '2')!.text = '4';
    expect(parseVendorInvoice([page]).lines[0]).toMatchObject({
      shipped: '4', attention: expect.stringContaining('does not match'),
    });
  });

  it('flags a page group carrying conflicting invoice numbers', () => {
    const scan = parseVendorInvoice([invoice(), { ...invoice('00005678'), page: 2 }]);
    expect(scan.invoiceNumber).toBe('');
    expect(scan.blocked).toBe(true);
    expect(scan.warnings.some((warning) => /multiple invoice numbers/i.test(warning))).toBe(true);
  });

  it('does not read the invoice number below continuation headers as a product price', () => {
    const page = invoice();
    page.lines.push(cell('2 of 3', .50, .446), cell('00001234', .864, .446));
    expect(parseVendorInvoice([page]).lines).toHaveLength(2);
  });

  it('recovers a wrapped vendor code and a missing shipped cell from the PDF text layer', () => {
    const page = invoice();
    const scan = parseVendorInvoice([{
      ...page,
      textLines: [
        cell('ABCD5', .035, .522), cell('678EFG', .035, .532), cell('H', .035, .542),
        cell('3', .634, .522),
      ],
    }]);
    expect(scan.lines[1]).toMatchObject({ code: 'ABCD5678EFGH', shipped: '3' });
    expect(scan.lines[1].attention).toMatch(/check.*original/i);
  });

  it('keeps a wrapped printed vendor code in one product row without a PDF text layer', () => {
    const page = invoice();
    page.lines = page.lines.filter(line => !(line.y === .48 || line.y === .52));
    page.lines.push(
      cell('VBUB6', .037, .48), cell('URINAL SCREEN MANGO', .20, .48),
      cell('10', .40, .48), cell('INP', .475, .48),
      cell('2', .634, .48), cell('$26.20', .78, .48), cell('$52.40', .88, .48),
      cell('704BIN', .037, .492), cell('30 DAYS DEODORIZER', .20, .492),
      cell('P', .037, .504), cell('10 /BX', .20, .504),
      cell('355403', .037, .525), cell('Cups', .20, .525),
      cell('CS', .475, .525), cell('2', .634, .525),
      cell('$63.40', .78, .525), cell('$126.80', .88, .525),
    );
    const scan = parseVendorInvoice([page]);
    expect(scan.lines).toHaveLength(2);
    expect(scan.lines[0]).toMatchObject({
      code: 'VBUB6704BINP', description: 'URINAL SCREEN MANGO 30 DAYS DEODORIZER 10 /BX',
      billingUnit: 'INP', shipped: '2', unitPrice: '26.20', amount: '52.40',
    });
    expect(scan.lines[0].attention).toMatch(/wrapped.*code/i);
    expect(scan.lines[1]).toMatchObject({ code: '355403', shipped: '2' });
  });

  it('retains a separate product row when a nearby alphanumeric code has its own prices', () => {
    const page = invoice();
    page.lines = page.lines.filter(line => !(line.y === .48 || line.y === .52));
    for (const [code, y] of [['AB123', .48], ['CD456', .492]] as const) {
      page.lines.push(
        cell(code, .037, y), cell('Paper product', .20, y), cell('CS', .475, y),
        cell('1', .634, y), cell('$10.00', .78, y), cell('$10.00', .88, y),
      );
    }
    expect(parseVendorInvoice([page]).lines.map(line => line.code)).toEqual(['AB123', 'CD456']);
  });

  it('corrects O only in numeric fields and six-digit PJP codes, with review notes', () => {
    const page = invoice();
    page.lines.find(line => line.text === '035540')!.text = 'O3554O';
    page.lines.find(line => line.text === '$63.40')!.text = '$63.4O';
    page.lines.find(line => line.text === '$126.80')!.text = '$126.8O';
    page.lines.find(line => line.text === '25/100')!.text = '25/1OO';
    page.lines.find(line => line.text === '$171.15')!.text = '$171.15';
    const scan = parseVendorInvoice([page]);
    expect(scan.lines[0]).toMatchObject({
      code: '035540', pack: '25/100', unitPrice: '63.40', amount: '126.80',
    });
    expect(scan.lines[0].attention).toMatch(/letter O.*zero/i);
  });

  it('retains ordinary letters O in alphanumeric codes and descriptions', () => {
    const page = invoice();
    page.lines.find(line => line.text === '035540')!.text = 'MON-20';
    page.lines.find(line => line.text === 'Cups')!.text = 'FOOD CONTAINER';
    expect(parseVendorInvoice([page]).lines[0]).toMatchObject({
      code: 'MON-20', description: 'FOOD CONTAINER',
    });
  });

  it('recovers complete wrapped descriptions from valid PDF text without pack-column bleed', () => {
    const page = invoice();
    const description = page.lines.find(line => line.text === 'Cups')!;
    description.text = 'LID SOUFFLE 20z PET CLEA 2500';
    description.width = .23;
    const scan = parseVendorInvoice([{
      ...page,
      textLines: [
        cell('LID SOUFFLE 2oz PET CLEA', .20, .48, .18),
        cell('R', .20, .492, .01), cell('2500', .40, .48),
        cell('Other product continued', .20, .52, .18),
        cell('on next line', .20, .532, .12),
      ],
    }]);
    expect(scan.lines).toHaveLength(2);
    expect(scan.lines[0]).toMatchObject({
      description: 'LID SOUFFLE 2oz PET CLEAR',
      shipped: '2', unitPrice: '63.40', amount: '126.80',
    });
    expect(scan.lines[0].description).not.toContain('2500');
    expect(scan.lines[1].description).toBe('Other product continued on next line');
    expect(scan.lines[0].attention).toMatch(/PDF text.*original/i);
  });

  it('keeps the full OCR description when the PDF text layer is incomplete', () => {
    const page = invoice();
    page.lines.push(cell('full continuation', .20, .492, .13));
    const scan = parseVendorInvoice([{
      ...page, textLines: [cell('Partial PDF text', .20, .48, .12)],
    }]);
    expect(scan.lines[0].description).toBe('Cups full continuation');
  });

  it('does not replace a full OCR phrase with partial text on the same printed line', () => {
    const page = invoice();
    const description = page.lines.find(line => line.text === 'Cups')!;
    description.text = 'CUP COLD 9oz TRANSLUCENT PS CONEX';
    description.width = .18;
    for (const width of [.03, .18]) {
      const scan = parseVendorInvoice([{
        ...page, textLines: [cell('CUP', .20, .48, width)],
      }]);
      expect(scan.lines[0].description).toBe(description.text);
    }
  });

  it.each([
    ['VB URINAL SCREEN MANG', 'O 30 DAYS DEODORIZER', 'VB URINAL SCREEN MANGO 30 DAYS DEODORIZER'],
    ['PLATE 3-COMPAR', 'TMENT UNLAMINATED', 'PLATE 3-COMPARTMENT UNLAMINATED'],
    ['Cold cup translu', 'cent PS CONEX', 'Cold cup translucent PS CONEX'],
    ['LINER 8x8x', '3 3-COMP WHITE', 'LINER 8x8x3 3-COMP WHITE'],
    ['BAG 13x6.7', '5x17 80LB', 'BAG 13x6.75x17 80LB'],
    ['DEODORIZER 10', '/BX', 'DEODORIZER 10/BX'],
    ['2oz', 'PP CLEAR', '2oz PP CLEAR'],
    ['RED MARKET', 'PRO', 'RED MARKET PRO'],
    ['LOTION', 'CLEAN & SOFT', 'LOTION CLEAN & SOFT'],
    ['BOX 12', '24 COUNT', 'BOX 12 24 COUNT'],
    ['PAPER', 'TOWEL', 'PAPER TOWEL'],
  ])('reconstructs OCR description breaks between %s and %s', (first, second, expected) => {
    const page = invoice();
    page.lines.find(line => line.text === 'Cups')!.text = first;
    page.lines.push(cell(second, .20, .492));
    const scan = parseVendorInvoice([page]);
    expect(scan.lines[0].description).toBe(expected);
    expect(scan.lines[1].description).toBe('Other product');
  });

  it('joins both breaks in a three-line description, leaving a separate substitution note intact', () => {
    const page = invoice();
    page.lines.find(line => line.text === 'Cups')!.text = 'CUTLERY HE';
    page.lines.push(cell('AVY WEIGHT WHITE SM', .20, .49), cell('ART', .20, .50),
      cell('*This item is a sub for 112407', .16, .51));
    expect(parseVendorInvoice([page]).lines[0].description)
      .toBe('CUTLERY HEAVY WEIGHT WHITE SMART *This item is a sub for 112407');
  });

  it('does not rewrite same-line fragments or unaligned notes', () => {
    const page = invoice();
    page.lines.find(line => line.text === 'Cups')!.text = 'CLEA';
    page.lines.push(cell('R', .28, .48), cell('OUN', .20, .492), cell('D', .16, .503));
    expect(parseVendorInvoice([page]).lines[0].description).toBe('CLEA R OUN D');
  });

  it.each([
    ['LINER ECOFRES', 'H', 'LINER ECOFRESH'],
    ['CUP SIZE', 'L', 'CUP SIZE L'],
    ['PLASTIC TYPE', 'R', 'PLASTIC TYPE R'],
    ['WIPES GRADE', 'A', 'WIPES GRADE A'],
    ['SOUP SPOON', 'PP', 'SOUP SPOON PP'],
  ])('handles a final fragment at the column edge of %s', (first, second, expected) => {
    const page = invoice();
    Object.assign(page.lines.find(line => line.text === 'Cups')!, { text: first, width: .178 });
    page.lines.push(cell(second, .20, .492, .01));
    expect(parseVendorInvoice([page]).lines[0].description).toBe(expected);
  });

  it('leaves a short line and lone letter alone away from the edge', () => {
    const page = invoice();
    page.lines.push(cell('R', .20, .492, .01));
    expect(parseVendorInvoice([page]).lines[0].description).toBe('Cups R');
  });

  it('uses intact words on another page and in the catalog, confined to this scan', () => {
    const page = invoice();
    page.lines.find(line => line.text === 'Cups')!.text = 'TOWEL MICROF';
    page.lines.push(cell('IBER AQUA', .20, .492), cell('GUARD', .20, .502));
    const other = invoice();
    other.page = 2;
    other.lines.find(line => line.text === 'Cups')!.text = 'Cloth Microfiber blue';
    const catalog = [{ name: 'Wipes', purchaseDescription: 'AquaGuard 10 CS' }];
    expect(parseVendorInvoice([page, other], catalog).lines[0].description)
      .toBe('TOWEL MICROFIBER AQUAGUARD');
    expect(parseVendorInvoice([page]).lines[0].description).toBe('TOWEL MICROF IBER AQUA GUARD');
  });

  it('uses product names without joining real words or same-line tokens', () => {
    const page = invoice();
    page.lines.find(line => line.text === 'Cups')!.text = 'PREMIUM THER';
    page.lines.push(cell('MOFLEX PAPER TOWEL', .20, .492));
    expect(parseVendorInvoice([page], [{ name: 'Thermoflex Papertowel' }]).lines[0].description)
      .toBe('PREMIUM THERMOFLEX PAPER TOWEL');
  });

  it('keeps long descriptions and wrapped packs inside their product boundary', () => {
    const page = invoice();
    page.lines = page.lines.filter(line => line.y !== .52);
    page.lines.find(line => line.text === '25/100')!.text = '25/';
    page.lines.push(cell('1OO', .39, .492));
    for (let n = 1; n <= 7; n++) page.lines.push(cell('continued ' + n, .20, .48 + n * .012));
    const scan = parseVendorInvoice([page]);
    expect(scan.lines).toHaveLength(1);
    expect(scan.lines[0].pack).toBe('25/100');
    expect(scan.lines[0].description).toContain('continued 7');
    expect(scan.lines[0].attention).toMatch(/wrapped.*pack/i);
  });

  it('recovers O in the numeric PJP invoice number while preserving its leading zero', () => {
    const scan = parseVendorInvoice([invoice('O2147213')]);
    expect(scan.invoiceNumber).toBe('02147213');
    expect(scan.warnings.join(' ')).toMatch(/letter O.*zero/i);
  });

  it('joins a six-digit vendor code split over printed lines', () => {
    const page = invoice();
    page.lines.find(line => line.text === '035540')!.text = '035';
    page.lines.push(cell('540', .031, .492));
    const scan = parseVendorInvoice([page]);
    expect(scan.lines[0].code).toBe('035540');
    expect(scan.lines[1].description).toBe('Other product');
  });

  it('keeps quantity and prices on the following line with the product above them', () => {
    const page = invoice();
    for (const text of ['25/100', 'CS', '8', '2', '$63.40', '$126.80']) {
      page.lines.find(line => line.text === text)!.y += .012;
    }
    const scan = parseVendorInvoice([page]);
    expect(scan.lines).toHaveLength(2);
    expect(scan.lines[0]).toMatchObject({
      code: '035540', billingUnit: 'CS', shipped: '2',
      unitPrice: '63.40', amount: '126.80', pack: '25/100',
    });
    expect(scan.lines[0].attention).toMatch(/following line/i);
  });

  it('leaves unknown input editable without guessing ordered or item values', () => {
    const scan = parseVendorInvoice([{ page: 1, lines: [cell('Ordered: 8', .1, .2)] }]);
    expect(scan.lines).toEqual([]);
    expect(scan.warnings).not.toEqual([]);
    expect(scan.total).toBe('');
  });

  it('seeds only the confirmed identities and requires review of all deferred conversions', () => {
    expect(Object.keys(pjpMatches)).toHaveLength(23);
    expect(pjpMatches['112407']).toBeUndefined();
    expect(pjpMatches['013803']).toMatchObject({ name: 'PF18"x2000FT', needsConversion: true });
    expect(pjpMatches['VBUB6704BINP']).toMatchObject({ name: 'Urinal Screen', needsConversion: true });
    expect(pjpMatches['173219']).toMatchObject({ name: 'Coffee Stirrer', needsConversion: true });
  });
});
