import React from 'react';
export type Settings = {
  frequency: string;
  method: string;
  cod: boolean;
  delivery: boolean;
  rate: number;
};
export type Line = {
  id: number;
  kind: 'bill' | 'memo';
  number: string;
  date: string;
  due: number;
  credit: number;
  comment: string;
  warning: string;
  selected: boolean;
  partial: boolean;
  fractional?: boolean;
};
export type Draft = {
  version: number;
  account: number;
  bank?: string;
  method: string;
  reference: string;
  date: string;
  cod: boolean;
  rate: number;
  rows: Line[];
};
export type Vendor = {
  id: number;
  name: string;
  company: string;
  active: boolean;
  supported: boolean;
  paid: boolean;
  settings: Settings;
  draft: Draft;
};
export type Dashboard = {
  vendors: Vendor[];
  accounts: { id: number; name: string }[];
  currency: string;
};
export const money = (n: number, currency: string) =>
  Number.isFinite(n)
    ? (n / 100).toLocaleString('en-US', { style: 'currency', currency })
    : '—';
export const formatDay = (date: string) =>
  date
    ? new Date(date + 'T12:00:00').toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : '—';

export function selectLine(row: Line, selected: boolean, saved: Line): Line {
  // Disabled credit fields cannot be corrected until the row is selected again.
  const credit =
    !selected && !Number.isSafeInteger(row.credit) ? saved.credit : row.credit;
  return { ...row, selected: selected && !row.fractional, credit };
}

export function totals(d: Draft) {
  let gross = 0,
    delivery = 0,
    memos = 0,
    bills = 0,
    invalid = false;
  for (const r of d.rows.filter((l) => l.selected)) {
    if (
      r.fractional ||
      !Number.isSafeInteger(r.credit) ||
      r.credit < 0 ||
      r.credit > r.due
    )
      invalid = true;
    if (r.kind === 'memo') {
      memos += r.credit;
      if (!r.credit) invalid = true;
    } else {
      bills++;
      gross += r.due;
      delivery += r.credit;
    }
  }
  const balance = gross - delivery - memos,
    discount = d.cod ? Math.round((balance * d.rate) / 10000) : 0,
    net = balance - discount;
  return {
    gross,
    delivery,
    memos,
    balance,
    discount,
    net,
    bills,
    invalid: invalid || !Number.isSafeInteger(net) || net <= 0,
  };
}
export function status(v: Vendor) {
  if (v.paid) return 'Paid';
  if (!v.active) return 'Inactive';
  if (!v.supported) return 'Currency review';
  if (!v.draft.rows.length) return 'No bills';
  if (v.settings.frequency !== 'monthly') return 'Needs review';
  if (v.draft.rows.some((r) => r.warning) || totals(v.draft).invalid)
    return 'Needs review';
  return v.draft.version ? 'Draft' : 'Ready to pay';
}

export function Remittance({
  paid,
  company,
  vendor,
  draft,
  currency,
  month,
}: {
  paid: boolean;
  company: string;
  vendor: string;
  draft: Draft;
  currency: string;
  month: string;
}) {
  const fmt = (n: number) => money(n, currency);
  const rows = draft.rows.filter((r) => r.selected);
  const t = totals(draft);
  return (
    <article className="mp-letter">
      {!paid && <span className="mp-watermark">DRAFT</span>}
      <header>
        <strong>{company}</strong>
        <span>
          {new Date(month + '-01T12:00:00').toLocaleDateString('en-US', {
            month: 'long',
            year: 'numeric',
          })}
        </span>
      </header>
      <h1>Remittance advice</h1>
      <section>
        <div>
          <small>Pay to</small>
          <b>{vendor}</b>
        </div>
        <div>
          <small>Payment date</small>
          {formatDay(draft.date)}
        </div>
        <div>
          <small>
            {draft.method === 'check' ? 'Check number' : 'Reference'}
          </small>
          <b>{draft.reference || 'Pending'}</b>
        </div>
      </section>
      <p>
        Please apply{' '}
        {draft.method === 'check' ? 'the enclosed check' : 'this payment'} to
        the invoices listed below.
      </p>
      <table>
        <thead>
          <tr>
            <th>Invoice #</th>
            <th>Open amount</th>
            <th>Delivery credit</th>
            <th>After credit</th>
          </tr>
        </thead>
        <tbody>
          {rows
            .filter((r) => r.kind === 'bill')
            .map((r) => (
              <tr key={r.id}>
                <td>{r.number}</td>
                <td>{fmt(r.due)}</td>
                <td>{fmt(-r.credit || 0)}</td>
                <td>{fmt(r.due - r.credit)}</td>
              </tr>
            ))}
          <tr>
            <th>Subtotal</th>
            <th>{fmt(t.gross)}</th>
            <th>{fmt(-t.delivery || 0)}</th>
            <th>{fmt(t.gross - t.delivery)}</th>
          </tr>
        </tbody>
      </table>
      <h3>Payment calculation</h3>
      <div>
        Invoices after delivery credits<span>{fmt(t.gross - t.delivery)}</span>
      </div>
      {rows
        .filter((r) => r.kind === 'memo')
        .map((r) => (
          <div key={r.id}>
            Credit memo {r.number}
            <span>{fmt(-r.credit)}</span>
          </div>
        ))}
      <div>
        <b>Balance after credits</b>
        <b>{fmt(t.balance)}</b>
      </div>
      {draft.cod && (
        <div>
          COD discount ({draft.rate / 100}%)<span>{fmt(-t.discount || 0)}</span>
        </div>
      )}
      <div className="mp-net">
        {draft.method === 'check' ? 'Check' : 'Payment'} amount
        <strong>{fmt(t.net)}</strong>
      </div>
      <footer>
        {company} · {draft.method} {draft.reference} · {currency}
      </footer>
    </article>
  );
}
