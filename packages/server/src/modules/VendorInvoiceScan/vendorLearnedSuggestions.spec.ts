import { rankItemSuggestions } from './vendorScanSuggestions';

const catalog = [
  { id: 1, name: 'L02', description: 'Portion lid 2oz clear PET' },
  { id: 2, name: 'C02', description: 'Portion cup 2oz PP clear' },
  { id: 3, name: 'L04', description: 'Portion lid 4oz clear PET' },
];
const lid = {
  vendorId: 8,
  code: '004',
  itemId: 1,
  description: 'LID SOUFFLE 2oz PET CLEAR',
  billingUnit: 'CS',
  pack: '25/100',
};
const cup = {
  ...lid,
  code: '005',
  itemId: 2,
  description: 'CUP SOUFFLE 2 oz PP CLEAR',
};
const other = { vendorId: 10, pack: '2500', billingUnit: 'CS' };

describe('read-only local vendor recommendations', () => {
  it('learns a different supplier’s wording and equivalent pack counts without exporting a conversion', () => {
    const [hit] = rankItemSuggestions(
      catalog,
      'ALT',
      'CLEAR SOUFFLÉ LIDS PET 2 OZ',
      [cup, lid],
      other,
    );
    expect(hit).toMatchObject({
      id: 1,
      reason: expect.stringMatching(/confirmed.*pack/i),
    });
    expect(Object.keys(hit).sort()).toEqual([
      'description',
      'id',
      'name',
      'reason',
    ]);
  });
  it('uses near neighbor evidence when a new product code has no catalog word overlap', () => {
    const rows = rankItemSuggestions(
      [{ id: 1, name: 'ZZ2' }],
      'new',
      'Transparent PET souffle lids 2oz',
      [lid],
      other,
    );
    expect(rows[0]?.id).toBe(1);
    expect(rows[0]?.reason).toMatch(/confirmed/i);
  });
  it('does not borrow vendor codes, count generic words alone, or return unavailable products', () => {
    expect(rankItemSuggestions(catalog, '004', '', [lid], other)).toEqual([]);
    expect(rankItemSuggestions(catalog, '', 'CLEAR', [lid], other)).toEqual([]);
    expect(
      rankItemSuggestions([], lid.code, lid.description, [lid], {
        vendorId: 8,
      }),
    ).toEqual([]);
    expect(
      rankItemSuggestions(catalog, '4', '', [lid], { vendorId: 8 }),
    ).toEqual([]);
  });
  it('flags changed packing, substitutions and unit changes rather than reusing conversions', () => {
    for (const query of [
      { ...other, pack: '2000' },
      { ...other, billingUnit: 'EA' },
    ]) {
      const [hit] = rankItemSuggestions(
        catalog,
        '',
        lid.description,
        [lid],
        query,
      );
      expect(hit.reason).toMatch(/check.*(pack|unit)/i);
    }
    expect(
      rankItemSuggestions(
        catalog,
        '',
        lid.description + ' replacement for old lid',
        [lid],
        other,
      )[0].reason,
    ).toMatch(/substitut/i);
  });
  it('respects material, size, product type and weight conflicts', () => {
    for (const text of [
      'CLEAR SOUFFLE LID PET 4 oz',
      '2oz clear souffle cup PP',
      '2oz clear souffle lid PP',
    ]) {
      expect(
        rankItemSuggestions(catalog, '', text, [lid], other).map((x) => x.id),
      ).not.toContain(1);
    }
    const spoon = { ...lid, description: 'Medium weight white teaspoons' };
    expect(
      rankItemSuggestions(
        [{ id: 1, name: 'MW white teaspoon' }],
        '',
        'heavy weight white teaspoon',
        [spoon],
        other,
      ),
    ).toEqual([]);
  });
  it('scopes exceptions to their vendor and calls them out for review', () => {
    const row = { ...lid, description: 'Red sip straw 8"' };
    const items = [
      { id: 1, name: 'Coffee stirrer', description: '7" Coffee Stirrers' },
    ];
    expect(
      rankItemSuggestions(items, '', row.description, [row], other),
    ).toEqual([]);
    expect(
      rankItemSuggestions(items, '', row.description, [row], { vendorId: 8 })[0]
        .reason,
    ).toMatch(/check|verify/i);
  });
  it('new corrections supersede older mappings, including corrections to a different code', () => {
    const old = { ...lid, itemId: 2 };
    const replacement = {
      ...lid,
      code: '008',
      previousCode: '004',
      previousItemId: 2,
    };
    const items = [
      { id: 1, name: 'Item A' },
      { id: 2, name: 'Item B' },
    ];
    const result = rankItemSuggestions(
      items,
      '',
      lid.description,
      [replacement, old],
      other,
    );
    expect(result.map((r) => r.id)).toEqual([1]);
    expect(
      rankItemSuggestions(items, '004', '', [replacement, old], {
        vendorId: 8,
      }),
    ).toEqual([]);
    expect(
      rankItemSuggestions(items, '008', '', [replacement, old], {
        vendorId: 8,
      })[0].id,
    ).toBe(1);
  });
  it('ranks a vendor-specific correction over an unrelated matching internal SKU', () => {
    const items = [...catalog, { id: 9, name: 'Plastic', code: '004' }];
    const rows = rankItemSuggestions(items, '004', lid.description, [lid], {
      vendorId: 8,
    });
    expect(rows[0].id).toBe(1);
    expect(rows[0].reason).toMatch(/vendor/i);
  });
});

