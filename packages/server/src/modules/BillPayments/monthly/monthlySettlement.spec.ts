import { monthlySettlement } from './monthlySettlement';

describe('monthly vendor settlement in cents', () => {
  const bills = [165135, 168879, 210645].map((due, i) => ({
    id: i + 1,
    due,
    credit: 1075,
  }));

  it('deducts each delivery fee and memo once before the COD discount', () => {
    const result = monthlySettlement(bills, [{ id: 7, amount: 13920 }], 200);
    expect(result).toMatchObject({
      gross: 544659,
      delivery: 3225,
      memos: 13920,
      balance: 527514,
      discount: 10550,
      net: 516964,
    });
    expect(result.allocations.reduce((n, row) => n + row.payment, 0)).toBe(
      516964,
    );
    result.allocations.forEach((row, i) => {
      expect(row.payment + row.discount + row.memo + row.credit).toBe(
        bills[i].due,
      );
    });
  });

  it('rounds half a cent once on the combined balance', () => {
    const result = monthlySettlement([{ id: 2, due: 25, credit: 0 }], [], 200);
    expect(result.net).toBe(24);
  });

  it('rejects repeated bills, repeated memos and over-application', () => {
    const memo = { id: 3, amount: 30 };
    expect(() => monthlySettlement([...bills, bills[0]], [], 0)).toThrow();
    expect(() => monthlySettlement(bills, [memo, memo], 0)).toThrow();
    expect(() =>
      monthlySettlement([{ id: 1, due: 20, credit: 0 }], [memo], 0),
    ).toThrow();
    expect(() =>
      monthlySettlement([{ id: 1, due: 20, credit: 21 }], [], 0),
    ).toThrow();
  });
});
