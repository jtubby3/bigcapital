import { MonthlyPayments } from './MonthlyPayments.service';
import { ForbiddenException, ConflictException } from '@nestjs/common';

it('requires payment creation and credit edit rights before confirming', async () => {
  const service = Object.create(MonthlyPayments.prototype);
  service.auth = {
    getAbilityForUser: async () => ({
      can: (action: string, subject: string) =>
        action === 'View' || subject === 'PaymentMade',
    }),
  };
  await expect(service.access('confirm')).rejects.toThrow(ForbiddenException);
});
it('blocks duplicate confirmation and out-of-date drafts', () => {
  const service = Object.create(MonthlyPayments.prototype);
  expect(() => service.checkVersion({ paymentId: 12, version: 2 }, 2)).toThrow(
    ConflictException,
  );
  expect(() =>
    service.checkVersion({ paymentId: null, version: 2 }, 1),
  ).toThrow(ConflictException);
  expect(() => service.checkVersion(undefined, 0)).not.toThrow();
});

it('does not deduct a delivery charge again when an adjustment already offsets it', async () => {
  const service = Object.create(MonthlyPayments.prototype);
  const item = { type: 'service' };
  const entries = [
    { item, description: 'Delivery charge', quantity: 1, rate: 10 },
  ];
  const bill = {
    id: 1,
    vendorId: 2,
    currencyCode: 'USD',
    exchangeRate: 1,
    entries,
    dueAmount: 100,
    adjustment: -10,
  };
  const model = (rows: any[]) => () => ({
    query: () => ({
      whereNotNull() {
        return this;
      },
      where() {
        return this;
      },
      withGraphFetched() {
        return this;
      },
      orderBy() {
        return rows;
      },
    }),
  });
  service.bill = model([
    bill,
    {
      ...bill,
      id: 2,
      adjustment: 0,
      entries: [...entries, { rate: -10, quantity: 1 }],
    },
  ]);
  service.credit = model([]);
  const sources = await service.sources('2026-08', 'USD');
  expect(sources.get(2).map((b: any) => b.fee)).toEqual([null, null]);
});
it('rejects posting if a memo application did not reduce available credit', async () => {
  const service = Object.create(MonthlyPayments.prototype);
  service.applications = { applyVendorCreditToBills: async () => {} };
  const trx = () => ({
    where() {
      return this;
    },
    first: async () => ({ invoicedAmount: 10 }),
  });
  await expect(
    service.applyMemo(trx, { vendorCreditId: 1, billId: 4, amount: 250 }),
  ).rejects.toThrow(ConflictException);
});

import { BillPaymentValidators } from '../commands/BillPaymentValidators.service';
import { LedgerStorageService } from '../../Ledger/LedgerStorage.service';

it('locks payment numbers inside the common payment transaction', async () => {
  const service = Object.create(BillPaymentValidators.prototype);
  const trx = {};
  const query = {
    forUpdate: jest.fn().mockReturnThis(),
    onBuild: () => undefined,
  };
  const model = { query: jest.fn(() => query) };
  service.billPaymentModel = () => model;
  await service.validatePaymentNumber('REF', undefined, trx);
  expect(model.query).toHaveBeenCalledWith(trx);
  expect(query.forUpdate).toHaveBeenCalled();
});

it('discards analytics on transaction failure and queues once on commit', async () => {
  const publish = jest.fn();
  const service = new LedgerStorageService(
    { saveContactsBalance: jest.fn() } as any,
    { saveAccountsBalance: jest.fn() } as any,
    { saveEntries: jest.fn() } as any,
    null,
    { onLedgerCommitted: publish } as any,
  );
  for (const success of [false, true]) {
    let finish: () => void;
    const executionPromise = new Promise<void>((resolve, reject) => {
      finish = success ? resolve : reject;
    });
    await service.commit({} as any, { executionPromise } as any);
    expect(publish).not.toHaveBeenCalled();
    finish();
    await executionPromise.catch(() => {});
    expect(publish).toHaveBeenCalledTimes(success ? 1 : 0);
  }
});
