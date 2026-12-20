import { BadRequestException, ConflictException } from '@nestjs/common';
import { monthlySettlement } from './monthlySettlement';

export interface Source {
  id: number;
  kind: 'bill' | 'memo';
  number: string;
  date: string;
  due: number;
  fee: number | null;
  partial: boolean;
  fractional?: boolean;
}
export type Preferences = {
  delivery: boolean;
  cod: boolean;
  rate: number;
  frequency: string;
  method: string;
};
export type Draft = {
  rows: (Source & {
    selected: boolean;
    credit: number;
    comment: string;
    warning: string;
  })[];
  date: string;
  reference: string;
  account: number;
  cod: boolean;
  rate: number;
  method: string;
  version: number;
};

const valid = (ok: boolean) => {
  if (!ok)
    throw new BadRequestException('Check the payment fields and amounts.');
};
const integer = (n: number) => Number.isSafeInteger(n) && n >= 0;
const flag = (v: any) => {
  valid(typeof v === 'boolean');
  return v as boolean;
};
const str = (v: any, max: number) => {
  valid(typeof v === 'string' && v.length <= max);
  return v as string;
};
const date = (v: any) => {
  valid(
    typeof v === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(v) &&
      Number.isFinite(Date.parse(v)) &&
      new Date(v).toISOString().slice(0, 10) === v,
  );
  return v as string;
};

export function settingsFrom(input: any): Preferences {
  const {
    delivery = false,
    cod = false,
    rate = 0,
    frequency = 'monthly',
    method = 'check',
  } = input || {};
  valid(integer(rate) && rate < 10000 && (!cod || rate > 0));
  valid(
    ['monthly', 'weekly', 'per invoice'].includes(frequency) &&
      ['check', 'bank transfer', 'cash'].includes(method),
  );
  return { delivery: flag(delivery), cod: flag(cod), rate, frequency, method };
}

export function draftFrom(input: any): Draft {
  valid(
    Array.isArray(input?.rows) &&
      input.rows.length <= 1000 &&
      integer(input.account) &&
      integer(input.version),
  );
  const { cod, rate, method } = settingsFrom(input);
  const seen = new Set<string>();
  const rows = input.rows.map((r: any) => {
    valid(
      r &&
        ['bill', 'memo'].includes(r.kind) &&
        integer(r.id) &&
        r.id > 0 &&
        integer(r.due) &&
        integer(r.credit) &&
        (r.fee === null || integer(r.fee)),
    );
    const key = r.kind + r.id;
    valid(!seen.has(key));
    seen.add(key);
    return {
      kind: r.kind,
      id: r.id,
      number: str(r.number, 255),
      date: date(r.date),
      due: r.due,
      fee: r.fee,
      partial: flag(r.partial),
      fractional: flag(r.fractional ?? false),
      selected: flag(r.selected),
      credit: r.credit,
      comment: str(r.comment, 500),
      warning: '',
    };
  });
  return {
    date: date(input.date),
    reference: str(input.reference, 64).trim(),
    account: input.account,
    version: input.version,
    cod,
    rate,
    method,
    rows,
  };
}
const same = (a: Source, b: Source) =>
  a.due === b.due &&
  a.number === b.number &&
  a.date === b.date &&
  a.fee === b.fee &&
  a.partial === b.partial &&
  !!a.fractional === !!b.fractional;

export function buildSheet(
  sources: Source[],
  settings: Preferences,
  previous?: Draft,
): Draft {
  const { cod, method, rate } = settings;
  const rows = sources.map((s) => {
    const old = previous?.rows.find((r) => r.id === s.id && r.kind === s.kind);
    const changed = old && !same(old, s);
    const auto = settings.delivery && s.kind === 'bill';
    const fee =
      auto && !s.partial && s.fee !== null && s.fee <= s.due ? s.fee : 0;
    const warning = s.fractional
      ? 'Balance includes a fraction of a cent. Review the original.'
      : changed
        ? 'Balance or invoice changed. Review before including.'
        : previous && !old
          ? 'New since draft'
          : s.partial
            ? 'Previously paid or credited. Check remaining balance.'
            : auto && !fee
              ? 'Verify delivery fee'
              : '';
    return {
      ...s,
      selected: s.fractional || changed ? false : (old?.selected ?? !previous),
      credit: !changed && old ? old.credit : s.kind === 'memo' ? s.due : fee,
      comment: old?.comment || '',
      warning,
    };
  });
  return {
    ...(previous || {
      date: new Date().toISOString().slice(0, 10),
      reference: '',
      account: 0,
      version: 0,
      cod,
      rate,
      method,
    }),
    rows,
  };
}

export function reviewSheet(draft: Draft, sources: Source[] = draft.rows) {
  const selected = draft.rows.filter((r) => r.selected);
  for (const r of selected) {
    const current = sources.find((s) => s.kind === r.kind && s.id === r.id);
    if (!current || !same(current, r))
      throw new ConflictException(
        'Invoice or memo changed. Reload and review the worksheet.',
      );
    valid(!current.fractional && r.credit <= r.due);
  }
  const ordered = selected.sort(
    (a, b) => a.date.localeCompare(b.date) || a.id - b.id,
  );
  return monthlySettlement(
    ordered.filter((r) => r.kind === 'bill'),
    ordered
      .filter((r) => r.kind === 'memo')
      .map((r) => ({ id: r.id, amount: r.credit })),
    draft.cod ? draft.rate : 0,
  );
}
