import {
  buildSheet,
  draftFrom,
  reviewSheet,
  settingsFrom,
} from './monthlyWorksheet';

const settings = {
  delivery: true,
  cod: true,
  rate: 200,
  frequency: 'monthly',
  method: 'check',
};
const bill = {
  id: 1,
  kind: 'bill' as const,
  date: '2026-07-30',
  number: 'A',
  due: 21000,
  fee: 1075,
  partial: false,
};
const memo = {
  id: 1,
  kind: 'memo' as const,
  date: '2026-08-04',
  number: 'C',
  due: 2000,
  fee: 0,
  partial: false,
};

it('auto-fills actual delivery once and preserves a manual zero and comment', () => {
  const first = buildSheet([bill, memo], settings);
  expect(first.rows.map((r) => r.credit)).toEqual([1075, 2000]);
  first.rows[0].credit = 0;
  first.rows[0].comment = 'Waived';
  const next = buildSheet([bill, memo], settings, draftFrom(first));
  expect(next.rows[0]).toMatchObject({ credit: 0, comment: 'Waived' });
  expect(reviewSheet(next).net).toBe(18620);
});
it('never defaults deductions for a new vendor or repeats a fee on a partial bill', () => {
  expect(buildSheet([bill], settingsFrom({})).rows[0].credit).toBe(0);
  expect(
    buildSheet([{ ...bill, partial: true }], settings).rows[0].credit,
  ).toBe(0);
  expect(
    buildSheet([{ ...bill, fee: null }], settings).rows[0].warning,
  ).toBeTruthy();
});
it('rejects changed balances, missing rows, duplicate ids, oversized memos and forged data', () => {
  const first = buildSheet([bill, memo], settings);
  expect(() => reviewSheet(first, [{ ...bill, due: 123 }, memo])).toThrow();
  expect(() => reviewSheet(first, [bill])).toThrow();
  expect(() =>
    reviewSheet(first, [{ ...bill, number: 'different' }, memo]),
  ).toThrow();
  expect(() =>
    draftFrom({ ...first, rows: [...first.rows, first.rows[0]] }),
  ).toThrow();
  first.rows[1].credit = 2001;
  expect(() => reviewSheet(first)).toThrow();
  expect(() => draftFrom({ ...first, rate: 10001 })).toThrow();
  expect(() => draftFrom({ ...first, date: '2026-02-31' })).toThrow();
  expect(() => settingsFrom({ delivery: 'yes' })).toThrow();
});
it('holds changed draft rows for review and does not silently add later bills', () => {
  const first = buildSheet([bill], settings);
  const next = buildSheet(
    [
      { ...bill, due: 10000 },
      { ...bill, id: 2 },
    ],
    settings,
    first,
  );
  expect(next.rows.map((r) => r.selected)).toEqual([false, false]);
});

it('excludes fractional-cent balances even when a client selects them', () => {
  const sources = [{ ...bill, fractional: true }];
  const sheet = buildSheet(sources, settings);
  expect(sheet.rows[0].selected).toBe(false);
  expect(sheet.rows[0].warning).toMatch(/cent/);
  sheet.rows[0].selected = true;
  expect(() => reviewSheet(draftFrom(sheet), sources)).toThrow();
});
