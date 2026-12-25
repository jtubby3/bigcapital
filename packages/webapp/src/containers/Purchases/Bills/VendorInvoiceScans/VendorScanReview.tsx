import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Button,
  ButtonGroup,
  Callout,
  Dialog,
  DialogBody,
  DialogFooter,
  Tag,
  FormGroup,
  InputGroup,
  TextArea,
} from '@blueprintjs/core';
import { isEqual } from 'lodash';
import { Prompt } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { VendorScanOptionPicker, Picker } from './VendorScanOptionPicker';
import { VendorScanSource, PageSelection } from './VendorScanSource';
import {
  ItemSuggestion,
  LineConfidence,
  Option,
  PurchasePreview,
  Review,
  Scan,
  ScanLine,
  scanError,
  useVendorScanApi,
} from './useVendorInvoiceScans';
import {
  assignProduct,
  bulkMatches,
  confirmProduct,
  currentRememberedIndexes,
  rememberProduct,
} from './bulkMatches';
import { adjustShipping } from './invoiceTotals';
import styles from './VendorInvoiceScans.module.scss';

const makeLine = (): ScanLine => ({
  code: '',
  description: '',
  billing_unit: 'CS',
  pack: '',
  shipped: '',
  unit_price: '',
  amount: '',
  confirmed: false,
  remember: false,
  cases_per_unit: '1',
});

function Input({
  label,
  value,
  onChange,
  type = 'text',
  decimal = false,
  multiline = false,
}: {
  label: string;
  value?: string;
  onChange: (value: string) => void;
  type?: 'text' | 'date';
  decimal?: boolean;
  multiline?: boolean;
}) {
  const id = useId();
  return (
    <FormGroup className={styles.field} label={label} labelFor={id}>
      {multiline ? (
        <TextArea
          id={id}
          fill
          rows={3}
          value={value || ''}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <InputGroup
          id={id}
          type={type}
          value={value || ''}
          inputMode={decimal ? 'decimal' : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </FormGroup>
  );
}

function SelectField({
  label,
  value,
  onClick,
}: {
  label: string;
  value?: string | number | null;
  onClick: () => void;
}) {
  return (
    <div className={styles.field}>
      <span className={styles.fieldLabel}>
        {label.charAt(0).toUpperCase() + label.slice(1)}
      </span>
      <Button
        alignText="left"
        rightIcon="caret-down"
        onClick={onClick}
        fill
        aria-label={value ? `Change ${label}: ${value}` : `Choose ${label}`}
      >
        {value || `Choose ${label}`}
      </Button>
    </div>
  );
}

function Check({
  children,
  checked,
  onChange,
  disabled,
  describedBy,
  mixed = false,
}: {
  children: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  describedBy?: string;
  mixed?: boolean;
}) {
  return (
    <label className={styles.check}>
      <input
        type="checkbox"
        ref={(input) => {
          if (input) input.indeterminate = mixed;
        }}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        disabled={disabled}
        aria-describedby={describedBy}
      />
      <span>{children}</span>
    </label>
  );
}

function money(value: string | number, currency: string) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return String(value);
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
    }).format(amount);
  } catch {
    return amount.toFixed(2);
  }
}

function caseValues(line: ScanLine) {
  const shipped = Number(line.shipped);
  const perUnit = Number(line.cases_per_unit);
  const unitPrice = Number(line.unit_price);
  if (
    !line.shipped ||
    !line.unit_price ||
    shipped <= 0 ||
    perUnit <= 0 ||
    ![shipped, perUnit, unitPrice].every(Number.isFinite)
  )
    return null;
  return {
    quantity: Number((shipped * perUnit).toFixed(6)),
    cost: unitPrice / perUnit,
  };
}

const confidenceChecks = [
  ['product', 'Vendor code matches the inventory item'],
  ['packaging', 'Billing unit and pack match the saved product'],
  ['conversion', 'Case conversion is verified'],
  ['amounts', 'Quantity × price matches the line total'],
  ['scan', 'Original scan has no warnings or substitutions'],
] as const;

function ConfidenceDetails({ score }: { score: LineConfidence }) {
  return (
    <details className={styles.confidenceDetails}>
      <summary>
        {score.percent}% confidence ·{' '}
        {confidenceChecks.filter(([key]) => score[key]).length} of{' '}
        {confidenceChecks.length} checks passed
      </summary>
      <ul>
        {confidenceChecks.map(([key, label]) => (
          <li key={key}>
            <span
              className={score[key] ? styles.confirmed : styles.needsReview}
            >
              {score[key] ? 'Passed' : 'Check'}
            </span>
            {label}
          </li>
        ))}
      </ul>
      <p>
        Each check counts equally. The percentage shows how many passed. You
        still decide which matches to confirm.
      </p>
    </details>
  );
}

