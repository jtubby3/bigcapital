import type { Knex } from 'knex';

export async function up(knex: Knex) {
  await knex.schema.createTable('vendor_payment_settings', (t) => {
    t.integer('vendor_id')
      .unsigned()
      .primary()
      .references('id')
      .inTable('contacts');
    t.json('preferences').notNullable();
  });
  await knex.schema.createTable('monthly_vendor_payments', (t) => {
    t.increments('id');
    t.integer('vendor_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('contacts');
    t.string('month', 7).notNullable();
    t.integer('version').unsigned().notNullable();
    t.integer('payment_id')
      .unsigned()
      .nullable()
      .unique()
      .references('id')
      .inTable('bills_payments');
    t.string('payment_reference', 64).nullable().unique();
    t.json('worksheet').notNullable();
    t.timestamp('updated_at').defaultTo(knex.fn.now());
    t.unique(['vendor_id', 'month']);
  });
  await knex.schema.createTable('monthly_vendor_applications', (t) => {
    t.integer('application_id')
      .unsigned()
      .primary()
      .references('id')
      .inTable('vendor_credit_applied_bill');
    t.integer('payment_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('bills_payments');
  });
}
export async function down(knex: Knex) {
  await knex.schema.dropTable('monthly_vendor_applications');
  await knex.schema.dropTable('monthly_vendor_payments');
  await knex.schema.dropTable('vendor_payment_settings');
}
