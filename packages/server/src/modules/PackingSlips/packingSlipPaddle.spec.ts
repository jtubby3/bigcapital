import { analyzePages } from './packingSlipMatching';
import { addPaddleSuggestions } from './packingSlipPaddle';
import {
  InvoiceCandidate,
  RecognizedLine,
  ScanPage,
} from './packingSlip.types';

const line = (
  text: string,
  x: number,
  y: number,
  confidence = 0.97,
  width = 0.18,
): RecognizedLine => ({ text, x, y, width, height: 0.011, confidence });
const page: ScanPage = {
  page: 11,
  lines: [
    line('Packing Slip', 0.06, 0.168),
    line('INVOICE # 3291', 0.667, 0.211, 0.887, 0.131),
    line('DATE 11/02/2026', 0.705, 0.23, 0.805),
    line('SHIP TO', 0.332, 0.211, 0.855, 0.071),
    line('Mata Gujri Sikh Society', 0.336, 0.23, 0.894),
    line('11 Allison Dr.', 0.336, 0.248, 0.897),
    line('Cherry Hill, NJ 08003 U<.A', 0.336, 0.265, 0.036),
  ],
};
const target: InvoiceCandidate = {
  id: 17,
  invoiceNo: '3291',
  customerId: 4,
  customerName: 'Mata Gujri Sikh Society',
  shippingAddress: '11 Allison Dr.\nCherry Hill\nNJ\n08003\nUSA',
  invoiceDate: '2026-11-02',
  shippingDate: '',
  trackingNo: '',
  referenceNo: '',
  eligible: true,
  entries: [],
};
const recovered = {
  number: [line('INVOICE # 3291', 0.667, 0.211, 0.99, 0.131)],
  ship: [
    line('SHIP TO', 0.332, 0.211, 0.97, 0.071),
    line('Mata Gujri Sikh Society', 0.336, 0.23, 0.99),
    line('11 Allison Dr.', 0.336, 0.248, 0.98),
    line('Cherry Hill, NJ 08003 USA', 0.336, 0.265, 0.97),
  ],
};
const original = analyzePages([page], [target]);
const retry = (
  reader = jest.fn().mockResolvedValue(recovered),
  pages = [page],
  invoices = [target],
) =>
  addPaddleSuggestions(
    pages,
    invoices,
    analyzePages(pages, invoices),
    new Set([11]),
    reader,
  );

test('uses the same invoice number and corrected shipping block as a manual suggestion', async () => {
  const before = JSON.stringify(page);
  const reader = jest.fn().mockResolvedValue(recovered);
  expect(original[0].result.verified).toBe(false);
  expect(await retry(reader)).toMatchObject([
    {
      pages: [11],
      result: { verified: true, invoiceId: 17, paddleSuggestion: true },
    },
  ]);
  expect(reader).toHaveBeenCalledWith(11, [
    expect.objectContaining({ kind: 'number' }),
    expect.objectContaining({ kind: 'ship' }),
  ]);
  expect(JSON.stringify(page)).toBe(before);
});

test('keeps original evidence when unavailable or the second reader disagrees', async () => {
  expect(
    await retry(jest.fn().mockRejectedValue(new Error('offline'))),
  ).toEqual(original);
  expect(
    await retry(
      jest.fn().mockResolvedValue({
        ...recovered,
        number: [line('INVOICE # 2391', 0.667, 0.211, 0.99, 0.131)],
      }),
    ),
  ).toEqual(original);
});

test('does not replace confidently read contradictory delivery text', async () => {
  const conflicting = {
    ...page,
    lines: page.lines.map((l) =>
      l.text.startsWith('11 Allison')
        ? { ...l, text: '12 Allison Dr.', confidence: 0.99 }
        : l,
    ),
  };
  const result = await retry(jest.fn().mockResolvedValue(recovered), [
    conflicting,
  ]);
  expect(result[0].result.verified).toBe(false);
});

test('does not approve a recovered number against contradictory dates', async () => {
  const conflicting = {
    ...page,
    lines: page.lines.map((l) =>
      l.text.startsWith('DATE') ? { ...l, text: 'DATE 11/03/2026' } : l,
    ),
  };
  const reader = jest.fn().mockResolvedValue(recovered);
  expect((await retry(reader, [conflicting]))[0].result.verified).toBe(false);
  expect(reader).not.toHaveBeenCalled();
});

test('will not approve a recovered page in isolation from a continuation', async () => {
  const continuation = {
    page: 12,
    lines: [
      line('Packing Slip Continued', 0.06, 0.168),
      line('INVOICE # 3291', 0.667, 0.211),
    ],
  };
  const result = await retry(jest.fn().mockResolvedValue(recovered), [
    page,
    continuation,
  ]);
  expect(result.every((p) => !p.result.verified)).toBe(true);
});

test('does not re-read already verified proposals or a page outside the review selection', async () => {
  const reader = jest.fn().mockResolvedValue(recovered);
  const result = {
    ...original[0],
    result: { ...original[0].result, verified: true },
  };
  expect(
    await addPaddleSuggestions(
      [page],
      [target],
      [result],
      new Set([11]),
      reader,
    ),
  ).toEqual([result]);
  expect(
    await addPaddleSuggestions(
      [page],
      [target],
      original,
      new Set([1]),
      reader,
    ),
  ).toEqual(original);
  expect(reader).not.toHaveBeenCalled();
});
