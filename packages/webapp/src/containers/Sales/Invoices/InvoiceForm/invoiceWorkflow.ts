import moment from 'moment';
import type { Customer } from '@bigcapital/sdk-ts';

export type InvoiceDocumentAction =
  | 'invoice-pdf'
  | 'invoice-preview'
  | 'packing-slip'
  | 'packing-slip-preview';

export type InvoiceAfterSaveAction = 'review-email' | InvoiceDocumentAction;

export function customerAddressText(
  customer: Customer,
  kind: 'billing' | 'shipping',
): string {
  const read = (suffix: string) =>
    String(
      (customer as unknown as Record<string, unknown>)[
        `${kind}Address${suffix}`
      ] || '',
    ).trim();
  const parts = [
    read('1'),
    read('2'),
    [read('City'), read('State'), read('Postcode')].filter(Boolean).join(' '),
    read('Country'),
    read('Phone'),
  ];
  if (kind === 'shipping' && !parts.some(Boolean)) return '';
  return [customer.displayName, ...parts].filter(Boolean).join('\n');
}

export function invoiceDueDate(
  invoiceDate: string,
  days: string,
): string | null {
  const date = moment(invoiceDate, 'YYYY-MM-DD', true);
  if (
    !date.isValid() ||
    days === '' ||
    !Number.isInteger(Number(days)) ||
    Number(days) < 0 ||
    Number(days) > 3650
  )
    return null;
  return date.add(Number(days), 'days').format('YYYY-MM-DD');
}
