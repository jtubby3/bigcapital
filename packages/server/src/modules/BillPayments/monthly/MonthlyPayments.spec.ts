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
