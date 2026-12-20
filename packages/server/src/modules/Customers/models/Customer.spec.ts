import knex from 'knex';
import { Customer } from './Customer';

describe('Customer overdue filter', () => {
  const connection = knex({ client: 'mysql' });

  afterAll(() => connection.destroy());
  afterEach(() => jest.restoreAllMocks());

  it('finds customers with published, outstanding invoices past their due date', () => {
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-04T12:00:00Z'));
    const query = Customer.query(connection)
      .modify('overdue')
      .toKnexQuery()
      .toSQL();

    expect(query.sql).toContain('exists (select');
    expect(query.sql).toContain(
      '`sales_invoices`.`customer_id` = `contacts`.`id`',
    );
    expect(query.sql).toContain('`delivered_at` is not null');
    expect(query.sql).toContain('`due_date` < ?');
    expect(query.sql).toMatch(
      /COALESCE\(BALANCE, 0\)[\s\S]*COALESCE\(PAYMENT_AMOUNT, 0\)[\s\S]*COALESCE\(WRITTENOFF_AMOUNT, 0\)[\s\S]*COALESCE\(CREDITED_AMOUNT, 0\)\) > 0/,
    );
    expect(query.sql).toContain('`contact_service` = ?');
    expect(query.bindings).toEqual(['customer', '2026-12-04']);
    expect(query.sql).not.toContain('having');
  });
});
