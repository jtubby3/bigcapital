import { PackingSlipCorrectionsService } from './PackingSlipCorrections.service';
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
const page = {
  page: 1,
  lines: ['PACKING SLIP', 'Invoice No: 17', 'Customer: Orchard Markct'].map(
    (text, i) => ({
      text,
      x: 0.05,
      y: 0.03 + i * 0.06,
      width: 0.8,
      height: 0.02,
      confidence: 0.99,
    }),
  ),
};
function fixture() {
  const rows: any[] = [];
  const contacts = [
    { displayName: invoice.customerName },
    { displayName: 'Ocean Bakery' },
  ];
  const db: any = (table: string) => {
    let insert: any;
    let idFilter: number | undefined;
    let sourceIds: number[] | undefined;
    const q: any = {
      select: () => q,
      distinct: () => q,
      whereRaw: () => q,
      join: () => q,
      where: (...args: any[]) => {
        if (typeof args[0] === 'object' && args[0].id) idFilter = args[0].id;
        return q;
      },
      whereNull: () => q,
      whereIn: (_key: string, ids: number[]) => {
        sourceIds = ids;
        return q;
      },
      orderBy: () => q,
      forShare: () => {
        return q;
      },
      forUpdate: () => {
        return q;
      },
      first: async () => rows.find((r) => r.id === idFilter),
      insert: (value: any) => {
        insert = value;
        return q;
      },
      onConflict: () => q,
      ignore: async () => {
        if (!rows.some((r) => r.activeKey === insert.activeKey && r.activeKey))
          rows.push({ ...insert, id: rows.length + 1 });
      },
      update: async (values: any) => {
        let n = 0;
        for (const r of rows)
          if (
            !r.revokedAt &&
            (sourceIds
              ? sourceIds.includes(r.sourceSlipId)
              : idFilter === undefined || r.id === idFilter)
          ) {
            Object.assign(r, values);
            n++;
          }
        return n;
      },
      then: (resolve: any, reject: any) =>
        Promise.resolve(
          table === 'contacts' ? contacts : rows.filter((r) => !r.revokedAt),
        ).then(resolve, reject),
    };
    return q;
  };
  db.fn = { now: () => 'now' };
  db.transaction = async (fn: any) => fn(db);
  return {
    store: new PackingSlipCorrectionsService(() => db),
    db,
    rows,
  };
}
test('persists only opted-in source-derived corrections and never creates one for an empty selection', async () => {
  const f = fixture();
  await f.store.remember([page], invoice, [], 7, 3, f.db);
  expect(f.rows).toHaveLength(0);
  await f.store.remember(
    [page],
    invoice,
    ['customer:ORCHARD MARKCT'],
    7,
    3,
    f.db,
  );
  expect(f.rows).toMatchObject([
    {
      kind: 'customer',
      observed: 'Orchard Markct',
      corrected: 'Orchard Market',
      customerId: 10,
      sourceSlipId: 7,
      userId: 3,
    },
  ]);
  await f.store.remember(
    [page],
    invoice,
    ['customer:ORCHARD MARKCT'],
    8,
    4,
    f.db,
  );
  expect(f.rows).toHaveLength(1);
  expect(f.rows[0].sourceSlipId).toBe(7);
});
test('rejects arbitrary aliases and known other customers before writing memory', async () => {
  const f = fixture();
  await expect(
    f.store.remember([page], invoice, ['customer:Ocean Bakery'], 7, 3, f.db),
  ).rejects.toThrow();
  expect(f.rows).toHaveLength(0);
});
test('replay loads and forgetting serialize on the tenant connection; forgetting is idempotent', async () => {
  const f = fixture();
  await f.store.remember(
    [page],
    invoice,
    ['customer:ORCHARD MARKCT'],
    7,
    3,
    f.db,
  );
  expect((await f.store.context(f.db, true)).memories).toHaveLength(1);
  await f.store.forget(1);
  await f.store.forget(1);
  expect((await f.store.context()).memories).toHaveLength(0);
  expect(f.rows[0]).toMatchObject({ revokedAt: 'now', activeKey: null });
});
test('revoking the source invalidates its deduplicated rule without deleting audit history', async () => {
  const f = fixture();
  await f.store.remember(
    [page],
    invoice,
    ['customer:ORCHARD MARKCT'],
    7,
    3,
    f.db,
  );
  await f.store.revokeSources([7], f.db);
  expect(f.rows).toHaveLength(1);
  expect((await f.store.context()).memories).toHaveLength(0);
});
