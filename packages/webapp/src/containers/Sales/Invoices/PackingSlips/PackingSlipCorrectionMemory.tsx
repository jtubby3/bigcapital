import React, { useState } from 'react';
import { Button, Callout, Dialog, Intent, Spinner } from '@blueprintjs/core';
import { useQuery } from '@tanstack/react-query';
import {
  InvoiceCandidate,
  packingSlipError,
  usePackingSlipApi,
  useRefreshPackingSlips,
} from './usePackingSlips';
import styles from './PackingSlips.module.scss';

interface CorrectionOption {
  key: string;
  kind: 'customer' | 'address';
  observed: string;
  corrected: string;
}
interface CorrectionOptions {
  slipVersion: number;
  invoiceId: number;
  invoiceFingerprint: string;
  options: CorrectionOption[];
}
interface CorrectionMemory extends CorrectionOption {
  id: number;
  customerName: string;
  sourceSlipId: number;
}

export function CorrectionChoices({
  slipId,
  version,
  invoice,
  value,
  onChange,
  disabled,
}: {
  slipId: number;
  version: number;
  invoice: InvoiceCandidate;
  value: string[];
  onChange: (keys: string[]) => void;
  disabled: boolean;
}) {
  const api = usePackingSlipApi();
  const query = useQuery<CorrectionOptions, Error>({
    queryKey: [
      ...api.queryKey,
      'correction-options',
      slipId,
      version,
      invoice.id,
      invoice.fingerprint,
    ],
    queryFn: ({ signal }) =>
      api.get(
        `/slips/${slipId}/correction-options?invoice_id=${invoice.id}`,
        signal,
      ),
    staleTime: 0,
    refetchOnMount: 'always',
  });
  if (query.isLoading) return <p>Checking available corrections…</p>;
  if (query.isError)
    return (
      <Callout intent={Intent.WARNING}>
        {packingSlipError(query.error)}{' '}
        <Button minimal onClick={() => query.refetch()}>
          Retry correction choices
        </Button>
      </Callout>
    );
  const data = query.data;
  if (
    !data ||
    data.slipVersion !== version ||
    data.invoiceId !== invoice.id ||
    data.invoiceFingerprint !== invoice.fingerprint
  )
    return (
      <Callout intent={Intent.WARNING}>
        Correction choices changed. Reopen review before remembering them.
      </Callout>
    );
  if (!data.options.length) return null;
  return (
    <fieldset disabled={disabled || query.isFetching}>
      <legend>Remember a correction</legend>
      <p>
        Select up to four corrections. Only selected corrections are saved when
        you confirm this invoice. Future scans still need independent invoice
        verification.
      </p>
      {data.options.map((option) => (
        <label key={option.key} style={{ display: 'block', marginBottom: 12 }}>
          <input
            type="checkbox"
            checked={value.includes(option.key)}
            disabled={!value.includes(option.key) && value.length >= 4}
            onChange={(event) =>
              onChange(
                event.target.checked
                  ? [...value, option.key]
                  : value.filter((key) => key !== option.key),
              )
            }
          />{' '}
          {option.kind === 'customer'
            ? 'Customer/contact label'
            : 'Delivery address wording'}
          : “{option.observed}” means “{option.corrected}”
        </label>
      ))}
    </fieldset>
  );
}

export function CorrectionMemoryDialog({
  canEdit,
  onClose,
}: {
  canEdit: boolean;
  onClose: () => void;
}) {
  const api = usePackingSlipApi(),
    refresh = useRefreshPackingSlips();
  const [busy, setBusy] = useState<number>();
  const [error, setError] = useState('');
  const memories = useQuery<CorrectionMemory[], Error>({
    queryKey: [...api.queryKey, 'correction-memories'],
    queryFn: ({ signal }) => api.get('/correction-memories', signal),
    staleTime: 0,
  });
  async function forget(id: number) {
    setBusy(id);
    setError('');
    try {
      await api.post(`/correction-memories/${id}/forget`);
      await refresh();
    } catch (error) {
      setError(packingSlipError(error));
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <Dialog
      isOpen
      title="Correction memory"
      onClose={busy ? undefined : onClose}
      canOutsideClickClose={!busy}
      canEscapeKeyClose={!busy}
      className={styles.reviewDialog}
    >
      <div className={styles.reviewFields} style={{ padding: 20 }}>
        <p>
          Corrections apply only while the customer and saved delivery details
          agree. Forgetting affects future matching and leaves existing
          attachments in place.
        </p>
        {memories.isLoading && <Spinner size={24} />}
        {memories.isError && (
          <Callout intent={Intent.DANGER}>
            {packingSlipError(memories.error)}{' '}
            <Button minimal onClick={() => memories.refetch()}>
              Retry
            </Button>
          </Callout>
        )}
        {memories.data?.length === 0 && (
          <p>
            No corrections remembered yet. Open Review invoice to save a printed
            correction when confirming a match.
          </p>
        )}
        {memories.data?.map((memory) => (
          <div className={styles.candidateHint} key={memory.id}>
            <strong>{memory.customerName}</strong>
            <p>
              {memory.kind === 'customer'
                ? 'Customer/contact label'
                : 'Delivery address wording'}
              : “{memory.observed}” means “{memory.corrected}”
            </p>
            {canEdit && (
              <Button
                disabled={!!busy}
                loading={busy === memory.id}
                onClick={() => forget(memory.id)}
              >
                Forget
              </Button>
            )}
          </div>
        ))}
        {error && (
          <Callout intent={Intent.DANGER} role="alert">
            {error}
          </Callout>
        )}
        <Button disabled={!!busy} onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}
