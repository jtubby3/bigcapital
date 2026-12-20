import React, { useState, useEffect } from 'react';
import { Button, Callout, Spinner } from '@blueprintjs/core';
import { useMonthlyApi, message } from './api';
import type { Settings } from './worksheet';
import './monthly.scss';
export function VendorPaymentSettings({ id }: { id: number }) {
  const api = useMonthlyApi();
  const [s, set] = useState<Settings>(),
    [error, fail] = useState(''),
    [busy, loading] = useState(false),
    [saved, done] = useState(false);
  useEffect(() => {
    let active = true;
    api
      .get<Settings>('/settings/' + id)
      .then((res) => {
        if (active) set(res.data);
      })
      .catch((e) => {
        if (active) fail(message(e));
      });
    return () => {
      active = false;
    };
  }, [api, id]);
  if (!s)
    return error ? <Callout intent="danger">{error}</Callout> : <Spinner />;
  function change(p: Partial<Settings>) {
    set((prev) => ({ ...prev!, ...p }));
    done(false);
  }
  async function save() {
    loading(true);
    fail('');
    try {
      await api.put('/settings/' + id, s);
      done(true);
    } catch (e) {
      fail(message(e));
    } finally {
      loading(false);
    }
  }
  return (
    <div className="mp-settings">
      <fieldset disabled={busy}>
        <div className="mp-fields">
          <label>
            Frequency
            <select
              value={s.frequency}
              onChange={(e) => change({ frequency: e.target.value })}
            >
              <option value="monthly">Monthly</option>
              <option value="weekly">Weekly</option>
              <option value="per invoice">Per invoice</option>
            </select>
          </label>
          <label>
            Payment method
            <select
              value={s.method}
              onChange={(e) => change({ method: e.target.value })}
            >
              <option value="check">Check</option>
              <option value="bank transfer">Bank transfer</option>
              <option value="cash">Cash</option>
            </select>
          </label>
        </div>
        <label>
          <input
            type="checkbox"
            checked={s.delivery}
            onChange={(e) => change({ delivery: e.target.checked })}
          />{' '}
          Auto-fill delivery credits
        </label>
        <p>
          Use each bill’s delivery charge. You can change it before paying.
          Missing or previously credited charges are flagged for review.
        </p>
        <label>
          <input
            type="checkbox"
            checked={s.cod}
            onChange={(e) => change({ cod: e.target.checked })}
          />{' '}
          Apply COD discount after credits
        </label>
        {s.cod && (
          <label>
            Discount rate (%){' '}
            <input
              type="number"
              min="0.01"
              max="99.99"
              step="0.01"
              defaultValue={s.rate / 100}
              onChange={(e) =>
                change({ rate: Math.round(e.target.valueAsNumber * 100) })
              }
            />
          </label>
        )}
        <p>
          Defaults apply to new worksheets. Existing drafts keep their values.
        </p>
        {error && <Callout intent="danger">{error}</Callout>}
        <Button
          intent="primary"
          disabled={s.cod && (!s.rate || s.rate < 1 || s.rate >= 10000)}
          loading={busy}
          onClick={save}
        >
          Save settings
        </Button>{' '}
        {saved && 'Settings saved'}
      </fieldset>
    </div>
  );
}
