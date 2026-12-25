import { Knex } from 'knex';
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('packing_slip_corrections', (t) => {
    t.increments('id').primary();
    t.string('kind', 20).notNullable();
    t.text('observed').notNullable();
    t.text('corrected').notNullable();
    t.integer('customer_id').unsigned().notNullable();
    t.text('customer_name').notNullable();
    t.text('shipping_address').notNullable();
    t.integer('source_slip_id').unsigned().notNullable();
    t.integer('user_id').unsigned().notNullable();
    t.string('active_key', 64).nullable().unique();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.timestamp('revoked_at').nullable();
    t.index('source_slip_id');
    t.index(['customer_id', 'revoked_at']);
  });
}
export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('packing_slip_corrections');
}