it('keeps translucent distinct from clear, and does not revive superseded corrections', () => {
  expect(
    rankItemSuggestions(
      catalog,
      '',
      'translucent PET souffle lid 2oz',
      [lid],
      other,
    ),
  ).toEqual([]);
  const recent = { ...lid, code: '008' };
  const correction = { ...recent, previousCode: '004', previousItemId: 2 };
  const result = rankItemSuggestions(
    catalog,
    '004',
    '',
    [recent, correction, lid],
    { vendorId: 8 },
  );
  expect(result).toEqual([]);
});
it('filters a conflicting prior size even on an exact vendor code', () => {
  expect(
    rankItemSuggestions(
      [{ id: 1, name: 'L02' }],
      '004',
      'Clear souffle lid 4oz',
      [lid],
      { vendorId: 8 },
    ),
  ).toEqual([]);
});

it('normalizes printed dimensions, liquid volumes and compartment variants', () => {
  for (const [text, description] of [
    ['Shopper bag 13x6.75x17 kraft', 'Kraft shopper bag 10" X 6.75" X 12"'],
    ['Lotion hand soap 4/1GAL', 'Hand soap dispenser 12/800ml'],
    [
      'White teaspoon medium weight',
      'White cutlery kit with teaspoon, fork and knife',
    ],
    ['Dart 8x8x3 foam container', 'Dart foam cup 8oz'],
  ]) {
    expect(
      rankItemSuggestions(
        [{ id: 77, name: 'A1', description }],
        '',
        text,
        [lid],
        other,
      ),
    ).toEqual([]);
  }
  const items = [
    { id: 88, name: 'Foam 9" 3-comp plate' },
    { id: 89, name: 'Foam 9" plate' },
  ];
  expect(
    rankItemSuggestions(
      items,
      '',
      'Foam plate 9" 3 compartments',
      [lid],
      other,
    )[0]?.id,
  ).toBe(88);
});
it('does not prefer a matching SKU over a learned substitution or packaging warning', () => {
  const rows = rankItemSuggestions(
    [{ ...catalog[0], code: 'ALT' }],
    'ALT',
    lid.description,
    [lid],
    { ...other, pack: '1500' },
  );
  expect(rows[0].reason).toMatch(/check pack/i);
});
it('does not substitute a generic bag or another soap color for a vendor exception', () => {
  for (const [text, description] of [
    ['White lotion hand soap', 'Hand soap pink'],
    ['Shopper bag 13x6.75x17 kraft', '10 Kraft Paper Bag 500/cs'],
  ])
    expect(
      rankItemSuggestions(
        [{ id: 77, name: 'A1', description }],
        '',
        text,
        [lid],
        other,
      ),
    ).toEqual([]);
});
it('keeps learned alternatives below exact vendor history and restricts the output to 3 products', () => {
  const examples = Array.from({ length: 5 }, (_, i) => ({
    ...lid,
    itemId: i + 20,
    code: String(i),
  }));
  const choices = examples.map((e, i) => ({
    id: e.itemId,
    name: 'PET lid ' + i,
  }));
  const result = rankItemSuggestions(choices, '4', lid.description, examples, {
    vendorId: 8,
  });
  expect(result).toHaveLength(3);
  expect(result[0].id).toBe(24);
});
