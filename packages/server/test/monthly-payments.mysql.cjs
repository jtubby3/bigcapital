const assert = require('node:assert/strict');
// Run with the built API against the disposable CI database only.
// Wire real payment/credit commands to their balance updates. Replace outbound
// events and the ledger writer so the test never requires a tenant or bank.
const r = require('module').createRequire(
  require('path').resolve(__dirname, '../package.json'),
);
const load = (p) => r('./dist/' + p);
r('reflect-metadata');
async function run(connection) {
  assert.equal(connection.database, 'monthly_payments_test');
  assert.equal(connection.host, '127.0.0.1');
  const { knexSnakeCaseMappers, Model } = r('objection');
  const db = r('knex')({
    client: 'mysql',
    connection: { ...connection, dateStrings: ['DATE'] },
    pool: { min: 0, max: 5 },
    ...knexSnakeCaseMappers({ upperCase: true }),
  });
  try {
    assert.equal((await db.raw('SHOW TABLES'))[0].length, 0);
    Model.knex(db);
    const m = (p) => load('modules/' + p);
    const table = (name, fields) =>
      db.schema.createTable(name, (t) => {
        t.increments();
        fields(t);
      });
    const common = (t) => {
      t.string('currencyCode').defaultTo('USD');
      t.decimal('exchangeRate', 13, 3).defaultTo(1);
    };
    const doc = (t) => {
      common(t);
      t.integer('vendorId');
      t.timestamp('openedAt').defaultTo(db.fn.now());
      for (const x of [
        'amount',
        'adjustment',
        'discount',
        'paymentAmount',
        'creditedAmount',
        'refundedAmount',
        'invoicedAmount',
      ])
        t.decimal(x, 13, 3).defaultTo(0);
      t.timestamps();
    };
    await table('contacts', (t) => {
      t.string('displayName');
      t.string('contactService');
      t.boolean('active').defaultTo(true);
      common(t);
    });
    await table('accounts', (t) => {
      t.string('name');
      t.string('accountType');
      t.boolean('active').defaultTo(true);
      common(t);
    });
    await table('bills', (t) => {
      doc(t);
      t.date('billDate');
      t.string('billNumber');
    });
    await table('vendor_credits', (t) => {
      doc(t);
      t.date('vendorCreditDate');
      t.string('vendorCreditNumber');
    });
    await table('items', (t) => {
      t.string('type');
      t.integer('quantity');
    });
    await table('items_entries', (t) => {
      t.integer('referenceId');
      t.string('referenceType');
      t.integer('index');
      t.integer('itemId');
      t.string('description');
      t.decimal('rate', 13, 3);
      t.integer('quantity');
    });
    await table('accounts_transactions', (t) => {
      t.string('referenceType');
      t.integer('referenceId');
      t.integer('accountId');
      t.string('basis');
      t.decimal('debit', 13, 3);
      t.decimal('credit', 13, 3);
    });
    const migration = (name) => load('database/tenant/migrations/' + name);
    await migration('20200719153909_create_bills_payments_table').up(db);
    // Added by the 20220128121920 multi-table currency migration.
    await db.schema.table('bills_payments', (t) => {
      t.decimal('exchange_rate', 13, 9);
    });
    await migration('20200728161617_create_bill_payments_entries').up(db);
    await table('vendor_credit_applied_bill', (t) => {
      t.integer('vendorCreditId');
      t.integer('billId');
      t.decimal('amount', 13, 3);
      t.timestamps();
    });
    const release = migration('20261220210000_monthly_vendor_payments');
    await release.up(db);
    await db('contacts').insert([
      { displayName: 'Fixture one', contactService: 'vendor' },
      { displayName: 'Fixture two', contactService: 'vendor' },
    ]);
    await db('accounts').insert({
      id: 7,
      name: 'Synthetic bank',
      accountType: 'bank',
    });
    await db('items').insert({ id: 20, type: 'service', quantity: 12 });
    await db('bills').insert(
      [1651.35, 1688.79, 2106.45].map((amount, i) => ({
        vendorId: 1,
        billNumber: 'INV' + i,
        amount,
        billDate: '2026-08-01',
      })),
    );
    await db('items_entries').insert(
      [1, 2, 3].map((referenceId) => ({
        referenceId,
        referenceType: 'Bill',
        index: 1,
        itemId: 20,
        description: 'Delivery charge',
        quantity: 1,
        rate: 10.75,
      })),
    );
    await db('vendor_credits').insert({
      vendorId: 1,
      amount: 139.2,
      vendorCreditDate: '2026-08-02',
      vendorCreditNumber: 'CM1',
    });
    const pay = (p) => m('BillPayments/' + p),
      app = (p) => m('VendorCreditsApplyBills/' + p);
    const model = (p, key) => () => m(p)[key];
    const bill = model('Bills/models/Bill', 'Bill'),
      credit = model('VendorCredit/models/VendorCredit', 'VendorCredit'),
      vendor = model('Vendors/models/Vendor', 'Vendor'),
      account = model('Accounts/models/Account.model', 'Account'),
      payment = model('BillPayments/models/BillPayment', 'BillPayment');
    const tenant = {
      getTenantMetadata: async () => ({ name: 'Fixture', baseCurrency: 'USD' }),
      getTenant: async () => ({ metadata: await tenant.getTenantMetadata() }),
    };
    const auth = { getAbilityForUser: async () => ({ can: () => true }) };
    const commands = (p) => pay('commands/' + p);
    const validators = new (commands(
      'BillPaymentValidators.service',
    ).BillPaymentValidators)(bill, payment, null, account);
    const uow = {
      withTransaction: (fn, trx) => {
        assert.ok(trx);
        return fn(trx);
      },
    };
    const ledger = {
      commit: async (l, trx) => {
        for (const x of l.getEntries())
          if (x.debit || x.credit)
            await trx('accounts_transactions').insert({
              accountId: x.accountId,
              referenceType: x.transactionType,
              referenceId: x.transactionId,
              basis: x.basis,
              debit: x.debit,
              credit: x.credit,
            });
      },
    };
    const accounts = {
      findOrCreateAccountsPayable: async () => ({ id: 8 }),
      findOrCreatePurchaseDiscountAccount: async () => ({ id: 9 }),
    };
    const sync = new (commands(
      'BillPaymentBillSync.service',
    ).BillPaymentBillSync)(bill);
    const updateBills = new (app(
      'command/ApplyVendorCreditSyncBills.service',
    ).ApplyVendorCreditSyncBillsService)(bill);
    const updateMemo = new (app(
      'command/ApplyVendorCreditSyncInvoiced.service',
    ).ApplyVendorCreditSyncInvoicedService)(credit);
    let fail = true;
    const publisher = {
      emitAsync: async (event, d) => {
        if (d.billPayment) {
          await sync.saveChangeBillsPaymentAmount(
            d.billPayment.entries,
            [],
            d.trx,
          );
          const p = await payment()
            .query(d.trx)
            .findById(d.billPayment.id)
            .withGraphFetched('entries.bill');
          const gl = new (commands(
            'BillPaymentAccrualGL',
          ).BillPaymentAccrualGL)(p)
            .setAPAccountId(8)
            .setBaseCurrency('USD')
            .getBillPaymentLedger();
          await ledger.commit(gl, d.trx);
        }
        if (d.vendorCreditAppliedBills) {
          await updateBills.incrementBillsCreditedAmount(
            d.vendorCreditAppliedBills,
            d.trx,
          );
          if (!fail)
            await updateMemo.incrementVendorCreditInvoicedAmount(
              d.vendorCredit.id,
              d.vendorCreditAppliedBills[0].amount,
              d.trx,
            );
        }
      },
    };
    const transform = new (commands(
      'CommandBillPaymentDTOTransformer.service',
    ).CommandBillPaymentDTOTransformer)({ transformDTO: (x) => x });
    const payments = new (commands(
      'CreateBillPayment.service',
    ).CreateBillPaymentService)(
      uow,
      publisher,
      validators,
      transform,
      tenant,
      vendor,
      payment,
    );
    const applications = new (app(
      'command/ApplyVendorCreditToBills.service',
    ).ApplyVendorCreditToBillsService)(
      uow,
      publisher,
      validators,
      new (m(
        'VendorCredit/commands/VendorCreditDTOTransform.service',
      ).VendorCreditDTOTransformService)(),
      model(
        'VendorCreditsApplyBills/models/VendorCreditAppliedBill',
        'VendorCreditAppliedBill',
      ),
      credit,
    );
    const service = new (pay(
      'monthly/MonthlyPayments.service',
    ).MonthlyPayments)(
      () => db,
      bill,
      credit,
      auth,
      tenant,
      payments,
      applications,
      accounts,
      ledger,
    );
    const month = '2026-08',
      view = async () => (await service.dashboard(month)).vendors[0];
    await service.settings(1, { delivery: true, cod: true, rate: 200 });
    const sheet = (await view()).draft;
    assert.deepEqual(
      sheet.rows.map((x) => x.credit),
      [1075, 1075, 1075, 13920],
    );
    Object.assign(sheet, {
      reference: 'CHECK-TEST',
      account: 7,
      date: '2026-08-31',
      net: 516964,
    });
    await assert.rejects(service.save(month, 2, sheet, true), /changed/i);
    const { version } = await service.save(month, 1, sheet);
    sheet.version = version;
    await assert.rejects(
      service.save(month, 1, sheet, true),
      /Credit memo balance failed/,
    );
    for (const name of [
      'bills_payments',
      'bills_payments_entries',
      'accounts_transactions',
      'vendor_credit_applied_bill',
    ])
      assert.equal((await db(name)).length, 0);
    assert.equal((await view()).paid, false);
    fail = false;
    await service.save(month, 1, sheet, true);
    await assert.rejects(
      service.save(month, 1, sheet, true),
      /paid or changed/,
    );
    assert.equal((await view()).paid, true);
    assert.equal((await view()).draft.result.net, 516964);
    assert.equal((await db('bills_payments')).length, 1);
    assert.equal((await db('bills_payments_entries')).length, 3);
    assert.equal((await db('items').first()).quantity, 12);
    assert.equal((await db('vendor_credits').first()).invoicedAmount, 139.2);
    await release.down(db);
    console.log(
      JSON.stringify({
        isolated: true,
        migration: true,
        rollback: true,
        crossVendor: true,
        duplicate: true,
        history: true,
        checkCents: 516964,
        stockUnchanged: true,
      }),
    );
  } finally {
    await db.destroy();
  }
}

async function main() {
  assert.equal(
    process.env.GITHUB_ACTIONS,
    'true',
    'Only run in the ephemeral CI job',
  );
  const server = { host: '127.0.0.1', port: 3307, user: 'root' };
  const admin = await r('mysql2/promise').createConnection(server);
  try {
    await admin.query('CREATE DATABASE monthly_payments_test');
  } finally {
    await admin.end();
  }
  await run({ ...server, database: 'monthly_payments_test' });
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
