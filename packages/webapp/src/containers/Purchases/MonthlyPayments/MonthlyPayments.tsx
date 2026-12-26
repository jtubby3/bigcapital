import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Button, Callout, Dialog, Spinner } from '@blueprintjs/core';
import { useQueryClient } from '@tanstack/react-query';
import { useBill, useVendorCredit } from '@/hooks/query';
import { AttachmentPreviewDialog } from '@/containers/Attachments/AttachmentPreviewDialog';
import type { AttachmentFile } from '@/containers/Attachments/UploadAttachmentsPopoverContent';
import { useMonthlyApi, message } from './api';
import {
  Dashboard,
  Vendor,
  Line,
  Draft,
  formatDay,
  totals,
  money,
  status,
  selectLine,
  Remittance,
} from './worksheet';
import './monthly.scss';

function Documents({ line, close }: { line: Line; close: () => void }) {
  const bill = useBill(line.kind === 'bill' ? line.id : null);
  const memo = useVendorCredit(line.kind === 'memo' ? line.id : null);
  const [selected, select] = useState<AttachmentFile>();
  const query = line.kind === 'bill' ? bill : memo;
  const files =
    (query.data as { attachments?: AttachmentFile[] })?.attachments || [];
  const file = selected || (files.length === 1 ? files[0] : null);
  if (file) return <AttachmentPreviewDialog file={file} onClose={close} />;
  return (
    <Dialog isOpen title={'Attachments · ' + line.number} onClose={close}>
      <div style={{ padding: 20 }}>
        {query.isLoading ? (
          <Spinner />
        ) : query.isError ? (
          'Could not load attachments.'
        ) : files.length ? (
          files.map((f) => (
            <Button key={f.key} onClick={() => select(f)}>
              {f.originName}
            </Button>
          ))
        ) : (
          'No original document attached.'
        )}
      </div>
    </Dialog>
  );
}
const labels = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const now = new Date();
const start =
  now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
const filters = ['All vendors', 'Ready to pay', 'Needs review', 'Paid'];
const bucket = (s: string) =>
  ['Draft', 'Currency review'].includes(s) ? 'Needs review' : s;
