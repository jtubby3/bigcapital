import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Knex } from 'knex';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Bill } from '@/modules/Bills/models/Bill';
import { VendorCredit } from '@/modules/VendorCredit/models/VendorCredit';
import { ApplyVendorCreditToBillsService } from '@/modules/VendorCreditsApplyBills/command/ApplyVendorCreditToBills.service';
import { AccountRepository } from '@/modules/Accounts/repositories/Account.repository';
import { LedgerStorageService } from '@/modules/Ledger/LedgerStorage.service';
import { Ledger } from '@/modules/Ledger/Ledger';
import { AccountingBasis } from '@/common/types/AccountingBasis';
import { AccountNormal } from '@/interfaces/Account';
import { CreateBillPaymentService } from '../commands/CreateBillPayment.service';
import {
  buildSheet,
  draftFrom,
  Draft,
  reviewSheet,
  settingsFrom,
  Source,
} from './monthlyWorksheet';

const sheets = 'monthly_vendor_payments',
  prefs = 'vendor_payment_settings';
const decode = (x: any) => (typeof x === 'string' ? JSON.parse(x) : x);
const cents = (n: number) => Math.round(Number(n) * 100);
const fractional = (amount: number) =>
  !Number.isFinite(amount) || Math.abs(amount - cents(amount) / 100) > 1e-8;
const day = (d: Date | string) =>
  d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10);
function cutoff(month: string) {
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month))
    throw new BadRequestException('Invalid payment month.');
  const [year, m] = month.split('-').map(Number);
  return new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
}

@Injectable()
export class MonthlyPayments {
  constructor(
    @Inject(TENANCY_DB_CONNECTION) private db: () => Knex,
    @Inject(Bill.name) private bill: TenantModelProxy<typeof Bill>,
    @Inject(VendorCredit.name)
    private credit: TenantModelProxy<typeof VendorCredit>,
    private auth: AuthorizationGuard,
    private tenant: TenancyContext,
    private payments: CreateBillPaymentService,
    private applications: ApplyVendorCreditToBillsService,
    private accounts: AccountRepository,
    private ledger: LedgerStorageService,
  ) {}

  async access(mode: 'view' | 'write' | 'confirm' | 'settings' | 'profile') {
    const ability = await this.auth.getAbilityForUser();
    const rights = [['View', 'Vendor']];
    if (mode === 'settings') rights.push(['Edit', 'Vendor']);
    if (mode !== 'settings' && mode !== 'profile') {
      rights.push(
        ['View', 'PaymentMade'],
        ['View', 'Bill'],
        ['View', 'VendorCredit'],
        ['View', 'Account'],
      );
      if (mode !== 'view') rights.push(['Create', 'PaymentMade']);
      if (mode === 'confirm') rights.push(['Edit', 'VendorCredit']);
    }
    if (rights.some(([action, subject]) => !ability.can(action, subject)))
      throw new ForbiddenException('Missing vendor payment permissions.');
  }
  private vendors(sql: Knex) {
    return sql('contacts')
      .where({ contactService: 'vendor' })
      .select('id', 'displayName', 'currencyCode', 'active');
  }
  async settings(vendorId: number, body?: unknown) {
    await this.access(body === undefined ? 'profile' : 'settings');
    const sql = this.db();
    if (!(await this.vendors(sql).where({ id: vendorId }).first()))
      throw new NotFoundException('Vendor not found.');
    if (body === undefined)
      return settingsFrom(
        decode((await sql(prefs).where({ vendorId }).first())?.preferences),
      );
    const settings = settingsFrom(body);
    await sql(prefs)
      .insert({ vendorId, preferences: JSON.stringify(settings) })
      .onConflict('vendorId')
      .merge();
    return settings;
  }

  private async sources(
    month: string,
    currency: string,
    trx?: Knex.Transaction,
    vendorId?: number,
  ) {
    const end = cutoff(month);
    const credits = this.credit()
      .query(trx)
      .whereNotNull('openedAt')
      .where('vendorCreditDate', '<=', end)
      .orderBy('id');
    const bills = this.bill()
      .query(trx)
      .whereNotNull('openedAt')
      .where('billDate', '<=', end)
      .withGraphFetched('entries.item')
      .orderBy('id');
    if (trx) {
      credits.where({ vendorId }).forUpdate();
      bills.where({ vendorId }).forUpdate();
    }
    const memos = await credits,
      invoices = await bills;
    const byVendor = new Map<number, Source[]>();
    const add = (v: number, s: Source) => {
      if (s.due <= 0 && !s.fractional) return;
      if (!byVendor.has(v)) byVendor.set(v, []);
      byVendor.get(v).push(s);
    };
    for (const b of invoices) {
      if (b.currencyCode !== currency || Number(b.exchangeRate) !== 1) continue;
      const partial =
        Number(b.creditedAmount) > 0 || Number(b.paymentAmount) > 0;
      const charges = b.entries.filter(
        (e) =>
          e.item &&
          e.item.type !== 'inventory' &&
          /^delivery charge$/i.test(e.description?.trim() || '') &&
          Number(e.quantity) === 1 &&
          Number(e.rate) > 0 &&
          !Number(e.discount),
      );
      const fee =
        charges.length === 1 &&
        !Number(b.discount) &&
        !(Number(b.adjustment) < 0) &&
        !fractional(Number(charges[0].rate)) &&
        !b.entries.some((e) => Number(e.rate) < 0 || Number(e.quantity) < 0)
          ? cents(charges[0].rate)
          : null;
      add(b.vendorId, {
        kind: 'bill',
        id: b.id,
        date: day(b.billDate),
        number: b.billNumber || String(b.id),
        due: cents(b.dueAmount),
        fractional: fractional(b.dueAmount),
        partial,
        fee,
      });
    }
    for (const m of memos) {
      if (m.currencyCode !== currency || Number(m.exchangeRate) !== 1) continue;
      const used = Number(m.refundedAmount) + Number(m.invoicedAmount);
      const remaining = Math.min(m.creditsRemaining, m.total - used);
      if (remaining <= 0) continue;
      add(m.vendorId, {
        kind: 'memo',
        id: m.id,
        date: day(m.vendorCreditDate),
        number: m.vendorCreditNumber || String(m.id),
        due: cents(remaining),
        fractional: fractional(remaining),
        partial: used > 0,
        fee: 0,
      });
    }
    return byVendor;
  }

