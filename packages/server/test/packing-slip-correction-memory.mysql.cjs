// Runs only against an empty disposable fixture database; never an application database.
const assert = require('assert/strict'),
  path = require('path');
async function validateCorrectionMemory(connection) {
  assert.equal(
    connection.database,
    'packing_correction_test',
    'Use the dedicated disposable database only',
  );
  const server = path.resolve(__dirname, '..');
  require(require.resolve('reflect-metadata', { paths: [server] }));
  const req = (p) => require(path.join(server, 'dist', p));
  const knex = require(require.resolve('knex', { paths: [server] }));
  const { knexSnakeCaseMappers } = require(
    require.resolve('objection', { paths: [server] }),
  );
  const db = knex({
    client: 'mysql2',
    connection,
    pool: { min: 0, max: 5 },
    ...knexSnakeCaseMappers({ upperCase: true }),
  });
  try {
    assert.equal(
      (await db.raw('SHOW TABLES'))[0].length,
      0,
      'Fixture database must be empty',
    );
    await db.schema.createTable('contacts', (t) => {
      t.increments('id');
      t.string('display_name');
      t.string('contact_service');
    });
    await db.schema.createTable('sales_invoices', (t) => {
      t.increments('id');
    });
    await db.schema.createTable('documents', (t) => {
      t.increments('id');
      t.string('key');
      t.string('origin_name');
      t.string('mime_type');
      t.integer('size');
      t.timestamp('created_at');
    });
    await db.schema.createTable('document_links', (t) => {
      t.increments('id');
      t.integer('document_id');
      t.string('model_ref');
      t.integer('model_id');
      t.timestamp('created_at');
    });
    await req(
      'database/tenant/migrations/20261116020000_create_packing_scans.js',
    ).up(db);
    await req(
      'database/tenant/migrations/20261220160000_create_packing_slip_corrections.js',
    ).up(db);
    await db('contacts').insert([
      { id: 10, displayName: 'Orchard Market', contactService: 'Customer' },
      { id: 11, displayName: 'Ocean Bakery', contactService: 'Customer' },
    ]);
    await db('sales_invoices').insert({ id: 1 });
    await db('packing_scan_batches').insert({ id: 1, userId: 3 });
    const invoice = {
      id: 1,
      invoiceNo: '17',
      customerId: 10,
      customerName: 'Orchard Market',
      shippingAddress: '18 Apple Road Albany NY 12201',
      referenceNo: '',
      trackingNo: '',
      shippingDate: '',
      invoiceDate: '2026-11-01',
      eligible: true,
      entries: [],
    };
    const makePage = (alias = 'Orchard Markct') => ({
      page: 1,
      lines: ['PACKING SLIP', 'Invoice No: 17', 'Customer: ' + alias].map(
        (text, i) => ({
          text,
          x: 0.05,
          y: 0.03 + i * 0.06,
          width: 0.8,
          height: 0.02,
          confidence: 0.99,
        }),
      ),
    });
    const { PackingSlipCorrectionsService } = req(
      'modules/PackingSlips/PackingSlipCorrections.service.js',
    );
    const { PackingSlipsService } = req(
      'modules/PackingSlips/PackingSlips.service.js',
    );
    const { matchSlip } = req('modules/PackingSlips/packingSlipMatching.js');
    const { invoiceFingerprint } = req(
      'modules/PackingSlips/packingSlipValidation.js',
    );
    const store = new PackingSlipCorrectionsService(() => db);
    const objects = new Set();
    let serial = 0;
    const service = Object.assign(
      Object.create(PackingSlipsService.prototype),
      {
        db: () => db,
        corrections: store,
        access: async () => {},
        confirmationBatch: async () => undefined,
        cls: { get: (key) => (key === 'userId' ? 3 : 'synthetic-tenant') },
        invoices: () => ({
          query: (trx) => ({
            findById: (id) => ({
              forUpdate: () =>
                (trx || db)('sales_invoices').where({ id }).forUpdate().first(),
            }),
          }),
        }),
        loadInvoice: async (id) => (id === 1 ? invoice : undefined),
        loadInvoices: async () => [invoice],
        native: { extract: async () => Buffer.from('synthetic PDF') },
        read: async () => Buffer.from('synthetic PDF'),
        put: async () => {
          const key = 'synthetic-key-' + ++serial;
          objects.add(key);
          return key;
        },
        removeObject: async (key) => {
          objects.delete(key);
        },
      },
    );
    const checks = [];
    function checked(name) {
      checks.push(name);
    }
    async function fixture(
      id,
      alias = 'Orchard Markct',
      identity = 'identity-' + id,
    ) {
      const pageData = [makePage(alias)];
      await db('packing_scan_files').insert({
        id,
        batchId: 1,
        name: 'fixture.pdf',
        key: 'source-' + id,
        mime: 'application/pdf',
        contentHash: String(id).padStart(64, '0'),
        status: 'ready',
        pageCount: 1,
        pageData: JSON.stringify(pageData),
      });
      await db('packing_scan_slips').insert({
        id,
        batchId: 1,
        fileId: id,
        pages: '[1]',
        evidence: JSON.stringify(matchSlip(pageData, [invoice])),
        status: 'review',
        identityHash: identity,
      });
    }
    const confirm = (id, keys = []) =>
      service.confirm(id, 1, 1, invoiceFingerprint(invoice), false, keys);
    const replay = async () =>
      matchSlip([makePage()], [invoice], await store.context());
    await fixture(1);
    await confirm(1);
    assert.equal((await store.list()).length, 0);
    checked('ordinary manual confirmation without opt-in never learns');
    await fixture(2);
    await confirm(2, ['customer:ORCHARD MARKCT']);
    assert.equal((await store.context()).memories.length, 1);
    assert.equal((await replay()).verified, true);
    checked(
      'successful explicit confirmation learns and replays from actual tenant SQL',
    );
    const memory = (await store.list())[0];
    assert.equal(memory.sourceSlipId, 2);
    await fixture(3, 'Orchard Markct', 'identity-2');
    assert.equal(
      (await confirm(3, ['customer:ORCHARD MARKCT'])).status,
      'duplicate',
    );
    assert.equal((await store.list()).length, 1);
    checked('duplicate confirmation does not teach or replace the source');
    // Force an error after memory and document writes, proving real transaction and object cleanup behavior.
    await fixture(4, 'Orchard Marhet');
    const beforeDocs = await db('documents').count({ n: 'id' }).first(),
      beforeObjects = objects.size;
    await db.raw(
      "CREATE TRIGGER validation_link_failure BEFORE INSERT ON DOCUMENT_LINKS FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='synthetic failure'",
    );
    await assert.rejects(confirm(4, ['customer:ORCHARD MARHET']));
    await db.raw('DROP TRIGGER validation_link_failure');
    assert.equal(
      (await db('documents').count({ n: 'id' }).first()).n,
      beforeDocs.n,
    );
    assert.equal(objects.size, beforeObjects);
    assert.equal((await store.list()).length, 1);
    checked(
      'attachment failure rolls back learned memory and document/link writes and removes new object',
    );
    await fixture(5);
    const stale = invoiceFingerprint({ ...invoice, invoiceNo: 'changed' });
    await assert.rejects(
      service.confirm(5, 1, 1, stale, false, ['customer:ORCHARD MARKCT']),
    );
    assert.equal((await store.list()).length, 1);
    checked('stale invoice fingerprint cannot teach');
    await fixture(6, 'Orchard Market');
    await service.attachMatch(6, 1, 1);
    assert.equal((await store.list()).length, 1);
    checked('matched-row and bulk attach path never teaches');
    await service.detach(2, 2);
    assert.equal((await store.context()).memories.length, 0);
    assert.equal((await replay()).verified, false);
    checked(
      'detach revokes source memory and pending matching returns to review',
    );
    await service.confirm(2, 1, 3, invoiceFingerprint(invoice), false, [
      'customer:ORCHARD MARKCT',
    ]);
    assert.equal((await store.context()).memories.length, 1);
    checked('explicit reconfirmation can create new audited memory');
    const link = await db('document_links')
      .where({
        modelId: 1,
        documentId: (await db('packing_scan_slips').where({ id: 2 }).first())
          .documentId,
      })
      .first();
    await db('document_links').where({ id: link.id }).delete();
    assert.equal((await store.context()).memories.length, 0);
    checked('generic source unlink makes memory unavailable');
    await db('document_links').insert({
      documentId: link.documentId,
      modelRef: 'SaleInvoice',
      modelId: 1,
    });
    await db('document_links').insert({
      documentId: link.documentId,
      modelRef: 'SaleInvoice',
      modelId: 1,
    });
    assert.equal((await store.context()).memories.length, 1);
    checked('duplicate document links do not duplicate memory results');
    const doc = await db('documents').where({ id: link.documentId }).first();
    await db('documents').where({ id: doc.id }).delete();
    assert.equal((await store.context()).memories.length, 0);
    checked('generic source document deletion makes memory unavailable');
    await db('documents').insert(doc);
    // Verify locks against forgetting and generic unlink while the matcher holds source evidence.
    let gate, entered;
    const gatePromise = new Promise((resolve) => (gate = resolve)),
      enteredPromise = new Promise((resolve) => (entered = resolve));
    const holder = db.transaction(async (trx) => {
      assert.equal((await store.context(trx, true)).memories.length, 1);
      entered();
      await gatePromise;
    });
    await enteredPromise;
    let forgotten = false;
    const active = (await store.list())[0];
    const forget = store.forget(active.id).then(() => (forgotten = true));
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(forgotten, false);
    gate();
    await holder;
    await forget;
    await store.forget(active.id);
    assert.equal((await store.context()).memories.length, 0);
    checked(
      'shared replay locks serialize Forget and repeated Forget is idempotent',
    );
    await service.confirm(2, 1, 4, invoiceFingerprint(invoice), false, [
      'customer:ORCHARD MARKCT',
    ]);
    await service.regroup(2, [[1]], [{ id: 2, version: 5 }]);
    assert.equal((await store.context()).memories.length, 0);
    checked('regroup revokes superseded source memory atomically');
    await fixture(100);
    await confirm(100, ['customer:ORCHARD MARKCT']);
    await fixture(102);
    await confirm(102, ['customer:ORCHARD MARKCT']);
    assert.equal(
      (await store.list())[0].sourceSlipId,
      100,
      'A live first source remains the owner',
    );
    checked('explicit repeated learning retains a live first source');
    const orphan = (await store.list())[0];
    await db('document_links')
      .where({
        documentId: (await db('packing_scan_slips').where({ id: 100 }).first())
          .documentId,
      })
      .delete();
    await fixture(101);
    await confirm(101, ['customer:ORCHARD MARKCT']);
    assert.ok(
      (await store.context()).memories.some(
        (memory) => memory.sourceSlipId === 101,
      ),
      'A new reviewed source must replace unusable memory after generic unlink',
    );
    assert.ok(
      (await db('packing_slip_corrections').where({ id: orphan.id }).first())
        .revokedAt,
    );
    checked(
      'remembering again replaces an unusable source while retaining its audit history',
    );
    await store.forget((await store.list())[0].id);
    await fixture(200);
    await confirm(200);
    await fixture(201);
    await confirm(201);
    await db.transaction(
      async (trx) => {
        await trx('packing_slip_corrections').select('id'); // Establish an older repeatable-read snapshot.
        await db.transaction((other) =>
          store.remember(
            [makePage()],
            invoice,
            ['customer:ORCHARD MARKCT'],
            201,
            3,
            other,
          ),
        );
        await db('document_links')
          .where({
            documentId: (
              await db('packing_scan_slips').where({ id: 201 }).first()
            ).documentId,
          })
          .delete();
        await store.remember(
          [makePage()],
          invoice,
          ['customer:ORCHARD MARKCT'],
          200,
          3,
          trx,
        );
        assert.ok(
          (await store.context(trx, true)).memories.some(
            (memory) => memory.sourceSlipId === 200,
          ),
          'Current lookup must see and replace an orphan committed after the transaction snapshot',
        );
      },
      { isolationLevel: 'repeatable read' },
    );
    checked(
      'current locking lookup replaces a newer orphan despite an older transaction snapshot',
    );

    await req(
      'database/tenant/migrations/20261220160000_create_packing_slip_corrections.js',
    ).down(db);
    assert.equal(await db.schema.hasTable('packing_slip_corrections'), false);
    checked(
      'migration up and down work on MariaDB with production identifier mappings',
    );
    return {
      synthetic_sql_checks_passed: checks.length,
      checks,
      real_data_accessed: false,
    };
  } finally {
    await db.destroy();
  }
}
module.exports = validateCorrectionMemory;
if (require.main === module) {
  const host = process.env.PACKING_CORRECTION_TEST_MYSQL_HOST;
  assert.ok(
    host,
    'Set PACKING_CORRECTION_TEST_MYSQL_HOST for the disposable fixture database',
  );
  validateCorrectionMemory({
    host,
    port: Number(process.env.PACKING_CORRECTION_TEST_MYSQL_PORT || 3306),
    user: process.env.PACKING_CORRECTION_TEST_MYSQL_USER || 'root',
    password: process.env.PACKING_CORRECTION_TEST_MYSQL_PASSWORD || '',
    database: 'packing_correction_test',
  })
    .then((report) => console.log(JSON.stringify(report, null, 2)))
    .catch((error) => {
      console.error(error.stack);
      process.exitCode = 1;
    });
}