function Directory({
  data,
  open,
}: {
  data: Dashboard;
  open: (id: number) => void;
}) {
  const [inactive, show] = useState(false),
    [filter, choose] = useState('All vendors');
  const list = data.vendors.filter((v) => v.active || v.paid || inactive);
  const subset = (key: string) =>
    list.filter((v) => key === 'All vendors' || bucket(status(v)) === key);
  const fmt = (value: number) => money(value, data.currency);
  return (
    <>
      <div className="mp-metrics">
        {filters.slice(1).map((label) => {
          const rows = subset(label);
          return (
            <button
              key={label}
              onClick={() => choose(label)}
              aria-pressed={filter === label}
            >
              <span>
                {label} · {rows.length}
              </span>
              <strong>
                {rows.some((v) => totals(v.draft).invalid || !v.supported)
                  ? '—'
                  : fmt(rows.reduce((n, v) => n + totals(v.draft).net, 0))}
              </strong>
            </button>
          );
        })}
      </div>
      <div className="mp-panel">
        <div className="mp-bar">
          <div className="mp-filters">
            {filters.map((f) => (
              <button
                key={f}
                aria-pressed={filter === f}
                onClick={() => choose(f)}
              >
                {f} · {subset(f).length}
              </button>
            ))}
          </div>
          <label>
            <input
              type="checkbox"
              checked={inactive}
              onChange={(e) => show(e.target.checked)}
            />{' '}
            Include inactive
          </label>
        </div>
        <div className="mp-scroll">
          <table>
            <thead>
              <tr>
                {[
                  'Vendor',
                  'Bills',
                  'Gross',
                  'Credits',
                  'Discount',
                  'Net payment',
                  'Status',
                  'Reference',
                ].map((x) => (
                  <th key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {subset(filter).map((v) => {
                const t = totals(v.draft),
                  s = status(v);
                const val = (n: number) =>
                  v.draft.rows.length && v.supported ? fmt(n) : '—';
                return (
                  <tr key={v.id} onClick={() => open(v.id)}>
                    <td>
                      <button className="mp-link">{v.name}</button>
                      {v.settings.frequency !== 'monthly' && (
                        <small>Payment schedule · {v.settings.frequency}</small>
                      )}
                    </td>
                    <td>{t.bills}</td>
                    <td>{val(t.gross)}</td>
                    <td>{val(t.delivery + t.memos)}</td>
                    <td>{val(t.discount)}</td>
                    <td>
                      <b>{t.invalid ? '—' : val(t.net)}</b>
                    </td>
                    <td>
                      <span className="mp-tag" data-state={bucket(s)}>
                        {s}
                      </span>
                    </td>
                    <td>{v.draft.reference || '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!subset(filter).length && <p>No vendors in this view.</p>}
        <p>
          Review amounts are provisional. Unpaid balances from earlier months
          are included.
        </p>
      </div>
    </>
  );
}

function Worksheet({
  data,
  v,
  month,
  reload,
  back,
  lock,
}: {
  data: Dashboard;
  v: Vendor;
  month: string;
  reload: () => void;
  back: () => void;
  lock: (busy: boolean) => void;
}) {
  const api = useMonthlyApi(),
    cache = useQueryClient();
  const [draft, set] = useState<Draft>(v.draft),
    [mode, view] = useState<'edit' | 'review' | 'paid'>(
      v.paid ? 'paid' : 'edit',
    );
  const [printing, preview] = useState(false),
    [line, inspect] = useState<Line>(),
    [error, fail] = useState(''),
    [posting, post] = useState(false);
  const [dirty, mark] = useState(false),
    [saving, save] = useState(false);
  const version = useRef(v.draft.version),
    latest = useRef(draft),
    saved = useRef(draft),
    postingRef = useRef(false);
  const path = '/' + month + '/' + v.id;
  const editable = mode === 'edit',
    t = totals(draft),
    fmt = (n: number) => money(n, data.currency);
  const check = draft.method === 'check';
  const label = check ? 'check' : 'payment';
  const selected = draft.rows.filter((r) => r.selected);
  const eligible = draft.rows.filter((r) => !r.fractional);
  const invalidDate =
    !draft.date ||
    draft.date.slice(0, 7) !== month ||
    selected.some((r) => r.date > draft.date);
  const incomplete =
    t.invalid || !draft.account || !draft.reference.trim() || invalidDate;
  const validInput = draft.rows.every(
    (r) => Number.isSafeInteger(r.credit) && r.credit >= 0,
  );
  const blocked = posting || saving || dirty;
  useEffect(() => {
    lock(blocked);
    return () => lock(false);
  }, [blocked, lock]);
  function update(p: Partial<Draft>) {
    if (!editable || posting) return;
    latest.current = { ...latest.current, ...p };
    set(latest.current);
    mark(true);
    fail('');
  }
  function include(checked: boolean, row?: Line) {
    update({
      rows: draft.rows.map((r, index) =>
        row && r !== row
          ? r
          : selectLine(r, checked, saved.current.rows[index]),
      ),
    });
  }
  function edit(row: Line, p: Partial<Line>) {
    update({ rows: draft.rows.map((r) => (r === row ? { ...r, ...p } : r)) });
  }
  useEffect(() => {
    if (!dirty || !validInput || saving || error) return;
    const timer = setTimeout(async () => {
      save(true);
      try {
        const res = await api.put(path, { ...draft, version: version.current });
        version.current = res.data.version;
        saved.current = draft;
        if (latest.current === draft) mark(false);
      } catch (e) {
        fail(message(e));
      } finally {
        save(false);
      }
    }, 450);
    return () => clearTimeout(timer);
  }, [draft, dirty, saving, validInput, error, api, path]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (ev: BeforeUnloadEvent) => {
      ev.preventDefault();
      ev.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  async function confirm() {
    if (postingRef.current || mode !== 'review' || incomplete || blocked)
      return;
    postingRef.current = true;
    post(true);
    fail('');
    try {
      await api.post(path + '/confirm', {
        ...draft,
        version: version.current,
        net: t.net,
      });
      void cache.invalidateQueries();
      reload();
    } catch (e) {
      fail(message(e));
      post(false);
      postingRef.current = false;
    }
  }
  if (!v.supported && !v.paid)
    return <Callout>Use Payments Made for foreign currency bills.</Callout>;
  if (!v.active && !v.paid) return <Callout>This vendor is inactive.</Callout>;
  if (!draft.rows.length)
    return <Callout>No open bills or credits through this month.</Callout>;
  const rowList = editable ? draft.rows : selected;
  return (
    <div className="mp-panel">
      <div className="mp-bar">
        <div>
          {editable ? (
            <label>
              <input
                type="checkbox"
                disabled={!eligible.length}
                checked={
                  eligible.length > 0 && eligible.every((r) => r.selected)
                }
                onChange={(e) => include(e.target.checked)}
              />{' '}
              Include all
            </label>
          ) : (
            <b>{v.paid ? 'Paid worksheet' : 'Review ' + label}</b>
          )}{' '}
          · {t.bills} selected bills
        </div>
        <span className="mp-tag">
          {v.paid
            ? 'Paid'
            : mode === 'review'
              ? 'Review'
              : saving
                ? 'Saving…'
                : dirty
                  ? 'Unsaved changes'
                  : version.current
                    ? 'Draft saved'
                    : 'Unpaid'}
        </span>
      </div>
      <div className="mp-scroll">
        <table>
          <thead>
            <tr>
              {[
                'Invoice #',
                'Invoice date',
                'Open amount',
                'Credit',
                'Total',
                'Comments',
              ].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rowList.map((r) => (
              <tr
                key={r.kind + r.id}
                className={r.selected ? '' : 'mp-omit'}
                onClick={(e) => {
                  if (!(e.target as Element).closest('input,label')) inspect(r);
                }}
              >
                <td>
                  {editable && (
                    <input
                      type="checkbox"
                      aria-label={'Include ' + r.number}
                      disabled={r.fractional}
                      checked={r.selected}
                      onChange={(e) => include(e.target.checked, r)}
                    />
                  )}{' '}
                  <button className="mp-link">{r.number}</button>
                  {r.kind === 'memo' && (
                    <small>Memo · {fmt(r.due)} available</small>
                  )}
                  {editable && r.warning && (
                    <small className="mp-warning">{r.warning}</small>
                  )}
                </td>
                <td>
                  {formatDay(r.date)}
                  {r.date.slice(0, 7) < month && <small>Prior month</small>}
                </td>
                <td>{fmt(r.kind === 'bill' ? r.due : 0)}</td>
                <td>
                  {editable ? (
                    <input
                      type="number"
                      key={r.selected ? 'editing' : 'excluded'}
                      className="mp-money"
                      aria-label={'Credit for ' + r.number}
                      min="0"
                      max={r.due / 100}
                      step=".01"
                      disabled={!r.selected}
                      defaultValue={(r.credit / 100).toFixed(2)}
                      onFocus={(e) => e.target.select()}
                      onChange={(e) =>
                        edit(r, {
                          credit: e.target.validity.valid
                            ? Math.round(e.target.valueAsNumber * 100)
                            : NaN,
                        })
                      }
                      onBlur={(e) => {
                        if (Number.isFinite(r.credit))
                          e.target.value = (r.credit / 100).toFixed(2);
                      }}
                    />
                  ) : (
                    fmt(r.credit)
                  )}
                </td>
                <td>
                  {r.selected
                    ? fmt((r.kind === 'bill' ? r.due : 0) - r.credit)
                    : '—'}
                </td>
                <td>
                  {editable ? (
                    <input
                      className="mp-comment"
                      aria-label={'Comments for ' + r.number}
                      value={r.comment}
                      disabled={!r.selected}
                      maxLength={500}
                      placeholder="Add comment"
                      onChange={(e) => edit(r, { comment: e.target.value })}
                    />
                  ) : (
                    <span className="mp-comment-text">{r.comment}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th>Total</th>
              <th />
              <th>{fmt(t.gross)}</th>
              <th>{fmt(t.delivery + t.memos)}</th>
              <th>{fmt(t.balance)}</th>
              <th />
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="mp-payment">
        <div className="mp-fields">
          <label>
            Paid via
            {editable ? (
              <select
                value={draft.method}
                onChange={(e) => update({ method: e.target.value })}
              >
                {['check', 'bank transfer', 'cash'].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            ) : (
              <b>{draft.method}</b>
            )}
          </label>
          <label>
            {check ? 'Check number' : 'Reference'}
            {editable ? (
              <input
                value={draft.reference}
                placeholder="Enter reference"
                maxLength={48}
                onChange={(e) => update({ reference: e.target.value })}
              />
            ) : (
              <b>{draft.reference}</b>
            )}
          </label>
          <label>
            Payment date
            {editable ? (
              <input
                type="date"
                value={draft.date}
                onChange={(e) => update({ date: e.target.value })}
              />
            ) : (
              <b>{formatDay(draft.date)}</b>
            )}
          </label>
          <label>
            Payment account
            {editable ? (
              <select
                value={draft.account}
                onChange={(e) => update({ account: Number(e.target.value) })}
              >
                <option value={0}>Select account</option>
                {data.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            ) : (
              <b>
                {draft.bank ||
                  data.accounts.find((a) => a.id === draft.account)?.name}
              </b>
            )}
          </label>
        </div>
        <div className="mp-summary">
          <div>
            After credits <span>{fmt(t.balance)}</span>
          </div>
          <div>
            <label>
              {editable && draft.rate > 0 && (
                <input
                  type="checkbox"
                  checked={draft.cod}
                  onChange={(e) => update({ cod: e.target.checked })}
                />
              )}{' '}
              COD discount {draft.rate > 0 ? draft.rate / 100 + '%' : ''}
            </label>
            <span>{fmt(-t.discount || 0)}</span>
          </div>
          <div className="mp-net">
            Net {label}
            <strong>{t.invalid ? '—' : fmt(t.net)}</strong>
          </div>
        </div>
      </div>
      {error && (
        <Callout intent="danger">
          {error}{' '}
          <Button disabled={saving || posting} onClick={reload}>
            Reload saved worksheet
          </Button>
        </Callout>
      )}
      {editable && (
        <p>
          {!validInput || t.invalid
            ? 'Check the credits and select bills with a positive net amount.'
            : invalidDate
              ? 'Select a date in this month on or after the selected documents.'
              : incomplete
                ? 'Enter the reference and payment account to review.'
                : 'Review before recording. No money will be sent.'}
        </p>
      )}
      {mode === 'review' && (
        <Callout intent="warning">
          Confirming records one payment of {fmt(t.net)} to {v.name} and settles
          the selected bills. This cannot be edited from Payments Made. No funds
          are sent.
        </Callout>
      )}
      <div className="mp-bar">
        <Button
          icon="print"
          disabled={posting || t.invalid || !draft.date}
          onClick={() => preview(true)}
        >
          Print remittance
        </Button>
        <div className="mp-actions">
          {editable && dirty && (
            <Button disabled={saving} onClick={reload}>
              Discard unsaved changes
            </Button>
          )}
          {editable && (
            <Button
              intent="primary"
              disabled={blocked || incomplete}
              onClick={() => view('review')}
            >
              Review {label}
            </Button>
          )}
          {mode === 'review' && (
            <>
              <Button disabled={posting} onClick={() => view('edit')}>
                Back to editing
              </Button>
              <Button intent="primary" loading={posting} onClick={confirm}>
                Confirm payment
              </Button>
            </>
          )}
          {v.paid && <Button onClick={back}>All vendor payments</Button>}
        </div>
      </div>
      {line && <Documents line={line} close={() => inspect(undefined)} />}
      {printing &&
        createPortal(
          <div
            className="mp-proof"
            role="dialog"
            aria-modal="true"
            aria-label="Print preview"
            onKeyDown={(e) => {
              if (e.key === 'Escape') preview(false);
            }}
          >
            <div className="mp-bar">
              <Button
                autoFocus
                icon="arrow-left"
                onClick={() => preview(false)}
              >
                Back to worksheet
              </Button>
              <span>
                {v.paid ? 'Remittance advice' : 'Draft preview'} · US Letter
              </span>
              <Button
                icon="print"
                intent="primary"
                onClick={() => window.print()}
              >
                Print / Save PDF
              </Button>
            </div>
            <Remittance
              paid={v.paid}
              company={v.company}
              vendor={v.name}
              draft={draft}
              currency={data.currency}
              month={month}
            />
          </div>,
          document.body,
        )}
    </div>
  );
}

export default function MonthlyPayments() {
  const api = useMonthlyApi();
  const [month, period] = useState(start),
    [id, select] = useState<number>(),
    [data, load] = useState<Dashboard>(),
    [error, fail] = useState(''),
    [busy, lock] = useState(false),
    [revision, bump] = useState(0);
  const reload = () => {
    load(undefined);
    bump((n) => n + 1);
  };
  useEffect(() => {
    let active = true;
    load(undefined);
    fail('');
    api
      .get<Dashboard>('/' + month)
      .then((r) => {
        if (active) load(r.data);
      })
      .catch((e) => {
        if (active) fail(message(e));
      });
    return () => {
      active = false;
    };
  }, [api, month, revision]);
  const v = data?.vendors.find((x) => x.id === id);
  const year = Number(month.slice(0, 4));
  const back = () => {
    select(undefined);
    reload();
  };
  return (
    <main className="mp-root">
      {id && (
        <Button minimal icon="arrow-left" disabled={busy} onClick={back}>
          All vendor payments
        </Button>
      )}
      <div className="mp-bar">
        <h1>{v?.name || 'Monthly vendor payments'}</h1>
        <div className="mp-actions">
          <Button
            small
            icon="chevron-left"
            aria-label="Previous year"
            disabled={busy || year <= 2000}
            onClick={() => period(year - 1 + month.slice(4))}
          />
          <b>{year}</b>
          <Button
            small
            icon="chevron-right"
            aria-label="Next year"
            disabled={busy || year >= 2099}
            onClick={() => period(year + 1 + month.slice(4))}
          />
        </div>
      </div>
      <div className="mp-months">
        {labels.map((name, i) => {
          const key = year + '-' + String(i + 1).padStart(2, '0');
          return (
            <button
              disabled={busy}
              key={name}
              aria-pressed={key === month}
              onClick={() => period(key)}
            >
              {name}
            </button>
          );
        })}
      </div>
      {error ? (
        <Callout intent="danger">
          {error} <Button onClick={reload}>Retry</Button>
        </Callout>
      ) : !data ? (
        <Spinner />
      ) : v ? (
        <Worksheet
          key={month + ':' + v.id}
          v={v}
          data={data}
          month={month}
          back={back}
          lock={lock}
          reload={reload}
        />
      ) : (
        <Directory data={data} open={select} />
      )}
    </main>
  );
}