  async dashboard(month: string) {
    await this.access('view');
    const sql = this.db();
    const { name, baseCurrency } = await this.tenant.getTenantMetadata();
    const sources = await this.sources(month, baseCurrency);
    const settings = await sql(prefs);
    const saved = await sql(sheets).where({ month });
    const accounts = await sql('accounts')
      .where({ active: true, currencyCode: baseCurrency })
      .whereIn('accountType', ['bank', 'cash'])
      .orderBy('name')
      .select('id', 'name');
    const vendors = await this.vendors(sql).orderBy('displayName');
    return {
      company: name,
      currency: baseCurrency,
      accounts,
      vendors: vendors.map((v) => {
        const config = settingsFrom(
          decode(settings.find((p) => p.vendorId === v.id)?.preferences),
        );
        const record = saved.find((s) => s.vendorId === v.id);
        const prior = decode(record?.worksheet);
        const paid = !!record?.paymentId;
        const draft = paid
          ? prior
          : buildSheet(sources.get(v.id) || [], config, prior);
        if (!record)
          draft.date =
            month === draft.date.slice(0, 7) ? draft.date : cutoff(month);
        return {
          id: v.id,
          name: paid ? prior.vendor : v.displayName,
          active: !!v.active,
          company: paid ? prior.company : name,
          supported: v.currencyCode === baseCurrency,
          settings: config,
          paid,
          draft,
        };
      }),
    };
  }

  checkVersion(record: any, version: number) {
    if (record?.paymentId || (record?.version ?? 0) !== version)
      throw new ConflictException(
        'Worksheet already paid or changed. Reload before continuing.',
      );
  }
  async save(month: string, vendorId: number, body: any, confirm = false) {
    await this.access(confirm ? 'confirm' : 'write');
    cutoff(month);
    const draft = draftFrom(body);
    const { baseCurrency, name } = await this.tenant.getTenantMetadata();
    return this.db().transaction(async (trx) => {
      const vendor = await this.vendors(trx)
        .where({ id: vendorId })
        .forUpdate()
        .first();
      if (!vendor?.active || vendor.currencyCode !== baseCurrency)
        throw new BadRequestException('Select an active base-currency vendor.');
      const where = { vendorId, month };
      const record = await trx(sheets).where(where).forUpdate().first();
      this.checkVersion(record, draft.version);
      const version = draft.version + 1;
      const current =
        (await this.sources(month, baseCurrency, trx, vendorId)).get(
          vendorId,
        ) || [];
      for (const r of draft.rows) {
        const s = current.find((x) => x.kind === r.kind && x.id === r.id);
        if (
          !s ||
          s.due !== r.due ||
          s.number !== r.number ||
          s.date !== r.date ||
          s.fee !== r.fee ||
          s.partial !== r.partial
        )
          throw new ConflictException(
            'Bill or credit changed. Reload the worksheet.',
          );
      }
      let paymentId: number = null;
      let snapshot: any = { ...draft, version };
      if (confirm) {
        const result = reviewSheet(draft, current);
        if (
          !draft.reference ||
          draft.reference.length > 48 ||
          !draft.account ||
          body.net !== result.net ||
          draft.date.slice(0, 7) !== month ||
          draft.rows.some((r) => r.selected && r.date > draft.date)
        )
          throw new BadRequestException(
            'Review the amount, reference, payment account and date for this month.',
          );
        const account = await trx('accounts')
          .where({
            id: draft.account,
            active: true,
            currencyCode: baseCurrency,
          })
          .whereIn('accountType', ['bank', 'cash'])
          .forUpdate()
          .first();
        if (!account)
          throw new BadRequestException(
            'Choose an active bank or cash account.',
          );
        if (
          await trx('bills_payments')
            .where({ paymentNumber: draft.reference })
            .first()
        )
          throw new ConflictException('Payment reference already used.');
        paymentId = await this.post(trx, vendorId, draft, result, baseCurrency);
        snapshot = {
          ...snapshot,
          company: name,
          vendor: vendor.displayName,
          bank: account.name,
          rows: draft.rows.filter((r) => r.selected),
          result,
        };
      }
      const values = {
        ...where,
        version,
        paymentId,
        paymentReference: confirm ? draft.reference : null,
        worksheet: JSON.stringify(snapshot),
        updatedAt: trx.fn.now(),
      };
      if (record) await trx(sheets).where(where).update(values);
      else await trx(sheets).insert(values);
      return { version, paymentId };
    });
  }

