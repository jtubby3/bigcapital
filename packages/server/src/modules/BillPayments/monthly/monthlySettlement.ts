import { BadRequestException } from '@nestjs/common';

type Invoice = { id: number; due: number; credit: number };
type Memo = { id: number; amount: number };

function validate(condition: boolean, message: string) {
  if (!condition) throw new BadRequestException(message);
}

function unique(entries: { id: number }[]) {
  validate(
    entries.every((e) => Number.isSafeInteger(e.id) && e.id > 0) &&
      new Set(entries.map((e) => e.id)).size === entries.length,
    'Invalid or duplicate bill or credit memo.',
  );
}

// All amounts are integer cents. The caller supplies bills in oldest-first order.
export function monthlySettlement(
  bills: Invoice[],
  credits: Memo[],
  basisPoints: number,
) {
  unique(bills);
  unique(credits);
  validate(
    Number.isInteger(basisPoints) && basisPoints >= 0 && basisPoints < 10000,
    'Discount must be below 100%.',
  );
  let gross = 0,
    delivery = 0,
    memos = 0;
  for (const { due, credit } of bills) {
    validate(
      Number.isSafeInteger(due) &&
        due > 0 &&
        Number.isSafeInteger(credit) &&
        credit >= 0 &&
        credit <= due,
      'Invalid bill balance or delivery credit.',
    );
    gross += due;
    delivery += credit;
  }
  for (const { amount } of credits) {
    validate(
      Number.isSafeInteger(amount) && amount > 0,
      'Invalid credit memo amount.',
    );
    memos += amount;
  }
  const balance = gross - delivery - memos;
  validate(
    Number.isSafeInteger(gross) && Number.isSafeInteger(memos) && balance > 0,
    'Select bills with a positive balance after credits.',
  );
  const roundedDiscount = (cents: number) =>
    Number((BigInt(cents) * BigInt(basisPoints) + 5000n) / 10000n);
  const discount = roundedDiscount(balance);
  const net = balance - discount;
  validate(net > 0, 'The check must be greater than zero.');
  const applications: {
    vendorCreditId: number;
    billId: number;
    amount: number;
  }[] = [];
  let current = 0,
    available = credits[0]?.amount || 0;
  let cumulative = 0,
    distributed = 0;
  const allocations = bills.map(({ id, due, credit }) => {
    let left = due - credit;
    while (left && available) {
      const amount = Math.min(left, available);
      applications.push({
        vendorCreditId: credits[current].id,
        billId: id,
        amount,
      });
      left -= amount;
      available -= amount;
      if (!available) available = credits[++current]?.amount || 0;
    }
    // Difference of cumulative totals avoids rounding once per bill.
    cumulative += left;
    const share = roundedDiscount(cumulative) - distributed;
    distributed += share;
    return {
      id,
      credit,
      memo: due - credit - left,
      discount: share,
      payment: left - share,
    };
  });
  return {
    gross,
    delivery,
    memos,
    balance,
    discount,
    net,
    applications,
    allocations,
  };
}
