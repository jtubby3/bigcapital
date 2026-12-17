import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('packing_scan_batches', (table) => {
    table.boolean('scan_only').notNullable().defaultTo(false);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('packing_scan_batches', (table) => {
    table.dropColumn('scan_only');
  });
}