  private async applyMemo(
    trx: Knex.Transaction,
    a: { vendorCreditId: number; billId: number; amount: number },
  ) {
    const { vendorCreditId, billId, amount } = a;
    const read = async () =>
      Number(
        (await trx('vendor_credits').where({ id: vendorCreditId }).first())
          .invoicedAmount,
      );
    const before = await read();
    await this.applications.applyVendorCreditToBills(
      vendorCreditId,
      { entries: [{ billId, amount: amount / 100 }] },
      trx,
    );
    const delta = (await read()) - before;
    if (fractional(delta) || cents(delta) !== amount)
      throw new ConflictException(
        'Credit memo balance failed verification. No payment recorded.',
      );
  }

  private async post(
    trx: Knex.Transaction,
    vendorId: number,
    draft: Draft,
    result: ReturnType<typeof reviewSheet>,
    currency: string,
  ) {
    const payment = await this.payments.createBillPayment(
      {
        vendorId,
        paymentAccountId: draft.account,
        paymentDate: draft.date,
        paymentNumber: draft.reference,
        amount: result.net / 100,
        statement: 'Monthly vendor payment · ' + draft.method,
        entries: result.allocations
          .filter((a) => a.payment > 0)
          .map((a) => ({ billId: a.id, paymentAmount: a.payment / 100 })),
      },
      trx,
    );
    await trx('bills_payments')
      .where({ id: payment.id })
      .update({ paymentMethod: draft.method });
    for (const a of result.applications) {
      const { vendorCreditId, billId } = a;
      await this.applyMemo(trx, a);
      const applied = await trx('vendor_credit_applied_bill')
        .where({ vendorCreditId, billId })
        .orderBy('id', 'desc')
        .first();
      await trx('monthly_vendor_applications').insert({
        applicationId: applied.id,
        paymentId: payment.id,
      });
    }
    const adjustments = result.delivery + result.discount;
    if (adjustments) {
      // Price concessions settle AP without manufacturing stock returns or inflating the bank withdrawal.
      const ap = await this.accounts.findOrCreateAccountsPayable(
        currency,
        {},
        trx,
      );
      const discounts = await this.accounts.findOrCreatePurchaseDiscountAccount(
        {},
        trx,
      );
      const common = {
        currencyCode: currency,
        exchangeRate: 1,
        transactionType: 'BillPayment',
        transactionNumber: draft.reference,
        transactionId: payment.id,
        branchId: payment.branchId,
        date: draft.date,
        basis: AccountingBasis.Accrual,
        indexGroup: 60,
      };
      await this.ledger.commit(
        new Ledger([
          {
            ...common,
            index: 1,
            accountId: ap.id,
            contactId: vendorId,
            accountNormal: AccountNormal.CREDIT,
            debit: adjustments / 100,
            credit: 0,
          },
          {
            ...common,
            index: 2,
            accountId: discounts.id,
            accountNormal: AccountNormal.DEBIT,
            debit: 0,
            credit: result.delivery / 100,
            note: 'Delivery credits',
          },
          {
            ...common,
            index: 3,
            accountId: discounts.id,
            accountNormal: AccountNormal.DEBIT,
            debit: 0,
            credit: result.discount / 100,
            note: 'Payment discount',
          },
        ]),
        trx,
      );
      for (const a of result.allocations) {
        if (a.credit + a.discount)
          await trx('bills')
            .where({ id: a.id })
            .increment('creditedAmount', (a.credit + a.discount) / 100);
      }
    }
    const posted = await trx('accounts_transactions').where({
      referenceType: 'BillPayment',
      referenceId: payment.id,
      basis: AccountingBasis.Accrual,
    });
    const sum = (key: string) =>
      posted.reduce((total, row) => total + cents(row[key]), 0);
    if (
      sum('debit') !== result.net + adjustments ||
      sum('credit') !== sum('debit') ||
      !posted.some(
        (p) => p.accountId === draft.account && cents(p.credit) === result.net,
      )
    )
      throw new ConflictException(
        'Payment journal failed verification. No payment recorded.',
      );
    const settled = await this.bill()
      .query(trx)
      .findByIds(result.allocations.map((a) => a.id));
    if (
      settled.length !== result.allocations.length ||
      settled.some((b) => {
        const signed =
          b.total - Number(b.paymentAmount) - Number(b.creditedAmount);
        return fractional(signed) || cents(signed) !== 0;
      })
    )
      throw new ConflictException(
        'Bill balances changed. No payment recorded.',
      );
    return payment.id;
  }
}