export function VendorScanReview({
  scan,
  onChange,
  onRefresh,
  openBill,
  busy,
  run,
}: {
  scan: Scan & { review: Review };
  onChange: (scan: Scan) => void;
  onRefresh: () => void;
  openBill: (billId: number) => void;
  busy: boolean;
  run: (action: () => Promise<void>) => Promise<void>;
}) {
  const { http, key } = useVendorScanApi();
  const [saved, setSaved] = useState(scan);
  const [review, setReview] = useState(scan.review);
  const [preview, setPreview] = useState<PurchasePreview>();
  const [cancelVersion, setCancelVersion] = useState<number>();
  const [saving, setSaving] = useState(false);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const [picker, setPicker] = useState<Picker>();
  const [selection, setSelection] = useState<PageSelection>();
  const [selectedIndex, setLineIndex] = useState(0);
  const [reviewOnly, setReviewOnly] = useState(false);
  const [names, setNames] = useState<
    Partial<
      Record<
        'warehouse_id' | 'branch_id' | 'shipping_item_id' | 'tax_rate_id',
        string
      >
    >
  >({});
  const [enteredTotal, setEnteredTotal] = useState<string>();
  const beforeShipping =
    enteredTotal ??
    adjustShipping(saved.review.total, saved.review.shipping, 'exclude');
  const amountsChanged =
    enteredTotal !== undefined || review.shipping !== saved.review.shipping;
  const billTotal = amountsChanged
    ? beforeShipping === null
      ? null
      : adjustShipping(beforeShipping, review.shipping, 'include')
    : review.total;
  const invalidAmounts = billTotal === null || beforeShipping === null;
  const dirty = review !== saved.review || enteredTotal !== undefined;
  const stale = scan.version !== saved.version;
  const stockHelpId = useId();
  const matchProgressId = useId();
  const bulkHelpId = useId();
  const suggestionsId = useId();
  const lineEditor = useRef<HTMLDivElement>(null);
  const lineList = useRef<HTMLUListElement>(null);
  // Verification belongs to the saved version. Editing any row replaces
  // its object, so it cannot inherit eligibility from an earlier selection.
  const scores = review.lines.map((entry, index) => {
    const original = saved.review.lines[index];
    if (entry.removed || !entry.item_id) return null;
    if (
      stale ||
      !original ||
      review.vendor_id !== saved.review.vendor_id ||
      entry.item_id !== original.item_id ||
      entry.code !== original.code ||
      entry.description !== original.description ||
      entry.billing_unit !== original.billing_unit ||
      entry.pack !== original.pack ||
      entry.cases_per_unit !== original.cases_per_unit ||
      entry.shipped !== original.shipped ||
      entry.unit_price !== original.unit_price ||
      entry.amount !== original.amount
    )
      return undefined;
    return scan.line_confidence?.[index] ?? null;
  });
  const verified = new Set(!stale ? scan.verified_line_indexes : []);
  const statuses = review.lines.map((entry, index) => {
    if (entry.removed) return 'Removed';
    if (!entry.item_id) return 'Unmatched';
    if (entry.confirmed && Number(entry.cases_per_unit) > 0) return 'Confirmed';
    if (
      !entry.confirmed &&
      verified.has(index) &&
      review.vendor_id === saved.review.vendor_id &&
      entry === saved.review.lines[index]
    )
      return 'Matched';
    return 'Needs review';
  });
  const matchedCount = statuses.filter((status) => status === 'Matched').length;
  const exceptions = statuses.flatMap((status, index) =>
    status === 'Needs review' || status === 'Unmatched' ? [index] : [],
  );
  const visible = reviewOnly
    ? exceptions
    : review.lines.map((_, index) => index);
  const lineIndex = visible.includes(selectedIndex)
    ? selectedIndex
    : (visible[0] ?? -1);
  const position = visible.indexOf(lineIndex);
  const line = review.lines[lineIndex];
  useEffect(() => {
    if (lineIndex >= 0 && selectedIndex !== lineIndex) selectLine(lineIndex);
  }, [selectedIndex, lineIndex]);
  const code = line?.code.trim() || '';
  const description = line?.description.trim() || '';
  const [search, setSearch] = useState({ code, description });
  useEffect(() => {
    const timeout = setTimeout(() => setSearch({ code, description }), 180);
    return () => clearTimeout(timeout);
  }, [code, description]);
  const showSuggestions =
    !busy &&
    !stale &&
    !line?.removed &&
    !line?.item_id &&
    Boolean(code || description);
  const searchCurrent =
    search.code === code && search.description === description;
  const suggestionParams = {
    ...search,
    pack: line?.pack?.trim() || '',
    unit: line?.billing_unit?.trim() || '',
    vendor: review.vendor_id || 0,
  };
  const suggestions = useQuery({
    queryKey: [...key, 'suggestions', scan.id, saved.version, suggestionParams],
    queryFn: async ({ signal }) =>
      (
        await http.get<ItemSuggestion[]>(`/${scan.id}/suggestions`, {
          params: suggestionParams,
          signal,
        })
      ).data,
    enabled: showSuggestions && searchCurrent,
    staleTime: 60_000,
    retry: false,
  });
  useEffect(() => {
    if (preview) {
      previewHeading.current?.focus({ preventScroll: true });
      previewHeading.current?.scrollIntoView({ block: 'center' });
    }
  }, [preview]);

  const savedLine = saved.review.lines[lineIndex];
  const unsavedMatch =
    !line?.removed &&
    line?.confirmed &&
    (!savedLine?.confirmed || line.item_id !== savedLine.item_id);

  useEffect(() => {
    if (!dirty && stale) reset(scan);
  }, [dirty, stale, scan]);
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);

  function reset(value: Scan & { review: Review }) {
    setEnteredTotal(undefined);
    setSaved(value);
    setReview(value.review);
    setPreview(undefined);
    setNames({});
    setLineIndex((index) =>
      Math.min(index, Math.max(value.review.lines.length - 1, 0)),
    );
  }

  function update(patch: Partial<Review>) {
    setReview((current) => ({ ...current, ...patch }));
    setPreview(undefined);
  }

  function patchLine(patch: Partial<ScanLine>) {
    update({
      lines: review.lines.map((entry, index) =>
        index === lineIndex
          ? {
              ...entry,
              ...patch,
              ...(patch.confirmed === false ? { remember: false } : {}),
            }
          : entry,
      ),
    });
  }

  function selectLine(index: number, lines = review.lines) {
    setLineIndex(index);
    const entry = lines[index];
    if (entry?.file_id && entry.page) {
      setSelection({ fileId: entry.file_id, page: entry.page });
    }
  }

  function toggleRemoval(index: number) {
    update({
      lines: review.lines.map((entry, position) =>
        position === index ? { ...entry, removed: !entry.removed } : entry,
      ),
    });
  }

  function stepLine(index: number) {
    selectLine(index);
    const list = lineList.current;
    const entry = list?.children.item(visible.indexOf(index));
    if (!list || !entry) return;
    const listRect = list.getBoundingClientRect();
    const entryRect = entry.getBoundingClientRect();
    if (entryRect.top < listRect.top) {
      list.scrollTop += entryRect.top - listRect.top;
    } else if (entryRect.bottom > listRect.bottom) {
      list.scrollTop += entryRect.bottom - listRect.bottom;
    }
  }

  function applyBulk(lines: ScanLine[]) {
    const next = { ...review, lines };
    setReview(isEqual(next, saved.review) ? saved.review : next);
    setPreview(undefined);
  }

  function confirmVerified() {
    if (busy || stale || !matchedCount) return;
    update({
      lines: review.lines.map((entry, index) =>
        statuses[index] === 'Matched' ? confirmProduct(entry, true) : entry,
      ),
    });
  }

  function chooseVendor() {
    setPicker({
      kind: 'vendor',
      label: 'Choose vendor',
      choose: (vendor) => {
        if (!vendor) return;
        if (vendor.id === review.vendor_id) {
          update({ vendor_name: vendor.name });
          return;
        }
        update({
          vendor_id: vendor.id,
          vendor_name: vendor.name,
          receipt_checked: false,
          lines: review.lines.map((entry) => ({
            ...entry,
            item_id: null,
            item_name: undefined,
            confirmed: false,
            remember: false,
            cases_per_unit: '',
          })),
        });
      },
    });
  }

  function selectItem(item: Option | null) {
    if (!item || item.id === line.item_id) return;
    patchLine(assignProduct(line, item));
  }

  function chooseItem() {
    setPicker({
      kind: 'item',
      label: 'Choose inventory item',
      currentItem: line.item_id
        ? { id: line.item_id, name: line.item_name || `#${line.item_id}` }
        : undefined,
      choose: selectItem,
    });
  }

  function chooseField(
    field: keyof typeof names,
    kind: Picker['kind'],
    label: string,
  ) {
    setPicker({
      kind,
      label: `Choose ${label}`,
      canClear: true,
      choose: (option) => {
        update({ [field]: option?.id ?? null });
        setNames((current) => ({ ...current, [field]: option?.name }));
      },
    });
  }

  async function save() {
    if (billTotal === null || beforeShipping === null) return;
    setSaving(true);
    try {
      const { data } = await http.put<Scan & { review: Review }>(
        `/${scan.id}`,
        {
          version: saved.version,
          review: { ...review, lines: bulk.linesForSave, total: billTotal },
        },
      );
      setEnteredTotal(undefined);
      setSaved(data);
      setReview(data.review);
      onChange(data);
    } finally {
      setSaving(false);
    }
  }

  async function cancelScan() {
    if (busy || stale || cancelVersion !== scan.version) return;
    setCancelVersion(undefined);
    await run(async () => {
      const { data } = await http.post<Scan>(`/${scan.id}/cancel`, {
        version: cancelVersion,
      });
      onChange(data);
    });
  }

  async function checkPurchase() {
    await run(async () => {
      if (dirty) await save();
      const response = await http.get<PurchasePreview>(`/${scan.id}/preview`);
      setPreview(response.data);
    });
  }

  async function postPurchase() {
    if (dirty || stale || !preview?.ready || !preview.token) return;
    await run(async () => {
      try {
        const { data } = await http.post<Scan>(`/${scan.id}/post`, {
          version: saved.version,
          preview_token: preview.token,
        });
        onChange(data);
      } catch (error) {
        // A timeout can occur after the committed bill. Refetch before offering another post.
        setPreview(undefined);
        onRefresh();
        throw error;
      }
    });
  }

  const values = line && caseValues(line);
  const selectedScore = scores[lineIndex];
  const activeLines = review.lines.filter((entry) => !entry.removed);
  const removedCount = review.lines.length - activeLines.length;
  const bulk = bulkMatches(
    review,
    saved.review,
    currentRememberedIndexes(scan, saved),
  );
  const { confirmed } = bulk;
  const allConfirmed = bulk.products > 0 && confirmed === bulk.products;
  return (
    <>
      <Prompt
        when={dirty}
        message="You have unsaved invoice edits. Leave this review?"
      />
      <section className={styles.draftBar} aria-label="Draft actions">
        <span role="status" aria-live="polite">
          {saving ? (
            <Tag icon="time">Saving draft…</Tag>
          ) : dirty ? (
            <Tag intent="warning" minimal icon="edit">
              Unsaved changes
            </Tag>
          ) : (
            <Tag intent="success" minimal icon="tick-circle">
              Draft saved
            </Tag>
          )}
        </span>
        <div className={styles.draftButtons}>
          <Button
            minimal
            intent="danger"
            disabled={busy || stale}
            onClick={() => setCancelVersion(saved.version)}
          >
            Cancel Scan
          </Button>
          <Button
            icon="floppy-disk"
            disabled={busy || stale || !dirty || invalidAmounts}
            onClick={() => run(save)}
          >
            Save Draft
          </Button>
          <Button
            intent="primary"
            icon="eye-open"
            disabled={busy || stale || invalidAmounts}
            onClick={checkPurchase}
          >
            Preview Purchase
          </Button>
        </div>
      </section>
      <Dialog
        isOpen={cancelVersion !== undefined}
        onClose={() => setCancelVersion(undefined)}
        title="Cancel this scan?"
        style={{
          width: 440,
          maxWidth: 'calc(100vw - 32px)',
          overflowWrap: 'anywhere',
        }}
      >
        <DialogBody>
          {cancelVersion !== scan.version ? (
            <p>
              This scan changed. Close this dialog and review the latest
              version.
            </p>
          ) : (
            <>
              <p>
                <strong>{scan.name || `Scan #${scan.id}`}</strong> will be
                marked as cancelled in Recent scans. No bill will be created.
                Inventory and previously saved vendor matches will stay
                unchanged.
              </p>
              {dirty && (
                <p>
                  <strong>Unsaved changes will be lost.</strong>
                </p>
              )}
            </>
          )}
        </DialogBody>
        <DialogFooter
          actions={
            <>
              <Button onClick={() => setCancelVersion(undefined)}>
                Keep reviewing
              </Button>
              <Button
                intent="danger"
                disabled={busy || stale || cancelVersion !== scan.version}
                onClick={cancelScan}
              >
                Cancel Scan
              </Button>
            </>
          }
        />
      </Dialog>
      {stale && dirty && (
        <Callout intent="warning" role="alert">
          This review changed in Big Capital or Telegram. Reload the saved
          review to continue.
          <Button onClick={() => reset(scan)}>
            Discard my edits and reload
          </Button>
        </Callout>
      )}
      {review.warnings.length > 0 && (
        <Callout
          className={styles.spaced}
          intent="warning"
          title="Check against the original invoice"
        >
          <ul>
            {review.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </Callout>
      )}
      <div className={styles.reviewLayout}>
        <div className={styles.document}>
          <VendorScanSource
            scanId={scan.id}
            files={scan.files}
            selection={selection}
            onSelect={setSelection}
          />
        </div>
        <fieldset className={styles.editor} disabled={busy || stale}>
          <section className={styles.panel} aria-label="Invoice items">
            <div className={styles.row}>
              <h3>Invoice items</h3>
              <Button
                icon="add"
                onClick={() => {
                  setLineIndex(review.lines.length);
                  update({ lines: [...review.lines, makeLine()] });
                }}
              >
                Add line
              </Button>
            </div>
            {removedCount > 0 && (
              <p className={styles.draftHint}>
                {removedCount} {removedCount === 1 ? 'line is' : 'lines are'}{' '}
                marked removed and excluded from the purchase. Use Undo removal
                on a row to restore it.
              </p>
            )}
            {review.lines.length > 0 && (
              <>
                <div className={styles.progress}>
                  <p id={matchProgressId}>
                    {confirmed} of {activeLines.length} matches confirmed
                  </p>
                  <progress
                    aria-labelledby={matchProgressId}
                    value={confirmed}
                    max={Math.max(1, activeLines.length)}
                  />
                </div>
                <div className={styles.matchActions}>
                  <div className={styles.row}>
                    <span role="status">
                      {matchedCount} matched · {exceptions.length} to review
                    </span>
                    <Button
                      icon="tick-circle"
                      intent="success"
                      outlined
                      disabled={!matchedCount || busy || stale}
                      onClick={confirmVerified}
                    >
                      Confirm all verified matches
                    </Button>
                  </div>
                  <div
                    className={styles.bulkMatches}
                    role="group"
                    aria-label="Entire invoice"
                  >
                    <div className={styles.bulkOptions}>
                      <Check
                        checked={allConfirmed}
                        mixed={confirmed > 0 && !allConfirmed}
                        disabled={
                          !bulk.products || (allConfirmed && !bulk.canUndo)
                        }
                        describedBy={bulkHelpId}
                        onChange={(checked) => applyBulk(bulk.confirm(checked))}
                      >
                        Confirm all product matches
                        <span aria-hidden="true">
                          {' '}
                          · {confirmed}/{bulk.products}
                        </span>
                      </Check>
                      <Check
                        checked={
                          bulk.codeCount > 0 &&
                          bulk.remembered === bulk.codeCount
                        }
                        mixed={
                          bulk.remembered > 0 &&
                          bulk.remembered < bulk.codeCount
                        }
                        disabled={!bulk.eligible}
                        describedBy={bulkHelpId}
                        onChange={(checked) =>
                          applyBulk(
                            bulk.remember(
                              checked && bulk.pending < bulk.eligible,
                            ),
                          )
                        }
                      >
                        Remember all vendor codes
                        <span aria-hidden="true">
                          {' '}
                          · {bulk.remembered}/{bulk.codeCount}
                        </span>
                      </Check>
                    </div>
                    <div id={bulkHelpId}>
                      <p>
                        Confirm all includes items that need review. Saving
                        remembers new confirmations for this vendor by default.
                        Uncheck Remember for a one-time match.
                      </p>
                      {bulk.stored.size > 0 && (
                        <p role="status">
                          {bulk.stored.size}{' '}
                          {bulk.stored.size === 1
                            ? 'vendor code saved'
                            : 'vendor codes saved'}{' '}
                          for future invoices.
                        </p>
                      )}
                      {bulk.pending > 0 && (
                        <p>
                          Save Draft or Preview Purchase will save these vendor
                          codes for future invoices.
                        </p>
                      )}
                      {bulk.conflicts > 0 && (
                        <p>
                          Conflicting vendor codes are skipped. Check the
                          products and pack sizes on those lines.
                        </p>
                      )}
                    </div>
                  </div>
                  <Check checked={reviewOnly} onChange={setReviewOnly}>
                    Show only items needing review
                  </Check>
                </div>
              </>
            )}
            {line ? (
              <>
                <ul
                  className={styles.lineList}
                  aria-label="Invoice item lines"
                  ref={lineList}
                >
                  {visible.map((index) => {
                    const entry = review.lines[index];
                    const status = statuses[index];
                    return (
                      <li
                        key={index}
                        className={
                          entry.removed ? styles.removedLine : undefined
                        }
                      >
                        <button
                          type="button"
                          className={styles.selectLine}
                          aria-pressed={lineIndex === index}
                          onClick={(event) => {
                            selectLine(index);
                            if (event.detail === 0) lineEditor.current?.focus();
                          }}
                        >
                          <span className={styles.itemText}>
                            <strong>
                              {entry.description || entry.code || 'New line'}
                            </strong>
                            <small>
                              {entry.code || 'No vendor code'}
                              {entry.shipped &&
                                ` · Qty ${entry.shipped} ${entry.billing_unit}`}
                              {entry.amount &&
                                ` · ${money(entry.amount, review.currency)}`}
                            </small>
                          </span>
                          <span className={styles.rowAssessment}>
                            <span
                              className={
                                status === 'Matched' || status === 'Confirmed'
                                  ? styles.confirmed
                                  : status === 'Needs review'
                                    ? styles.needsReview
                                    : status === 'Unmatched'
                                      ? styles.unmatched
                                      : styles.lineStatus
                              }
                            >
                              {status}
                            </span>
                            {!entry.removed && (
                              <span className={styles.confidenceLabel}>
                                {scores[index]
                                  ? `${scores[index]?.percent}% confidence`
                                  : scores[index] === undefined
                                    ? 'Pending'
                                    : 'No score'}
                              </span>
                            )}
                          </span>
                        </button>
                        <Button
                          minimal
                          icon={entry.removed ? 'undo' : 'trash'}
                          intent={entry.removed ? 'none' : 'danger'}
                          aria-label={`${entry.removed ? 'Undo removal of' : 'Remove'} line ${index + 1}${entry.code ? ` · ${entry.code}` : ''}`}
                          onClick={() => toggleRemoval(index)}
                        >
                          {entry.removed ? 'Undo removal' : undefined}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
                <div
                  className={styles.lineEditor}
                  ref={lineEditor}
                  role="group"
                  aria-label="Selected invoice item"
                  tabIndex={-1}
                >
                  <div className={styles.row}>
                    <h4>
                      Line {lineIndex + 1}
                      {line.code && ` · ${line.code}`}
                    </h4>
                    <div className={styles.actions}>
                      <Button
                        icon={line.removed ? 'undo' : 'trash'}
                        intent={line.removed ? 'none' : 'danger'}
                        minimal
                        onClick={() => toggleRemoval(lineIndex)}
                      >
                        {line.removed ? 'Undo removal' : 'Remove line'}
                      </Button>
                      <ButtonGroup>
                        <Button
                          small
                          icon="chevron-left"
                          aria-label="Previous item"
                          disabled={position === 0}
                          onClick={() => stepLine(visible[position - 1])}
                        />
                        <Button
                          small
                          icon="chevron-right"
                          aria-label="Next item"
                          disabled={position === visible.length - 1}
                          onClick={() => stepLine(visible[position + 1])}
                        />
                      </ButtonGroup>
                    </div>
                  </div>
                  {line.removed && (
                    <p role="status">
                      Removed from this purchase. Undo removal to include it
                      again.
                    </p>
                  )}
                  <fieldset
                    disabled={!!line.removed}
                    className={styles.lineFields}
                  >
                    <p className={styles.selectedDescription}>
                      {line.description || 'New invoice line'}
                    </p>
                    {!line.removed &&
                      (selectedScore ? (
                        <ConfidenceDetails score={selectedScore} />
                      ) : (
                        <p className={styles.draftHint}>
                          {selectedScore === undefined
                            ? stale
                              ? 'Reload the latest draft to see confidence.'
                              : 'Save Draft to update confidence.'
                            : 'No score yet. Confidence requires a known vendor code linked to this inventory item.'}
                        </p>
                      ))}
                    {statuses[lineIndex] === 'Needs review' &&
                      !Number(line.cases_per_unit) && (
                        <Callout className={styles.spaced} intent="warning">
                          Verify how many inventory cases each billed unit
                          represents.
                        </Callout>
                      )}
                    {line.attention && (
                      <Callout className={styles.spaced} intent="warning">
                        {line.attention}
                      </Callout>
                    )}
                    {showSuggestions && (
                      <section
                        className={styles.suggestions}
                        aria-labelledby={suggestionsId}
                      >
                        <h5 id={suggestionsId}>Suggested inventory items</h5>
                        {!searchCurrent || suggestions.isPending ? (
                          <p role="status">Finding suggestions…</p>
                        ) : suggestions.isError ? (
                          <p role="status">
                            Suggestions are unavailable. You can still search
                            inventory.
                          </p>
                        ) : suggestions.data?.length ? (
                          <ul>
                            {suggestions.data.map((item) => (
                              <li key={item.id}>
                                <div>
                                  <strong>{item.name}</strong>
                                  {item.code && <small>SKU {item.code}</small>}
                                  {item.description &&
                                    item.description !== item.name && (
                                      <small>{item.description}</small>
                                    )}
                                  <small>{item.reason}</small>
                                </div>
                                <Button
                                  icon="tick"
                                  aria-label={`Confirm match for ${item.name}${item.code ? ` (SKU ${item.code})` : ''}`}
                                  onClick={() => {
                                    selectItem(item);
                                    lineEditor.current?.focus();
                                  }}
                                >
                                  Confirm match
                                </Button>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p>
                            No suggestions found. Search inventory for this
                            item.
                          </p>
                        )}
                      </section>
                    )}
                    <SelectField
                      label="Inventory item"
                      value={
                        line.item_id && (line.item_name || `#${line.item_id}`)
                      }
                      onClick={chooseItem}
                    />
                    <Check
                      checked={line.confirmed}
                      disabled={!line.item_id}
                      onChange={(confirmed) =>
                        patchLine(confirmProduct(line, confirmed))
                      }
                    >
                      Confirm product match
                    </Check>
                    <Check
                      checked={
                        bulk.stored.has(line) ||
                        (bulk.canRemember(line) && !!line.remember)
                      }
                      disabled={!bulk.canRemember(line)}
                      onChange={(remember) =>
                        patchLine(rememberProduct(line, remember))
                      }
                    >
                      {bulk.stored.has(line)
                        ? 'Vendor code saved'
                        : 'Remember this vendor code'}
                    </Check>
                    {bulk.missingFactor(line) && !line.removed && (
                      <p className={styles.draftHint}>
                        Enter cases per unit and confirm the match to replace
                        the saved product. Leaving this blank keeps the previous
                        product and conversion for future invoices.
                      </p>
                    )}
                    {line.one_time &&
                      line.confirmed &&
                      bulk.canRemember(line) && (
                        <p className={styles.draftHint}>
                          This invoice only. Future matches and suggestions will
                          stay unchanged.
                        </p>
                      )}
                    {unsavedMatch && (
                      <p>Select Save Draft to keep this match.</p>
                    )}
                    <div className={styles.costGroup}>
                      <div className={styles.costHeading}>
                        <h5>Quantity and cost</h5>
                        {line.billing_unit && (
                          <span>Vendor billing unit · {line.billing_unit}</span>
                        )}
                      </div>
                      <div className={styles.costFields}>
                        <Input
                          label="Shipped quantity"
                          value={line.shipped}
                          decimal
                          onChange={(shipped) => patchLine({ shipped })}
                        />
                        <Input
                          label="Unit price"
                          value={line.unit_price}
                          decimal
                          onChange={(unit_price) => patchLine({ unit_price })}
                        />
                        <Input
                          label="Line amount"
                          value={line.amount}
                          decimal
                          onChange={(amount) => patchLine({ amount })}
                        />
                        <Input
                          label="Cases per unit"
                          value={line.cases_per_unit}
                          decimal
                          onChange={(cases_per_unit) =>
                            patchLine({ cases_per_unit, confirmed: false })
                          }
                        />
                      </div>
                    </div>
                    <details className={styles.vendorDetails}>
                      <summary>Vendor item details</summary>
                      <Input
                        label="Vendor description"
                        multiline
                        value={line.description}
                        onChange={(description) =>
                          patchLine({
                            description,
                            confirmed: false,
                            remember: false,
                          })
                        }
                      />
                      <div className={styles.fields}>
                        <Input
                          label="Vendor product code"
                          value={line.code}
                          onChange={(code) =>
                            patchLine({
                              code,
                              confirmed: false,
                              remember: false,
                              cases_per_unit: '',
                            })
                          }
                        />
                        <Input
                          label="Billing unit"
                          value={line.billing_unit}
                          onChange={(billing_unit) =>
                            patchLine({
                              billing_unit,
                              confirmed: false,
                              cases_per_unit: '',
                            })
                          }
                        />
                        <Input
                          label="Vendor pack"
                          value={line.pack}
                          onChange={(pack) =>
                            patchLine({
                              pack,
                              confirmed: false,
                              cases_per_unit: '',
                            })
                          }
                        />
                      </div>
                    </details>

                    {values && (
                      <p className={styles.caseSummary}>
                        <strong>{values.quantity} cases</strong> ·{' '}
                        {money(values.cost, review.currency)} per case
                      </p>
                    )}
                  </fieldset>
                </div>
              </>
            ) : reviewOnly ? (
              <p role="status">
                No items need review. Clear the filter to see all lines.
              </p>
            ) : (
              <p>
                Check the original invoice and add any product lines that could
                not be read.
              </p>
            )}
          </section>
          <details className={`${styles.disclosure} ${styles.invoiceDetails}`}>
            <summary>
              Invoice details
              <span className={styles.invoiceSummary}>
                {[
                  review.vendor_name,
                  review.invoice_number && `#${review.invoice_number}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </summary>
            {review.vendor_name && !review.vendor_id && (
              <p className={styles.draftHint}>
                Vendor read from invoice: {review.vendor_name}
              </p>
            )}
            <div className={styles.invoiceFields}>
              <SelectField
                label="vendor"
                value={
                  review.vendor_id
                    ? review.vendor_name || `#${review.vendor_id}`
                    : undefined
                }
                onClick={chooseVendor}
              />
              <Input
                label="Vendor invoice number"
                value={review.invoice_number}
                onChange={(invoice_number) =>
                  update({ invoice_number, receipt_checked: false })
                }
              />
              <Input
                label="Invoice date"
                value={review.bill_date}
                type="date"
                onChange={(bill_date) =>
                  update({ bill_date, receipt_checked: false })
                }
              />
              <Input
                label="Due date"
                value={review.due_date}
                type="date"
                onChange={(due_date) => update({ due_date })}
              />
              <Input
                label="Currency"
                value={review.currency}
                onChange={(currency) =>
                  update({ currency: currency.toUpperCase() })
                }
              />
              <Input
                label="Exchange rate"
                value={review.exchange_rate}
                decimal
                onChange={(exchange_rate) => update({ exchange_rate })}
              />
              <SelectField
                label="warehouse"
                value={
                  names.warehouse_id ||
                  (review.warehouse_id && `#${review.warehouse_id}`)
                }
                onClick={() =>
                  chooseField('warehouse_id', 'warehouse', 'warehouse')
                }
              />
              <SelectField
                label="branch"
                value={
                  names.branch_id ||
                  (review.branch_id && `#${review.branch_id}`)
                }
                onClick={() => chooseField('branch_id', 'branch', 'branch')}
              />
            </div>
            <h3 className={styles.amountHeading}>Amounts</h3>
            <div className={styles.amountFields}>
              <Input
                label="Invoice total before shipping"
                value={beforeShipping ?? ''}
                decimal
                onChange={(value) => {
                  setEnteredTotal(value);
                  setPreview(undefined);
                }}
              />
              <Input
                label="Discount"
                value={review.discount}
                decimal
                onChange={(discount) => update({ discount })}
              />
              <Input
                label="Tax"
                value={review.tax}
                decimal
                onChange={(tax) => update({ tax })}
              />
            </div>
            <div className={styles.chargeFields}>
              <Input
                label="Delivery charge"
                value={review.shipping}
                decimal
                onChange={(shipping) => update({ shipping })}
              />
              {Number(review.shipping) > 0 && (
                <SelectField
                  label="delivery expense item"
                  value={
                    names.shipping_item_id ||
                    (review.shipping_item_id && `#${review.shipping_item_id}`)
                  }
                  onClick={() =>
                    chooseField(
                      'shipping_item_id',
                      'charge',
                      'delivery expense item',
                    )
                  }
                />
              )}
              {Number(review.tax) > 0 && (
                <SelectField
                  label="tax rate"
                  value={
                    names.tax_rate_id ||
                    (review.tax_rate_id && `#${review.tax_rate_id}`)
                  }
                  onClick={() => chooseField('tax_rate_id', 'tax', 'tax rate')}
                />
              )}
            </div>
            {invalidAmounts ? (
              <Callout intent="warning" role="alert">
                Check the invoice amount before shipping and the delivery
                charge. Enter nonnegative amounts with up to two decimal places.
              </Callout>
            ) : (
              <div
                className={styles.billTotal}
                role="status"
                aria-label="Bill total including shipping"
              >
                <strong>Bill total including shipping</strong>
                <strong>
                  {billTotal ? money(billTotal, review.currency) : '—'}
                </strong>
              </div>
            )}
          </details>
          <section className={styles.panel} aria-label="Review actions">
            <Check
              checked={review.receipt_checked}
              describedBy={stockHelpId}
              onChange={(receipt_checked) => update({ receipt_checked })}
            >
              These goods still need to be added to Big Capital inventory.
            </Check>
            <p id={stockHelpId}>
              Uncheck this if you already entered these goods on a bill or in a
              stock adjustment, or if you’re unsure. Preview the purchase to
              review the quantities and costs before recording the bill.
            </p>
          </section>
          {preview && (
            <section className={styles.panel} aria-label="Purchase preview">
              <h3 ref={previewHeading} tabIndex={-1}>
                Purchase preview
              </h3>
              {preview.issues?.length > 0 && (
                <Callout intent="warning" title="Resolve these before posting">
                  <ul>
                    {preview.issues.map((issue, index) => (
                      <li key={index}>{issue}</li>
                    ))}
                  </ul>
                </Callout>
              )}
              {!!preview.bill_id && (
                <Button onClick={() => openBill(preview.bill_id!)}>
                  Open existing bill #{preview.bill_id}
                </Button>
              )}
              {preview.ready && (
                <>
                  <p>
                    <strong>
                      {review.vendor_name || `Vendor #${review.vendor_id}`}
                    </strong>{' '}
                    · Invoice {review.invoice_number}
                  </p>
                  <dl className={styles.totals}>
                    <dt>Invoice date</dt>
                    <dd>{review.bill_date}</dd>
                    <dt>Total cases</dt>
                    <dd>
                      {Number(
                        activeLines
                          .reduce(
                            (sum, entry) =>
                              sum + (caseValues(entry)?.quantity || 0),
                            0,
                          )
                          .toFixed(6),
                      )}
                    </dd>
                    <dt>Invoice total before shipping</dt>
                    <dd>
                      {beforeShipping
                        ? money(beforeShipping, review.currency)
                        : '—'}
                    </dd>
                    <dt>Delivery charge</dt>
                    <dd>{money(review.shipping, review.currency)}</dd>
                    <dt>Tax</dt>
                    <dd>{money(review.tax, review.currency)}</dd>
                    <dt>Discount</dt>
                    <dd>{money(review.discount, review.currency)}</dd>
                    <dt>Bill total including shipping</dt>
                    <dd>
                      {billTotal ? money(billTotal, review.currency) : '—'}
                    </dd>
                    {review.warehouse_id && (
                      <>
                        <dt>Warehouse</dt>
                        <dd>
                          {names.warehouse_id || `#${review.warehouse_id}`}
                        </dd>
                      </>
                    )}
                  </dl>
                  {!!preview.prices?.length && (
                    <ul className={styles.prices}>
                      {preview.prices.map((price) => (
                        <li key={price.item_id}>
                          <strong>{price.name}</strong>
                          <span>
                            Cost per case {price.old_cost} → {price.new_cost}
                          </span>
                          <span>
                            Selling price {price.old_sell} → {price.new_sell}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <Button
                    intent="primary"
                    disabled={!preview.token}
                    onClick={postPurchase}
                  >
                    Confirm and record purchase
                  </Button>
                </>
              )}
            </section>
          )}
        </fieldset>
      </div>
      {picker && (
        <VendorScanOptionPicker
          picker={picker}
          onClose={() => setPicker(undefined)}
        />
      )}
    </>
  );
}
