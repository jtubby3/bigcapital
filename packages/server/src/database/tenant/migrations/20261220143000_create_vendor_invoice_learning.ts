import type { Knex } from 'knex';
import type {
  Review,
  ReviewLine,
} from '../../../modules/VendorInvoiceScan/vendorScanTypes';

const table = 'vendor_invoice_learning';
type Link = Pick<
  ReviewLine,
  'code' | 'itemId' | 'pack' | 'billingUnit' | 'casesPerUnit'
> & { vendorId: number; userId: number };
type Scan = { id: number; version: number; review: string | Review };

// Historical suggestions cannot be reconstructed. Only seed an exact, still
// remembered confirmation and never infer a conversion from the invoice pack.
export function seedExamples(scan: Scan, links: Link[]) {
  const review: Review =
    typeof scan.review === 'string' ? JSON.parse(scan.review) : scan.review;
  if (!review?.vendorId || !Array.isArray(review.lines)) return [];
  const byCode = new Map(
    links.filter((l) => l.vendorId === review.vendorId).map((l) => [l.code, l]),
  );
  return review.lines.flatMap((line, lineIndex) => {
    const link = byCode.get(line.code);
    if (
      !link ||
      line.removed ||
      line.confirmed !== true ||
      !line.itemId ||
      link.itemId !== line.itemId ||
      link.billingUnit !== line.billingUnit ||
      link.pack !== line.pack ||
      link.casesPerUnit !== line.casesPerUnit
    )
      return [];
    return [
      {
        scanId: scan.id,
        scanVersion: scan.version,
        lineIndex,
        eventType: 'seed',
        vendorId: link.vendorId,
        userId: link.userId,
        itemId: link.itemId,
        code: link.code,
        description: line.description,
        billingUnit: link.billingUnit,
        pack: link.pack,
        casesPerUnit: link.casesPerUnit || null,
      },
    ];
  });
}

export async function up(knex: Knex) {
  await knex.schema.createTable(table, (t) => {
    t.increments('id');
    t.integer('scan_id').unsigned().notNullable();
    t.integer('scan_version').unsigned().notNullable();
    t.integer('line_index').unsigned().notNullable();
    t.string('event_type', 16).notNullable();
    t.integer('vendor_id').unsigned().notNullable();
    t.integer('user_id').unsigned().notNullable();
    t.integer('item_id').unsigned().notNullable();
    t.string('code', 120).notNullable();
    t.string('description', 1000).notNullable();
    t.string('billing_unit', 30).notNullable();
    t.string('pack', 250).notNullable();
    t.string('cases_per_unit', 32).nullable();
    t.integer('previous_item_id').unsigned().nullable();
    t.string('previous_code', 120).nullable();
    t.string('previous_description', 1000).nullable();
    t.string('previous_billing_unit', 30).nullable();
    t.string('previous_pack', 250).nullable();
    t.string('previous_cases_per_unit', 32).nullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.unique(
      ['scan_id', 'scan_version', 'line_index'],
      'vendor_learning_source',
    );
    t.index(['vendor_id', 'code'], 'vendor_learning_code');
    t.index('item_id');
  });

  let lastId = 0;
  for (;;) {
    const scans: Scan[] = await knex('vendor_invoice_scans')
      .whereIn('status', ['review', 'posted'])
      .where('id', '>', lastId)
      .orderBy('id')
      .limit(25)
      .select('id', 'version', 'review');
    if (!scans.length) break;
    for (const scan of scans) {
      lastId = scan.id;
      const review: Review =
        typeof scan.review === 'string' ? JSON.parse(scan.review) : scan.review;
      if (!review?.vendorId || !review.lines?.length) continue;
      const links = await knex('vendor_invoice_item_matches as m')
        .join('items as i', 'i.id', 'm.itemId')
        .where({
          'm.vendorId': review.vendorId,
          'i.active': true,
          'i.purchasable': true,
          'i.type': 'inventory',
        })
        .whereIn(
          'm.code',
          review.lines.map((l) => l.code),
        )
        .select('m.*');
      const rows = seedExamples({ ...scan, review }, links);
      if (rows.length) await knex(table).insert(rows);
    }
  }
}

export async function down(knex: Knex) {
  await knex.schema.dropTable(table);
}
