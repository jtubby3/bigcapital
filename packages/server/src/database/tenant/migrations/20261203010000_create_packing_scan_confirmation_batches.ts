import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('packing_scan_confirmation_batches', (table) => {
    table
      .integer('scan_batch_id')
      .unsigned()
      .primary()
      .references('id')
      .inTable('packing_scan_batches');
    table
      .integer('confirmation_batch_id')
      .unsigned()
      .notNullable()
      .unique()
      .references('id')
      .inTable('packing_scan_batches');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('packing_scan_confirmation_batches');
}
