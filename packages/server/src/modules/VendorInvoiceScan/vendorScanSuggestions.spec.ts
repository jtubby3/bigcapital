import knex, { Knex } from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import { VendorInvoiceScanService } from './VendorInvoiceScan.service';

const exactItem = {
  id: 10,
  code: '00325',
  name: 'Urinal screen, mango',
  description: 'Scented urinal screens',
};
const similarItem = {
  id: 12,
  code: 'URN-PF',
  name: 'Urinal Screen',
  description: 'Plain urinal screens',
};
const unrelatedItem = {
  id: 13,
  code: 'MON-20',
  name: 'Computer screen',
  description: 'LCD computer monitor',
};

describe('vendor scan item suggestions', () => {
  let connection: Knex;
  let service: VendorInvoiceScanService;
  let status: string;
  let permitted: boolean;
  let reads: Knex.Sql[];
  let catalogue: Array<typeof exactItem>;
  let history: import('./vendorLearnedSuggestions').Example[];

  beforeEach(() => {
    status = 'review';
    permitted = true;
    reads = [];
    history = [];
    catalogue = [similarItem, unrelatedItem, exactItem];
    connection = knex({
      client: 'mysql',
      ...knexSnakeCaseMappers({ upperCase: true }),
    });
    jest.spyOn(connection.client, 'runner').mockImplementation(
      (query: Knex.QueryBuilder) =>
        ({
          run: async () => {
            const sql = query.toSQL();
            reads.push(sql);
            if (sql.sql.includes('from `VENDOR_INVOICE_SCANS`'))
              return { status };
            if (sql.sql.includes('from `VENDOR_INVOICE_LEARNING`'))
              return history;
            if (sql.sql.includes('from `ITEMS`')) {
              if (sql.sql.includes('`ID` in'))
                return catalogue.filter((i) => sql.bindings.includes(i.id));
              if (sql.sql.includes('REPLACE(UPPER(')) return catalogue;
              if (sql.sql.includes('`CODE` = ?')) {
                const code = sql.bindings.find(
                  (value) => typeof value === 'string' && value !== 'inventory',
                );
                return catalogue.filter((item) => item.code === code);
              }
              return history.length ? [] : catalogue;
            }
            throw new Error('Unexpected database access: ' + sql.sql);
          },
        }) as never,
    );
    service = new VendorInvoiceScanService(
      () => connection,
      undefined,
      undefined,
      undefined,
      { get: (key) => (key === 'userId' ? 1 : 'org-1') } as never,
      undefined,
      { getAbilityForUser: async () => ({ can: () => permitted }) } as never,
      undefined,
      undefined,
      undefined,
    );
  });

  afterEach(async () => {
    await connection.destroy();
  });

  it('finds an alias absent from the text search using read-only tenant history', async () => {
    history = [
      {
        vendorId: 9,
        code: 'ABC',
        itemId: 12,
        description: 'Deodorizer fragrance pad',
        pack: '10/20',
        billingUnit: 'CS',
      },
    ];
    const result = await service.suggestions(
      7,
      '',
      history[0].description,
      '200',
      'CS',
      '8',
    );
    expect(result[0]).toMatchObject({
      id: 12,
      reason: expect.stringMatching(/confirmed.*pack/),
    });
    expect(
      reads.every((r) => r.method === 'select' || r.method === 'first'),
    ).toBe(true);
    expect(result[0]).not.toHaveProperty('vendorId');
    catalogue = [unrelatedItem];
    expect(await service.suggestions(7, '', history[0].description)).toEqual(
      [],
    );
  });

  it('suggests exact codes first and close products by description without touching the saved scan', async () => {
    await expect(
      service.suggestions(7, '00325', 'URINAL SCREENS FRESHENER'),
    ).resolves.toEqual([
      { ...exactItem, reason: 'Matching inventory code' },
      { ...similarItem, reason: 'Similar item description' },
    ]);
    expect(reads[0].bindings).toContain(7);
    expect(
      reads.every(({ method }) => method === 'select' || method === 'first'),
    ).toBe(true);
    const catalogQueries = reads.filter(({ sql }) =>
      sql.includes('from `ITEMS`'),
    );
    expect(catalogQueries).toHaveLength(2);
    const descriptionQuery = catalogQueries.find(({ sql }) =>
      sql.includes('LOWER(`NAME`) LIKE ?'),
    );
    expect(descriptionQuery.sql).toContain('LOWER(`NAME`) LIKE ?');
    expect(descriptionQuery.sql).toContain(
      'LOWER(`PURCHASE_DESCRIPTION`) LIKE ?',
    );
    expect(descriptionQuery.bindings).toContain('%urinal%');
    for (const query of catalogQueries) {
      expect(query.sql).toContain('`PURCHASABLE` = ?');
      expect(query.sql).toContain('`ACTIVE` = ?');
      expect(query.sql).toContain('`TYPE` = ?');
      expect(query.sql).toContain('limit ?');
    }
  });

  it('offers O/0 alternatives as unconfirmed choices and preserves the actual catalog code', async () => {
    const result = await service.suggestions(7, 'OO325', '');
    expect(result).toEqual([
      {
        ...exactItem,
        reason: 'Possible O/0 code reading. Verify against the invoice.',
      },
    ]);
    expect(reads.some(({ sql }) => sql.includes('REPLACE(UPPER('))).toBe(true);
    expect(result[0]).not.toHaveProperty('confirmed');
  });

  it('ranks the exact code before an O/0 alternative and keeps both available for review', async () => {
    catalogue = [
      { id: 11, code: 'OO325', name: 'Letter code item', description: '' },
      exactItem,
    ];
    const choices = await service.suggestions(7, 'OO325', '');
    expect(choices.map((item) => item.code)).toEqual(['OO325', '00325']);
    expect(choices[0].reason).toBe('Matching inventory code');
    expect(choices[1].reason).toMatch(/O\/0/);
  });

  it('uses descriptive evidence on a scan with no vendor mapping or readable code', async () => {
    await expect(
      service.suggestions(7, '', 'VB URINAL SCREENS'),
    ).resolves.toEqual([
      { ...similarItem, reason: 'Similar item description' },
      { ...exactItem, reason: 'Similar item description' },
    ]);
  });

  it('keeps leading zeroes when comparing inventory codes and ignores single generic word overlap', async () => {
    await expect(service.suggestions(7, '325', 'SCREEN')).resolves.toEqual([]);
  });

  it('omits explicitly different stated sizes from description matches', async () => {
    catalogue = [
      {
        id: 1,
        code: 'C2',
        name: 'Clear portion cups 2oz',
        description: 'Two oz cups',
      },
      {
        id: 2,
        code: 'C3',
        name: 'Clear portion cups 3 oz',
        description: 'Three oz cups',
      },
    ];
    await expect(
      service.suggestions(7, '', 'CLEAR PORTION CUPS 2 OZ'),
    ).resolves.toEqual([
      { ...catalogue[0], reason: 'Similar item description' },
    ]);
  });

  it('keeps description suggestions to three eligible options', async () => {
    catalogue = Array.from({ length: 6 }, (_, index) => ({
      id: index + 1,
      code: 'U' + index,
      name: 'Urinal screen',
      description: 'Urinal screen',
    }));
    const suggestions = await service.suggestions(7, '', 'URINAL SCREEN');
    expect(suggestions).toHaveLength(3);
  });

  it('does not look up the catalog for scans outside the review stage', async () => {
    status = 'posted';
    await expect(
      service.suggestions(7, '00325', 'URINAL SCREEN'),
    ).resolves.toEqual([]);
    expect(reads).toHaveLength(1);
  });

  it('requires authorized access before reading tenant data', async () => {
    permitted = false;
    await expect(service.suggestions(7, '00325', '')).rejects.toMatchObject({
      status: 403,
    });
    expect(reads).toHaveLength(0);
  });
});
