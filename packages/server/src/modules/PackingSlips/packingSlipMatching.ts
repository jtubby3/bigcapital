import {
  CorrectionContext,
  CorrectionOption,
  correctionOptions,
  correctionWords,
  correctionResolver,
} from './packingSlipCorrections';
import {
  InvoiceCandidate,
  MatchResult,
  PaddleHeaderRead,
  PaddleRegion,
  RecognizedLine,
  ScanPage,
  SlipProposal,
} from './packingSlip.types';

const CONFIDENCE = 0.9;
const NEAR_CONFIDENCE = 0.88;
const REPEATED_TEXT_CONFIDENCE = 0.85;
const REPEATED_LABEL_CONFIDENCE = 0.75;
const numberKey = (value: string) =>
  (value || '').trim().replace(/\s+/g, ' ').toUpperCase();
const words = (value: string) =>
  numberKey(value)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const unique = <T>(values: T[]) => [...new Set(values)];
const generic = new Set([
  'THE',
  'AND',
  'CO',
  'COMPANY',
  'INC',
  'LLC',
  'LTD',
  'STORE',
  'MARKET',
  'CUSTOMER',
  'CUSTOMERS',
  'RETAIL',
  'SHOP',
]);
const distinctiveName = (value: string) =>
  words(value)
    .split(' ')
    .some((word) => word.length >= 4 && !generic.has(word));
const distinctiveAddress = (value: string) =>
  /\d/.test(value) &&
  words(value).length >= 12 &&
  words(value).split(' ').length >= 3;
const distinctiveReference = (value: string) =>
  words(value)
    .replace(/\b(?:PO|ORDER|REF|REFERENCE|TRACKING)\b/g, '')
    .replace(/\s/g, '').length >= 5;
const invoiceLabel =
  /^(?:(?:invoice|inv\.?)\s+(?:no\b\.?|number\b)|(?:invoice|inv\.?)\s*#)\s*:?\s*/i;
const customerLabel = /^(?:customer(?:\s+name)?|sold\s+to)\s*(?:[:#]\s*|$)/i;
const billingLabel = /^bill(?:ed)?\s+to\b\s*:?\s*/i;
const billingDepartment =
  /^(?:ACCOUNTING|ACCOUNTS PAYABLE|ACCOUNTS RECEIVABLE|BILLING|FINANCE)(?: (?:DEPARTMENT|DEPT))?$/;
const attentionLine = /^(?:ATTN|ATTENTION|CARE OF|C O|MR|MRS|MS|MISS|DR) /;
const billingAddressLine =
  /^(?:(?:PO|P O|POST OFFICE) BOX \d|(?:UNIT|SUITE|APT|APARTMENT|FLOOR|BLDG|BUILDING) \d|\d+[A-Z]?(?: \d+[A-Z]?)? (?:.+ )?(?:STREET|ST|ROAD|RD|LANE|LN|DRIVE|DR|AVENUE|AVE|BOULEVARD|BLVD|COURT|CT|WAY|PLACE|PL|CIRCLE|CIR|HIGHWAY|HWY|PARKWAY|PKWY|TERRACE|TER|TRAIL|TRL)\b)/;
const postalAddressLine =
  /\b[A-Z]{2}\s+\d{5}(?:-\d{4})?\s+(?:USA?|UNITED STATES(?: OF AMERICA)?)$/i;
const addressLabel =
  /^(?:(?:ship|deliver)\s+to|(?:shipping|delivery)\s+address)\b\s*:?\s*/i;
const referenceLabel =
  /^(?:(?:customer\s+p\.?o\b\.?(?:\s*\/\s*reference\b)?|(?:purchase\s+order|order|reference|p\.?o\.?)\s+(?:number\b|no\b\.?|#))\s*:?\s*|(?:p\.?o\b\.?|purchase\s+order\b|reference\b)\s*(?:[:#]\s*|$))/i;
const trackingLabel =
  /^tracking\b(?:\s+(?:number\b|no\b\.?|#)\s*:?\s*|\s*(?:[:#]\s*|$))/i;
const dateLabel = /^(?:shipping|delivery|ship|delivered)\s+date\b\s*:?\s*/i;
const anyField = (text: string) =>
  [
    invoiceLabel,
    customerLabel,
    billingLabel,
    addressLabel,
    referenceLabel,
    trackingLabel,
    dateLabel,
  ].some((label) => label.test(text)) ||
  /^(?:invoice\s+date|due\s+date|date(?:\s+(?:of\s+issue|due))?|terms|ship\s+via)\b/i.test(
    text,
  );
const pageMarker = /\bpage\s+(\d+)\s*(?:of|\/)\s*(\d+)(?=$|[\s),;]|\.(?!\d))/i;
const paginationShape =
  /\bpage\b\s*[:#]?\s*(?:[^\s/]+?\s*)?(?:[o0]f(?=\s|\d|$)|\/)/gi;
const pageIndexOnly = /^page\s*[:#]?\s*[\dIOl|?]+[.)]?$/i;
const continuedTitle =
  /^(?:(?:packing\s+(?:slip|list))\s*[-–—:(]?\s*)?(?:continued|continuation)\s*\)?[.:]?$/i;
const packingTitle =
  /^packing\s+(?:slip|list)(?:\s*[-–—:(]?\s*(?:continued|continuation)\s*\)?)?[.:]?$/i;
const otherTitle =
  /^(?:tax\s+invoice|sales\s+invoice|invoice|purchase\s+order|credit\s+note|statement|delivery\s+receipt)(?:\s+(?:copy|original))?\s*$/i;
const tableHeader =
  /^(?:item(?:\s+code)?|sku|code|description|quantity|qty|unit)(?:\s+(?:item|sku|code|description|quantity|qty|unit))*$/i;
const footer =
  /^(?:total(?:\s+(?:quantity|qty))?|subtotal|signature|signed|notes?|payment\s+instructions)(?:\s*[:#]|\s*$|\s+\d)/i;

interface Row {
  text: string;
  confidence: number;
  lines: RecognizedLine[];
}
interface Field {
  label: RecognizedLine;
  valueConfidences: number[];
  text: string;
  confidence: number;
  partConfidences: number[];
  page: number;
  parts: string[];
}
interface Evidence {
  headers: {
    page: number;
    titleConfidence: number;
    conflictingTitle: boolean;
    lines: RecognizedLine[];
  }[];
  rows: Row[];
  numbers: Field[];
  customers: Field[];
  billing: Field[];
  addresses: Field[];
  references: Field[];
  tracking: Field[];
  dates: Field[];
  documentOk: boolean;
  reasons: string[];
}

function rowsFor(page: ScanPage): Row[] {
  const lines = page.lines
    .filter(
      (line) =>
        typeof line.text === 'string' &&
        line.text.trim() &&
        [line.x, line.y, line.width, line.height, line.confidence].every(
          Number.isFinite,
        ) &&
        line.x >= 0 &&
        line.y >= 0 &&
        line.x <= 1 &&
        line.y <= 1 &&
        line.width > 0 &&
        line.height > 0,
    )
    .map((line) => ({ ...line, text: line.text.trim() }));
  const rows: RecognizedLine[][] = [];
  for (const line of [...lines].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.find(
      (group) =>
        Math.abs(group[0].y + group[0].height / 2 - line.y - line.height / 2) <=
        Math.min(0.012, Math.min(group[0].height, line.height) / 2),
    );
    if (row) row.push(line);
    else rows.push([line]);
  }
  return rows.map((group) => {
    group.sort((a, b) => a.x - b.x);
    return {
      text: group.map((line) => line.text).join(' '),
      confidence: Math.min(...group.map((line) => line.confidence)),
      lines: group,
    };
  });
}

// Label and value may be separate OCR lines. Stop at the next label in the
// same row and follow only the matching column for stacked values.
function fields(
  page: ScanPage,
  rows: Row[],
  label: RegExp,
  consumed: Set<RecognizedLine>,
  block = false,
): Field[] {
  const result: Field[] = [];
  rows.forEach((row, index) =>
    row.lines.forEach((line) => {
      if (!label.test(line.text)) return;
      consumed.add(line);
      const inline = line.text.replace(label, '').trim();
      let confidence = line.confidence;
      const partConfidences = inline ? [confidence] : [];
      const valueConfidences = [...partConfidences];
      const parts = inline ? [inline] : [];
      let lastY = line.y;
      const add = (value: RecognizedLine) => {
        confidence = Math.min(confidence, value.confidence);
        partConfidences.push(Math.min(line.confidence, value.confidence));
        valueConfidences.push(value.confidence);
        parts.push(value.text);
        consumed.add(value);
        lastY = value.y;
      };
      const beside = row.lines[row.lines.indexOf(line) + 1];
      if (
        !inline &&
        !block &&
        beside &&
        beside.x >= line.x + line.width - 0.01 &&
        beside.x - line.x - line.width <= 0.15 &&
        !anyField(beside.text)
      )
        add(beside);
      if (block || !parts.length) {
        for (const next of rows.slice(index + 1)) {
          if (
            parts.length >= 9 ||
            next.lines[0].y - line.y > 0.24 ||
            next.lines[0].y - lastY > 0.08 ||
            next.lines.some(
              (cell) =>
                tableHeader.test(cell.text) ||
                packingTitle.test(cell.text) ||
                continuedTitle.test(cell.text) ||
                pageMarker.test(cell.text),
            )
          )
            break;
          const aligned = next.lines.filter(
            (cell) => Math.abs(cell.x - line.x) <= 0.035,
          );
          if (!aligned.length) continue;
          if (
            aligned.length !== 1 ||
            anyField(aligned[0].text) ||
            footer.test(aligned[0].text) ||
            (/^.+\s+\d+(?:\.\d+)?\s+[a-z]+$/i.test(aligned[0].text) &&
              !(block && postalAddressLine.test(aligned[0].text)))
          )
            break;
          add(aligned[0]);
          if (!block) break;
        }
      }
      result.push({
        label: line,
        valueConfidences,
        text: parts.join(' '),
        confidence: parts.length ? confidence : 0,
        partConfidences,
        page: page.page,
        parts,
      });
    }),
  );
  return result;
}

function extract(pages: ScanPage[]): Evidence {
  const evidence: Evidence = {
    headers: [],
    rows: [],
    numbers: [],
    customers: [],
    billing: [],
    addresses: [],
    references: [],
    tracking: [],
    dates: [],
    documentOk: pages.length > 0,
    reasons: [],
  };
  for (const page of pages) {
    const rows = rowsFor(page);
    const lines = rows.flatMap((row) => row.lines);
    const title = lines.find(
      (line) =>
        line.confidence >= CONFIDENCE &&
        line.y < 0.4 &&
        packingTitle.test(line.text),
    );
    const other = lines.some(
      (line) =>
        line.y < 0.4 &&
        otherTitle.test(line.text) &&
        (!referenceLabel.test(line.text) ||
          !title ||
          Math.abs(line.y - title.y) <= 0.03),
    );
    const titleConfidence = Math.max(
      0,
      ...lines
        .filter((line) => line.y < 0.4 && packingTitle.test(line.text))
        .map((line) => line.confidence),
    );
    evidence.headers.push({
      page: page.page,
      titleConfidence,
      conflictingTitle: other,
      lines,
    });
    const packing = Boolean(title);
    if (!packing || other) {
      evidence.documentOk = false;
      evidence.reasons.push(
        `Page ${page.page}: packing slip classification ${other ? 'conflicts with another document title' : 'missing or uncertain'}.`,
      );
    }
    const consumed = new Set<RecognizedLine>();
    evidence.numbers.push(...fields(page, rows, invoiceLabel, consumed));
    evidence.customers.push(...fields(page, rows, customerLabel, consumed));
    evidence.billing.push(...fields(page, rows, billingLabel, consumed, true));
    evidence.addresses.push(
      ...fields(page, rows, addressLabel, consumed, true),
    );
    evidence.references.push(...fields(page, rows, referenceLabel, consumed));
    evidence.tracking.push(...fields(page, rows, trackingLabel, consumed));
    evidence.dates.push(...fields(page, rows, dateLabel, consumed));
    if (lines.some((line) => line.confidence < CONFIDENCE))
      evidence.reasons.push(
        `Page ${page.page}: some text has low OCR confidence.`,
      );
    evidence.rows.push(
      ...rows.filter((row) => !row.lines.some((line) => consumed.has(line))),
    );
  }
  return evidence;
}

function highValues(fields: Field[], normalize = words): string[] {
  return unique(
    fields
      .filter((field) => field.confidence >= CONFIDENCE)
      .map((field) => normalize(field.text)),
  );
}

function dateKey(value: string): string {
  const iso = /^\s*(\d{4})-(\d{2})-(\d{2})(?:T.*)?\s*$/.exec(value);
  const us = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*$/.exec(value);
  const printed = /^\s*(\d{1,2})\s+([a-z]{3})\s+(\d{4})\s*$/i.exec(value);
  const month =
    printed &&
    [
      'JAN',
      'FEB',
      'MAR',
      'APR',
      'MAY',
      'JUN',
      'JUL',
      'AUG',
      'SEP',
      'OCT',
      'NOV',
      'DEC',
    ].indexOf(printed[2].toUpperCase()) + 1;
  let canonical = '';
  if (iso) canonical = `${iso[1]}-${iso[2]}-${iso[3]}`;
  else if (us)
    canonical = `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
  else if (printed && month)
    canonical = `${printed[3]}-${String(month).padStart(2, '0')}-${printed[1].padStart(2, '0')}`;
  const parsed = new Date(canonical + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === canonical
    ? canonical
    : '';
}

// A printed address block can start with an attention line before the account.
function recipient(field: Field, minimum = CONFIDENCE): string {
  const parts = field.parts.map(words);
  const index =
    parts.length > 1 &&
    attentionLine.test(parts[0]) &&
    !billingAddressLine.test(parts[1]) &&
    distinctiveName(parts[1])
      ? 1
      : 0;
  const value = parts[index];
  return value &&
    field.partConfidences[index] >= minimum &&
    distinctiveName(value) &&
    !billingAddressLine.test(value) &&
    !billingDepartment.test(value)
    ? value
    : '';
}

function destination(parts: string[], name: string): string {
  const normalized = parts.map(words).filter(Boolean);
  const value = normalized.join(' ');
  if (
    normalized.length > 2 &&
    attentionLine.test(normalized[0]) &&
    normalized[1] === name
  )
    return normalized.slice(2).join(' ');
  return name && value.startsWith(name + ' ')
    ? value.slice(name.length + 1)
    : value;
}

const invoiceDayKey = (invoice: InvoiceCandidate) =>
  JSON.stringify([invoice.customerId, dateKey(invoice.invoiceDate)]);

function candidateIndex(
  invoices: InvoiceCandidate[],
  corrections: CorrectionContext = { memories: [], knownCustomerNames: [] },
) {
  const names = new Map<string, Set<number>>();
  const addresses = new Map<string, Set<number>>();
  const references = new Map<string, number>();
  const tracking = new Map<string, number>();
  const invoiceDays = new Map<string, number>();
  for (const invoice of invoices) {
    if (invoice.eligible) {
      const day = invoiceDayKey(invoice);
      invoiceDays.set(day, (invoiceDays.get(day) || 0) + 1);
    }
    for (const [map, key] of [
      [names, words(invoice.customerName)],
      [
        addresses,
        destination(
          invoice.shippingAddress.split(/\r?\n/),
          words(invoice.customerName),
        ),
      ],
    ] as const) {
      const customers = map.get(key) || new Set<number>();
      customers.add(invoice.customerId);
      map.set(key, customers);
    }
    for (const [map, key] of [
      [references, numberKey(invoice.referenceNo)],
      [tracking, numberKey(invoice.trackingNo)],
    ] as const) {
      map.set(key, (map.get(key) || 0) + 1);
    }
  }
  const context = {
    ...corrections,
    knownCustomerNames: [
      ...new Set([
        ...corrections.knownCustomerNames,
        ...invoices.map((i) => i.customerName),
      ]),
    ],
  };
  return {
    names,
    addresses,
    references,
    tracking,
    invoiceDays,
    corrections: context,
    correctionsFor: correctionResolver(context),
  };
}

// Two independent columns can resolve a wrapped account name and borderline
// header OCR. The stored customer and full address must match both columns.
function repeatedRecipients(
  e: Evidence,
  invoice: InvoiceCandidate,
  name: string,
  address: string,
  index: ReturnType<typeof candidateIndex>,
) {
  if (
    e.headers.length !== 1 ||
    e.numbers.length !== 1 ||
    !distinctiveName(name) ||
    !distinctiveAddress(address) ||
    index.names.get(name)?.size !== 1 ||
    index.addresses.get(address)?.size !== 1
  )
    return;
  const header = e.headers[0];
  const number = e.numbers[0];
  if (
    header.conflictingTitle ||
    header.titleConfidence < NEAR_CONFIDENCE ||
    numberKey(number.text) !== numberKey(invoice.invoiceNo) ||
    number.confidence < NEAR_CONFIDENCE
  )
    return;

  if (number.confidence < CONFIDENCE) {
    const day = dateKey(invoice.invoiceDate);
    if (
      header.titleConfidence < CONFIDENCE ||
      !day ||
      index.invoiceDays.get(invoiceDayKey(invoice)) !== 1
    )
      return;
    const invalidExplicitDate = header.lines.some(
      (line) =>
        /^invoice\s+date\b/i.test(line.text) &&
        (line.confidence < NEAR_CONFIDENCE ||
          dateKey(line.text.replace(/^invoice\s+date\b\s*:?\s*/i, '')) !== day),
    );
    if (invalidExplicitDate) return;
    // Plain DATE here is the invoice date, never a substitute shipping date.
    const dates = header.lines.filter(
      (line) =>
        /^date\s*:?\s+\d/i.test(line.text) &&
        line.y > number.label.y &&
        line.y - number.label.y <= 0.05 &&
        Math.abs(line.x - number.label.x) <= 0.075,
    );
    if (
      dates.length !== 1 ||
      dates[0].confidence < NEAR_CONFIDENCE ||
      dateKey(dates[0].text.replace(/^date\s*:?\s*/i, '')) !== day
    )
      return;
  }

  const [bill] = e.billing;
  const [ship] = e.addresses;
  if (
    !bill ||
    !ship ||
    e.billing.length !== 1 ||
    e.addresses.length !== 1 ||
    ship.label.x - bill.label.x < 0.1 ||
    Math.abs(ship.label.y - bill.label.y) > 0.04
  )
    return;
  const contact = (field: Field) => {
    if (
      field.label.confidence < REPEATED_LABEL_CONFIDENCE ||
      field.valueConfidences.some(
        (confidence) => confidence < REPEATED_TEXT_CONFIDENCE,
      )
    )
      return;
    const parts = field.parts.map(words).filter(Boolean);
    const addressStart = parts.findIndex(
      (_, i) => i > 0 && parts.slice(i).join(' ') === address,
    );
    if (addressStart === -1) return;
    const accountParts = parts.slice(0, addressStart);
    if (accountParts.join(' ') === name) return '';
    const [nameLine, ...rest] = accountParts;
    if (
      nameLine &&
      distinctContact(nameLine) &&
      !index.names.has(nameLine) &&
      rest.join(' ') === name
    )
      return nameLine;
  };
  const billContact = contact(bill);
  if (billContact !== undefined && billContact === contact(ship))
    return { bill, ship };
}

function distinctContact(name: string): boolean {
  return attentionLine.test(name) || /^[\p{L}]+(?: [\p{L}]+){1,3}$/u.test(name);
}

interface Assessment {
  invoice: InvoiceCandidate;
  reasons: string[];
  score: number;
  customer: boolean;
  customerNameMatch: boolean;
  explicitConflict: boolean;
  address: boolean;
  conflict: boolean;
  blockingConflict: boolean;
  itemSupport: boolean;
  lines: boolean;
  complete: boolean;
  repeatedHeader: boolean;
  addressBackup: boolean;
  correctionMemoryIds: number[];
  conflicts: string[];
  uniqueReference: boolean;
  hasReference: boolean;
  date: boolean;
}
function assess(
  source: Evidence,
  invoice: InvoiceCandidate,
  index: ReturnType<typeof candidateIndex>,
): Assessment {
  const reasons: string[] = [];
  const conflicts: string[] = [];
  const name = words(invoice.customerName);
  const address = destination(invoice.shippingAddress.split(/\r?\n/), name);
  const rememberedIds: number[] = [];
  const rawExactNumber =
    highValues(source.numbers, numberKey).length === 1 &&
    highValues(source.numbers, numberKey)[0] === numberKey(invoice.invoiceNo) &&
    index.corrections &&
    index.corrections.memories.length > 0;
  const rawAddress =
    distinctiveAddress(address) &&
    index.addresses.get(address)?.size === 1 &&
    source.addresses.some(
      (field) =>
        field.label.confidence >= CONFIDENCE &&
        field.parts.some(
          (part, start) =>
            billingAddressLine.test(words(part)) &&
            destination(field.parts.slice(start), name) === address &&
            field.valueConfidences
              .slice(start)
              .every((confidence) => confidence >= CONFIDENCE),
        ),
    );
  const printedNumberDisagrees = source.numbers.some(
    (field) =>
      numberKey(field.text) &&
      numberKey(field.text) !== numberKey(invoice.invoiceNo),
  );
  const memory = index
    .correctionsFor(invoice)
    .filter(
      (correction) =>
        !printedNumberDisagrees &&
        (rawExactNumber || (correction.kind === 'customer' && rawAddress)),
    );
  const remember = (field: Field, kind: 'customer' | 'address'): Field => {
    for (const correction of memory.filter((m) => m.kind === kind)) {
      if (kind === 'customer') {
        const explicit = customerLabel.test(field.label.text);
        const at = explicit
          ? 0
          : attentionLine.test(words(field.parts[0] || ''))
            ? 1
            : 0;
        const firstAddress = field.parts.findIndex((part) =>
          billingAddressLine.test(words(part)),
        );
        if (!explicit && firstAddress >= 0 && at >= firstAddress) continue;
        const observed = explicit ? field.text : field.parts[at];
        if (
          !observed ||
          correctionWords(observed) !== correctionWords(correction.observed)
        )
          continue;
        if (explicit) {
          rememberedIds.push(correction.id);
          return {
            ...field,
            parts: [correction.corrected],
            text: correction.corrected,
            valueConfidences: [Math.min(...field.valueConfidences)],
            partConfidences: [Math.min(...field.partConfidences)],
          };
        }
        const parts = [...field.parts];
        parts[at] = correction.corrected;
        // A remembered contact and the following account can identify the same customer.
        const duplicate = at === 0 && parts[1] && words(parts[1]) === name;
        if (duplicate) parts.splice(1, 1);
        rememberedIds.push(correction.id);
        return {
          ...field,
          parts,
          text: parts.join(' '),
          valueConfidences: duplicate
            ? field.valueConfidences.filter((_, i) => i !== 1)
            : field.valueConfidences,
          partConfidences: duplicate
            ? field.partConfidences.filter((_, i) => i !== 1)
            : field.partConfidences,
        };
      }
      const start = field.parts.findIndex(
        (part, start) =>
          billingAddressLine.test(words(part)) &&
          correctionWords(field.parts.slice(start).join(' ')) ===
            correctionWords(correction.observed),
      );
      if (start === -1) continue;
      const confidence = Math.min(...field.valueConfidences.slice(start));
      rememberedIds.push(correction.id);
      return {
        ...field,
        parts: [...field.parts.slice(0, start), correction.corrected],
        text: [...field.parts.slice(0, start), correction.corrected].join(' '),
        valueConfidences: [
          ...field.valueConfidences.slice(0, start),
          confidence,
        ],
        partConfidences: [
          ...field.partConfidences.slice(0, start),
          Math.min(field.label.confidence, confidence),
        ],
      };
    }
    return field;
  };
  source = {
    ...source,
    customers: source.customers.map((f) => remember(f, 'customer')),
    billing: source.billing.map((f) => remember(f, 'customer')),
    addresses: source.addresses.map((f) =>
      remember(remember(f, 'customer'), 'address'),
    ),
  };
  for (const id of new Set(rememberedIds)) {
    const correction = memory.find((m) => m.id === id)!;
    reasons.push(
      `Remembered ${correction.kind === 'customer' ? 'customer' : 'delivery address'} wording: “${correction.observed}” means “${correction.corrected}”.`,
    );
  }
  // A named contact may precede an exact account and full delivery address.
  // Never discard a line belonging to another known customer.
  const accountBlock = (field: Field): Field => {
    const parts = field.parts.map(words);
    if (
      parts.length < 3 ||
      parts[1] !== name ||
      !distinctContact(parts[0]) ||
      index.names.has(parts[0]) ||
      field.valueConfidences[1] < CONFIDENCE ||
      !distinctiveAddress(address) ||
      destination(field.parts.slice(2), name) !== address
    )
      return field;
    return {
      ...field,
      parts: field.parts.slice(1),
      text: field.parts.slice(1).join(' '),
      valueConfidences: field.valueConfidences.slice(1),
      partConfidences: field.partConfidences.slice(1),
      confidence: Math.min(
        field.label.confidence,
        ...field.valueConfidences.slice(1),
      ),
    };
  };
  const e = {
    ...source,
    billing: source.billing.map(accountBlock),
    addresses: source.addresses.map(accountBlock),
  };
  const addressBackup =
    distinctiveAddress(address) &&
    index.addresses.get(address)?.size === 1 &&
    index.invoiceDays.get(invoiceDayKey(invoice)) === 1 &&
    e.addresses.some(
      (field) =>
        field.label.confidence >= CONFIDENCE &&
        field.parts.some(
          (part, start) =>
            billingAddressLine.test(words(part)) &&
            destination(field.parts.slice(start), name) === address &&
            field.valueConfidences
              .slice(start)
              .every((value) => value >= CONFIDENCE),
        ),
    );
  const explicitCustomers = highValues(e.customers);
  const destinations = highValues(e.addresses);
  // Strong invoice number plus two exact account readings and a complete,
  // exact address can corroborate modest OCR uncertainty in that address.
  const exactNumber = highValues(e.numbers, numberKey).includes(
    numberKey(invoice.invoiceNo),
  );
  const repeated = repeatedRecipients(e, invoice, name, address, index);
  const corroborated = new Set(
    exactNumber &&
    distinctiveAddress(address) &&
    index.names.get(name)?.size === 1
      ? e.addresses.filter(
          (field) =>
            field.confidence >= 0.85 &&
            recipient(field, 0.87) === name &&
            destination(field.parts, name) === address &&
            e.billing.some(
              (bill) =>
                bill.page === field.page && recipient(bill, 0.87) === name,
            ),
        )
      : [],
  );
  if (repeated) corroborated.add(repeated.ship);
  const addresses = e.addresses
    .filter(
      (field) => field.confidence >= CONFIDENCE || corroborated.has(field),
    )
    .map((field) =>
      field === repeated?.ship ? address : destination(field.parts, name),
    );
  const billedNames = e.billing
    .map((field) => (field === repeated?.bill ? name : recipient(field)))
    .filter(Boolean);
  const shippedNames = e.addresses
    .map((field) => (field === repeated?.ship ? name : recipient(field)))
    .filter(Boolean);
  const namePresent =
    corroborated.size > 0 ||
    explicitCustomers.includes(name) ||
    billedNames.includes(name) ||
    shippedNames.includes(name) ||
    destinations.some(
      (value) => value === name || value.startsWith(name + ' '),
    );
  const customer =
    distinctiveName(name) && namePresent && index.names.get(name)?.size === 1;
  const addressPresent =
    distinctiveAddress(address) && addresses.includes(address);
  const addressMatch =
    addressPresent && index.addresses.get(address)?.size === 1;
  const customerConflict =
    explicitCustomers.some((value) => value !== name) ||
    billedNames.some((value) => value !== name) ||
    shippedNames.some(
      (value) =>
        value !== name && distinctiveName(value) && index.names.has(value),
    );
  const addressConflict = addresses.some(
    (value) => value !== name && value !== address,
  );
  const customerNameMatch =
    explicitCustomers.includes(name) ||
    billedNames.includes(name) ||
    shippedNames.includes(name) ||
    corroborated.size > 0;
  const readableAddressConflict = e.addresses.some((field) => {
    if (corroborated.has(field)) return false;
    // A borderline block label cannot hide a clearly read conflicting value.
    // This is a veto only; positive corroboration keeps its existing thresholds.
    if (field.label.confidence < REPEATED_LABEL_CONFIDENCE) return false;
    const account = recipient(field);
    const accountAddress = destination([account], name);
    if (
      account &&
      account !== name &&
      !name.startsWith(account + ' ') &&
      !(' ' + address + ' ').includes(' ' + account + ' ') &&
      !billingAddressLine.test(accountAddress) &&
      !/\b[A-Z]{2} \d{5}\b/.test(accountAddress)
    ) {
      conflicts.push(
        `Delivery recipient conflicts: scanned “${field.parts[0]}”; invoice customer “${invoice.customerName}”.`,
      );
      return true;
    }
    if (!address) return false;
    return field.parts.some((part, index) => {
      if (field.valueConfidences[index] < CONFIDENCE) return false;
      const value = destination([part], name);
      if (
        field.label.confidence < CONFIDENCE &&
        !billingAddressLine.test(value) &&
        !/\b[A-Z]{2}\s+\d{5}(?:-\d{4})?(?:\s|$)/i.test(value)
      )
        return false;
      if (
        !value ||
        attentionLine.test(value) ||
        (' ' + name + ' ').includes(' ' + value + ' ')
      )
        return false;
      const different = !(' ' + address + ' ').includes(' ' + value + ' ');
      if (different)
        conflicts.push(
          `Delivery address conflicts: scanned “${field.parts.join(', ')}”; invoice “${invoice.shippingAddress.replace(/\r?\n/g, ', ')}”.`,
        );
      return different;
    });
  });
  if (customerConflict) {
    const scanned = [
      ...e.customers
        .filter((field) => field.confidence >= CONFIDENCE)
        .map((field) => field.text),
      ...[...e.billing, ...e.addresses]
        .filter((field) => recipient(field) && recipient(field) !== name)
        .map((field) => field.parts[0]),
    ];
    conflicts.push(
      `Customer conflicts: scanned “${unique(scanned).join(' / ')}”; invoice “${invoice.customerName}”.`,
    );
  }
  const uncertain = [
    ...e.customers,
    ...e.addresses,
    ...e.references,
    ...e.tracking,
    ...e.dates,
  ].some((field) => field.confidence < CONFIDENCE && !corroborated.has(field));
  let blockingConflict =
    explicitCustomers.some((value) => value !== name) ||
    [...e.references, ...e.tracking, ...e.dates].some(
      (field) => field.confidence < CONFIDENCE,
    );
  if (uncertain)
    reasons.push(
      'An explicit customer, delivery or secondary reference field is unreadable or uncertain.',
    );
  reasons.push(
    customerConflict
      ? 'Customer conflicts.'
      : customer
        ? `Customer matched: ${invoice.customerName}.`
        : `Customer ${namePresent ? 'is shared or generic' : 'missing or not matched'}.`,
  );
  reasons.push(
    addressMatch
      ? `Delivery address matched: ${invoice.shippingAddress}.`
      : !address
        ? 'Saved delivery address missing.'
        : `Delivery address ${readableAddressConflict ? 'conflicts' : addressPresent ? 'is shared by customers' : 'is incomplete or uncertain'}.`,
  );
  const dateValues = highValues(e.dates, dateKey);
  const date =
    dateValues.length === 1 &&
    !!dateValues[0] &&
    dateValues[0] === dateKey(invoice.shippingDate);
  if (dateValues.length && !date) {
    blockingConflict = true;
    if (dateKey(invoice.shippingDate))
      conflicts.push(
        `Delivery date conflicts: scanned “${highValues(e.dates, (value) => value).join(' / ')}”; invoice “${invoice.shippingDate}”.`,
      );
    reasons.push(
      dateKey(invoice.shippingDate)
        ? 'Explicit delivery date conflicts or is unreadable.'
        : 'Saved delivery date missing.',
    );
  } else
    reasons.push(
      date
        ? 'Explicit delivery date matched.'
        : 'Explicit delivery date missing.',
    );
  let uniqueReference = false;
  const referencePairs = [
    [e.references, 'referenceNo', index.references],
    [e.tracking, 'trackingNo', index.tracking],
  ] as const;
  for (const [source, key, counts] of referencePairs) {
    const values = highValues(source, numberKey);
    for (const value of values) {
      if (value !== numberKey(invoice[key])) {
        blockingConflict = true;
        if (numberKey(invoice[key]))
          conflicts.push(
            `${key === 'referenceNo' ? 'Reference' : 'Tracking number'} conflicts: scanned “${value}”; invoice “${invoice[key]}”.`,
          );
        reasons.push(
          numberKey(invoice[key])
            ? `${key} conflicts: ${value}.`
            : `Saved ${key} missing; printed value was not compared.`,
        );
      } else if (!distinctiveReference(value))
        reasons.push(`${key} is not distinctive: ${value}.`);
      else if (counts.get(value) !== 1)
        reasons.push(`${key} is reused: ${value}.`);
      else {
        uniqueReference = true;
        reasons.push(`${key} uniquely matched: ${value}.`);
      }
    }
  }
  const hasReference = e.references.length + e.tracking.length > 0;
  if (!hasReference) reasons.push('Secondary reference missing.');
  const itemCheck = checkItems(e.rows, invoice);
  blockingConflict ||= itemCheck.conflict;
  conflicts.push(...itemCheck.details);
  reasons.push(...itemCheck.reasons, ...conflicts);
  if (!invoice.eligible)
    reasons.push('Invoice is not eligible (draft, deleted or unavailable).');
  return {
    invoice,
    reasons,
    conflicts,
    score:
      (customer ? 4 : 0) +
      (addressMatch ? 3 : 0) +
      (uniqueReference ? 4 : 0) +
      (itemCheck.lines ? 2 : itemCheck.quantityMatches ? 1 : 0) +
      (date ? 1 : 0) +
      (e.numbers.some(
        (field) =>
          field.text && numberKey(field.text) === numberKey(invoice.invoiceNo),
      )
        ? 20
        : 0),
    customer,
    customerNameMatch: !!name && customerNameMatch,
    explicitConflict:
      customerConflict ||
      readableAddressConflict ||
      (!!dateKey(invoice.shippingDate) &&
        dateValues.some(
          (value) => !!value && value !== dateKey(invoice.shippingDate),
        )) ||
      referencePairs.some(
        ([source, key]) =>
          !!numberKey(invoice[key]) &&
          highValues(source, numberKey).some(
            (value) => !!value && value !== numberKey(invoice[key]),
          ),
      ) ||
      itemCheck.conflict ||
      itemCheck.excessPrintedQuantity,
    address: addressMatch,
    conflict:
      customerConflict || addressConflict || uncertain || blockingConflict,
    blockingConflict: blockingConflict || itemCheck.excessPrintedQuantity,
    itemSupport: itemCheck.consistentPrintedItem,
    lines: itemCheck.lines,
    complete: itemCheck.complete,
    repeatedHeader: !!repeated,
    addressBackup,
    correctionMemoryIds: [...new Set(rememberedIds)],
    uniqueReference,
    hasReference,
    date,
  };
}

function checkItems(rows: Row[], invoice: InvoiceCandidate) {
  const details: string[] = [];
  const printedQuantities = new Map<number, number>();
  const totals = new Map<number, number>();
  let unsafe = false;
  let conflict = false;
  let inTable = false;
  let quantityColumn: number | undefined;
  const aliases = invoice.entries.map((entry) =>
    unique(
      [
        entry.code,
        entry.name,
        entry.description,
        [entry.code, entry.name].filter(Boolean).join(' '),
      ]
        .filter(Boolean)
        .map(numberKey),
    ),
  );
  const units = unique(
    invoice.entries.map((entry) => numberKey(entry.unit)).filter(Boolean),
  );
  for (const row of rows) {
    if (tableHeader.test(row.text)) {
      inTable = true;
      const heading = row.lines.find((line) =>
        /^(?:quantity|qty)$/i.test(line.text),
      );
      if (heading) quantityColumn = heading.x;
      continue;
    }
    if (
      row.lines.some(
        (line) =>
          packingTitle.test(line.text) ||
          continuedTitle.test(line.text) ||
          footer.test(line.text) ||
          pageMarker.test(line.text),
      )
    ) {
      inTable = false;
      quantityColumn = undefined;
      continue;
    }
    if (anyField(row.text)) continue;
    const last = row.lines[row.lines.length - 1];
    const columnQuantity =
      inTable &&
      row.lines.length > 1 &&
      (quantityColumn !== undefined
        ? last.x >= quantityColumn - 0.04
        : last.x > row.lines[0].x + 0.04)
        ? /^([+\-]?\d+(?:\.\d+)?)(?:\s+([a-z][a-z0-9 /]*))?$/i.exec(last.text)
        : null;
    const parsed = columnQuantity
      ? [row.text, row.lines[0].text, columnQuantity[1], columnQuantity[2]]
      : /^(.+?)\s+([+\-]?\d+(?:\.\d+)?)(?:\s+([a-z][a-z0-9 /]*))?$/i.exec(
          row.text,
        );
    const confidence = columnQuantity
      ? Math.min(row.lines[0].confidence, last.confidence)
      : row.confidence;
    const text = numberKey(row.text);
    const possibleItem = aliases.some((values) =>
      values.some((alias) => text === alias || text.startsWith(alias + ' ')),
    );
    const endsInUnit = units.some((unit) => text.endsWith(' ' + unit));
    if (!parsed) {
      unsafe ||= possibleItem || inTable || endsInUnit;
      continue;
    }
    const identity = numberKey(parsed[1]);
    const candidates = columnQuantity
      ? row.lines
          .slice(0, -1)
          .filter((line) => line.confidence >= CONFIDENCE)
          .map((line) => numberKey(line.text))
      : [identity];
    const matches = aliases
      .map((values, i) =>
        candidates.some((value) => values.includes(value)) ? i : -1,
      )
      .filter((i) => i >= 0);
    if (!inTable && !possibleItem && !parsed[3]) continue;
    if (matches.length !== 1 || confidence < CONFIDENCE) {
      unsafe = true;
      if (
        matches.length === 0 &&
        confidence >= CONFIDENCE &&
        (endsInUnit || inTable)
      )
        details.push(
          `Item conflicts: scanned “${parsed[1]}” has no matching invoice line.`,
        );
      conflict ||=
        matches.length === 0 &&
        confidence >= CONFIDENCE &&
        (endsInUnit || inTable);
      continue;
    }
    const index = matches[0];
    const quantity = Number(parsed[2]);
    if (
      columnQuantity &&
      !parsed[3] &&
      quantity > 0 &&
      Number.isFinite(quantity)
    ) {
      printedQuantities.set(
        index,
        (printedQuantities.get(index) || 0) + quantity,
      );
    }
    // Units must be explicit and exactly equal: never infer case/piece conversions.
    const unit = numberKey(invoice.entries[index].unit);
    if (
      !unit ||
      numberKey(parsed[3]) !== unit ||
      quantity <= 0 ||
      !Number.isFinite(quantity)
    ) {
      unsafe = true;
      if (unit && parsed[3] && numberKey(parsed[3]) !== unit)
        details.push(
          `Item ${invoice.entries[index].code || invoice.entries[index].name}: scanned unit “${parsed[3]}”; invoice unit “${invoice.entries[index].unit}”. No conversion was assumed.`,
        );
      if (quantity <= 0)
        details.push(
          `Item ${invoice.entries[index].code || invoice.entries[index].name}: scanned quantity ${quantity} must be positive.`,
        );
      conflict ||=
        quantity <= 0 ||
        Boolean(unit && parsed[3] && numberKey(parsed[3]) !== unit);
      continue;
    }
    totals.set(index, (totals.get(index) || 0) + quantity);
  }
  for (const [index, quantity] of totals)
    if (
      quantity > invoice.entries[index].quantity ||
      !Number.isFinite(invoice.entries[index].quantity)
    )
      conflict = true;
  const lines = totals.size > 0 && !unsafe && !conflict;
  const complete =
    lines &&
    invoice.entries.length > 1 &&
    totals.size === invoice.entries.length &&
    [...totals].every(
      ([index, quantity]) => quantity === invoice.entries[index].quantity,
    ) &&
    new Set(
      invoice.entries.map((entry) =>
        numberKey(entry.code || entry.name || entry.description),
      ),
    ).size === invoice.entries.length;
  const quantityMatches = [...printedQuantities].filter(
    ([index, quantity]) => quantity === invoice.entries[index].quantity,
  ).length;
  const shipped = new Map(totals);
  for (const [index, quantity] of printedQuantities)
    shipped.set(index, (shipped.get(index) || 0) + quantity);
  for (const [index, quantity] of shipped) {
    if (quantity > invoice.entries[index].quantity)
      details.push(
        `Item ${invoice.entries[index].code || invoice.entries[index].name}: scanned shipped quantity ${quantity}; invoice quantity ${invoice.entries[index].quantity}.`,
      );
  }
  return {
    details,
    lines,
    complete,
    conflict,
    quantityMatches,
    consistentPrintedItem: [...shipped].some(
      ([index, quantity]) => quantity <= invoice.entries[index].quantity,
    ),
    excessPrintedQuantity: [...shipped].some(
      ([index, quantity]) => quantity > invoice.entries[index].quantity,
    ),
    reasons: [
      lines
        ? `Item identities, explicit units and shipped quantities matched (${totals.size} distinct items${complete ? ', complete delivery' : ''}).`
        : `Item/quantity evidence ${conflict ? 'conflicts' : unsafe ? 'is incomplete or uncertain' : 'is missing'}.`,
      ...(quantityMatches
        ? [
            `Printed item and quantity matched for ${quantityMatches} line(s). Units were not printed.`,
          ]
        : []),
    ],
  };
}

function numberReadingConfidence(numbers: Field[]): number | undefined {
  const numberReadings = numbers.filter((field) => field.text.trim());
  return numberReadings.length &&
    numberReadings.every(
      ({ confidence }) =>
        Number.isFinite(confidence) && confidence >= 0 && confidence <= 1,
    )
    ? Math.min(...numberReadings.map((field) => field.confidence))
    : undefined;
}

export function readInvoiceNumberConfidence(
  pages: ScanPage[],
): number | undefined {
  return numberReadingConfidence(extract(pages).numbers);
}

function match(
  pages: ScanPage[],
  invoices: InvoiceCandidate[],
  index: ReturnType<typeof candidateIndex>,
  independentlyRead?: ReadonlyMap<number, number>,
): MatchResult {
  const evidence = extract(pages);
  const invoiceNumberConfidence = numberReadingConfidence(evidence.numbers);
  const assessed = invoices
    .map((invoice) => assess(evidence, invoice, index))
    .sort((a, b) => b.score - a.score || a.invoice.id - b.invoice.id);
  const candidates = assessed
    .filter((assessment) => assessment.score > 0)
    .slice(0, 10)
    .map((a) => ({
      invoiceId: a.invoice.id,
      invoiceNo: a.invoice.invoiceNo,
      customerName: a.invoice.customerName,
      reasons: a.reasons,
    }));
  const reasons = [...evidence.reasons];
  const review = (reason: string, details: string[] = []): MatchResult => ({
    verified: false,
    invoiceNumberConfidence,
    route: 'review',
    reasons: [...reasons, reason, ...unique(details)],
    candidates,
  });
  const accept = (
    a: Assessment,
    route: MatchResult['route'],
    corroboration: string[] = [],
  ): MatchResult => ({
    verified: true,
    invoiceNumberConfidence,
    invoiceId: a.invoice.id,
    ...(a.correctionMemoryIds.length && {
      correctionMemoryIds: a.correctionMemoryIds,
    }),
    route,
    reasons: [
      ...reasons.filter(
        (reason) =>
          !a.repeatedHeader ||
          !reason.includes('classification missing or uncertain'),
      ),
      `Verified using ${route}.`,
      ...corroboration,
      ...(a.repeatedHeader
        ? [
            'Printed billing and delivery blocks agree with the customer and delivery address.',
          ]
        : []),
      ...a.reasons,
    ],
    candidates,
  });
  if (!completeBoundary(pages))
    return review(
      'Page sequence is incomplete or ambiguous. Verify all continuation pages.',
    );
  const allNumbers = unique(
    evidence.numbers.map((field) => numberKey(field.text)).filter(Boolean),
  );
  const confidentNumbers = highValues(evidence.numbers, numberKey);
  if (allNumbers.length > 1)
    return review(
      'Conflicting printed invoice numbers; fallback cannot override them.',
    );
  if (
    pages.length > 1 &&
    !pages.every(
      (page) =>
        !!numberIdentity(
          evidence.numbers.filter((field) => field.page === page.page),
        ),
    )
  ) {
    return review(
      'Each continuation page needs the same confidently read invoice number.',
    );
  }
  const exact = assessed.filter((a) =>
    allNumbers.includes(numberKey(a.invoice.invoiceNo)),
  );
  if (!evidence.documentOk && !(exact.length === 1 && exact[0].repeatedHeader))
    return review(
      'Every assigned page must be confidently classified as a packing slip.',
    );
  if (exact.length) {
    if (exact.length !== 1)
      return review(
        'Printed invoice number resolves to multiple existing invoices.',
      );
    const a = exact[0];
    const invoiceDate = printedDateEvidence(evidence, a.invoice);
    if (invoiceDate?.conflict)
      return review(
        'The printed invoice date conflicts with the saved invoice.',
        [
          `Invoice date conflicts: scanned “${invoiceDateLines(
            evidence,
            evidence.numbers[0].label,
          )
            .filter((line) => line.confidence >= NEAR_CONFIDENCE)
            .map((line) => line.text.replace(printedInvoiceDate, '').trim())
            .join(' / ')}”; invoice “${a.invoice.invoiceDate}”.`,
        ],
      );
    const addressVerifiedNumber =
      invoiceNumberConfidence >= NEAR_CONFIDENCE && a.addressBackup;
    if (
      confidentNumbers.length !== 1 &&
      !a.repeatedHeader &&
      !addressVerifiedNumber
    )
      return review(
        `Printed invoice number reading is ${((invoiceNumberConfidence ?? 0) * 100).toFixed(1)}%; direct verification needs 90% or independent delivery verification. Review the original number.`,
        a.conflicts,
      );
    if (a.explicitConflict)
      return review(
        'Printed details conflict with the invoice; fallback is blocked. Review before attaching.',
        a.conflicts,
      );
    if (!a.invoice.eligible)
      return review(
        'Printed invoice number resolves to an ineligible invoice; review before attaching.',
      );
    return accept(a, 'invoice-number', [
      'Exact invoice number matched a unique invoice; no readable details conflict.',
      ...(confidentNumbers.length !== 1 && addressVerifiedNumber
        ? [
            'A confidently read, unique full delivery address corroborated the borderline invoice number.',
          ]
        : []),
      ...(a.customerNameMatch ? ['Customer name also matched.'] : []),
      ...(independentlyRead?.get(pages[0].page) === a.invoice.id
        ? ['Both local OCR readers agreed on the exact invoice number.']
        : []),
    ]);
  }
  reasons.push(
    allNumbers.length
      ? `Printed invoice number has no exact match: ${allNumbers.join(', ')}.`
      : 'Labeled invoice number missing or unreadable.',
  );
  const reference = assessed.filter(
    (a) =>
      a.invoice.eligible &&
      !a.conflict &&
      a.customer &&
      a.address &&
      a.uniqueReference &&
      a.lines,
  );
  if (reference.length === 1) return accept(reference[0], 'reference');
  if (reference.length > 1)
    return review('Multiple invoices satisfy reference verification.');
  const contents = assessed.filter(
    (a) =>
      a.invoice.eligible &&
      !a.conflict &&
      a.customer &&
      a.address &&
      !a.hasReference &&
      a.date &&
      a.complete,
  );
  if (contents.length === 1) return accept(contents[0], 'contents');
  return review(
    contents.length > 1
      ? 'Competing invoices have the same delivery contents and date.'
      : 'No unique invoice satisfies conservative fallback verification; inspect candidate evidence.',
  );
}

interface PaddlePlan {
  invoiceId: number;
  invoiceNo: string;
  originalNumber: RecognizedLine;
  regions: [PaddleRegion, PaddleRegion];
}

const printedInvoiceDate =
  /^(?:invoice\s+date|date\s+of\s+issue|date)\b\s*:?\s*/i;

function invoiceDateLines(evidence: Evidence, n: RecognizedLine) {
  return evidence.headers
    .flatMap((header) => header.lines)
    .filter(
      (line) =>
        /^(?:invoice\s+date|date\s+of\s+issue)\b/i.test(line.text) ||
        (printedInvoiceDate.test(line.text) &&
          line.y > n.y &&
          line.y - n.y < 0.055 &&
          Math.abs(line.x - n.x) < 0.075),
    );
}

function printedDateEvidence(evidence: Evidence, invoice: InvoiceCandidate) {
  const [number] = evidence.numbers;
  const saved = dateKey(invoice.invoiceDate);
  if (!number || !saved) return { matched: false, conflict: false };
  const observed = unique(
    invoiceDateLines(evidence, number.label)
      .filter((line) => line.confidence >= NEAR_CONFIDENCE)
      .map((line) => dateKey(line.text.replace(printedInvoiceDate, '')))
      .filter(Boolean),
  );
  return {
    matched: observed.length === 1 && observed[0] === saved,
    conflict: observed.some((value) => value !== saved),
  };
}

function crop(
  kind: PaddleRegion['kind'],
  x: number,
  y: number,
  right: number,
  bottom: number,
): PaddleRegion {
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  return {
    kind,
    x: left,
    y: top,
    width: Math.min(1, right) - left,
    height: Math.min(1, bottom) - top,
  };
}

function centerIn(line: RecognizedLine, region: PaddleRegion) {
  const x = line.x + line.width / 2;
  const y = line.y + line.height / 2;
  return (
    x >= region.x &&
    x <= region.x + region.width &&
    y >= region.y &&
    y <= region.y + region.height
  );
}

function sameLine(line: RecognizedLine, original: RecognizedLine) {
  return (
    line.x === original.x &&
    line.y === original.y &&
    line.text.trim() === original.text
  );
}

function readExactNumber(
  read: PaddleHeaderRead,
  region: PaddleRegion,
  invoiceNo: string,
) {
  const numbers = read.number.filter((line) => invoiceLabel.test(line.text));
  const [number] = numbers;
  return numbers.length === 1 &&
    number.confidence >= CONFIDENCE &&
    centerIn(number, region) &&
    numberKey(number.text.replace(invoiceLabel, '')) === invoiceNo
    ? number
    : undefined;
}

interface InvoiceNumberPass {
  invoiceId: number;
  invoiceNo: string;
  originalNumber: RecognizedLine;
  regions: [PaddleRegion] | [PaddleRegion, PaddleRegion];
  deliveryPlan?: PaddlePlan;
}

export function planInvoiceNumberPass(
  page: ScanPage,
  invoices: InvoiceCandidate[],
): InvoiceNumberPass | undefined {
  const e = extract([page]);
  const [number] = e.numbers;
  if (
    !e.documentOk ||
    !completeBoundary([page]) ||
    e.numbers.length !== 1 ||
    number.confidence < 0.8
  )
    return;
  const n = number.label;
  const invoiceNo = numberKey(number.text);
  if (
    !invoiceNo ||
    !invoiceLabel.test(n.text) ||
    numberKey(n.text.replace(invoiceLabel, '')) !== invoiceNo ||
    n.y < 0.09 ||
    n.y > 0.36 ||
    n.height > 0.06
  )
    return;
  const exact = invoices.filter((i) => numberKey(i.invoiceNo) === invoiceNo);
  if (
    exact.length !== 1 ||
    !exact[0].eligible ||
    printedDateEvidence(e, exact[0]).conflict
  )
    return;

  const deliveryPlan = planPaddleRecovery(page, invoices);
  const numberRegion =
    deliveryPlan?.regions[0] ??
    crop(
      'number',
      n.x - 0.016,
      n.y - 0.009,
      n.x + n.width + 0.025,
      n.y + n.height + 0.01,
    );
  const description = page.lines.find(
    (l) =>
      /^description$/i.test(l.text.trim()) &&
      l.y > 0.3 &&
      l.y < 0.7 &&
      l.x > 0.17 &&
      l.x < 0.75,
  );
  const headingUnclear =
    description &&
    checkItems(e.rows, exact[0]).conflict &&
    !page.lines.some(
      (l) =>
        /^(?:qty|quantity)$/i.test(l.text.trim()) &&
        l.confidence >= CONFIDENCE &&
        l.x > description.x + 0.15 &&
        Math.abs(l.y - description.y) < 0.024,
    );
  const second = headingUnclear
    ? crop('table', 0.08, description.y - 0.012, 0.98, description.y + 0.024)
    : deliveryPlan?.regions[1];
  return {
    invoiceNo,
    invoiceId: exact[0].id,
    originalNumber: n,
    regions: second ? [numberRegion, second] : [numberRegion],
    deliveryPlan: second?.kind === 'ship' ? deliveryPlan : undefined,
  };
}

export function applyInvoiceNumberPass(
  page: ScanPage,
  plan: InvoiceNumberPass,
  read: PaddleHeaderRead,
): ScanPage | undefined {
  const [numberRegion, second] = plan.regions;
  const number = readExactNumber(read, numberRegion, plan.invoiceNo);
  if (!number) return;
  const delivered =
    plan.deliveryPlan && mergePaddleRecovery(page, plan.deliveryPlan, read);
  if (delivered) return delivered;
  let lines = page.lines.map((l) =>
    sameLine(l, plan.originalNumber) ? number : l,
  );
  if (second?.kind === 'table') {
    const trusted = (read.table || []).filter(
      (l) => l.confidence >= CONFIDENCE && centerIn(l, second),
    );
    const descriptions = trusted.filter((l) =>
      /^description$/i.test(l.text.trim()),
    );
    const quantities = trusted.filter((l) =>
      /^(?:qty|quantity)$/i.test(l.text.trim()),
    );
    if (
      descriptions.length === 1 &&
      quantities.length === 1 &&
      quantities[0].x > descriptions[0].x + 0.15 &&
      Math.abs(quantities[0].y - descriptions[0].y) < 0.014
    ) {
      const isReplacedHeading = (l: RecognizedLine) =>
        centerIn(l, second) &&
        (/^(?:description|qty|quantity)$/i.test(l.text.trim()) ||
          (l.confidence < CONFIDENCE &&
            Math.abs(l.y - descriptions[0].y) < 0.017));
      lines = [
        ...lines.filter((l) => !isReplacedHeading(l)),
        descriptions[0],
        quantities[0],
      ];
    }
  }
  return { ...page, lines };
}

export function planPaddleRecovery(
  page: ScanPage,
  invoices: InvoiceCandidate[],
): PaddlePlan | undefined {
  const evidence = extract([page]);
  const [number] = evidence.numbers;
  const [ship] = evidence.addresses;
  if (
    !evidence.documentOk ||
    !completeBoundary([page]) ||
    evidence.numbers.length !== 1 ||
    evidence.addresses.length !== 1 ||
    number.confidence < 0.8 ||
    ship.label.confidence < 0.75
  )
    return;
  const invoiceNo = numberKey(number.text);
  const destinations = invoices.filter(
    (invoice) => numberKey(invoice.invoiceNo) === invoiceNo,
  );
  if (!invoiceNo || destinations.length !== 1 || !destinations[0].eligible)
    return;

  const n = number.label;
  const address = ship.label;
  // Only an inline invoice number and a separate delivery column have
  // bounded crops that can be corroborated without guessing the layout.
  if (
    numberKey(n.text.replace(invoiceLabel, '')) !== invoiceNo ||
    address.x >= n.x - 0.15 ||
    Math.abs(n.y - address.y) > 0.045 ||
    n.y < 0.09 ||
    n.y > 0.36
  )
    return;

  const candidateDate = dateKey(destinations[0].invoiceDate);
  const printedDates = invoiceDateLines(evidence, n);
  if (
    printedDates.some(
      (line) =>
        !candidateDate ||
        dateKey(line.text.replace(printedInvoiceDate, '')) !== candidateDate,
    )
  )
    return;

  // Stabilize the crop across small variations in the first reader's boxes.
  const edge = (value: number) => Math.round(value * 1000) / 1000;
  const left = edge(address.x - 0.01);
  const top = edge(address.y - 0.009);
  const right = edge(Math.min(address.x + 0.235, n.x - 0.021));
  const block = page.lines
    .filter(
      (line) =>
        line.y > address.y &&
        line.y < address.y + 0.126 &&
        Math.abs(line.x - address.x) <= 0.036 &&
        line.x + line.width <= right &&
        !anyField(line.text) &&
        !tableHeader.test(line.text),
    )
    .sort((a, b) => a.y - b.y);
  if (block.length < 2 || block.length > 8) return;
  const last = block.at(-1);
  const shipRegion = crop(
    'ship',
    left,
    top,
    right,
    edge(last.y + last.height + 0.0085),
  );
  const numberRegion = crop(
    'number',
    n.x - 0.016,
    n.y - 0.009,
    n.x + n.width + 0.025,
    n.y + n.height + 0.01,
  );
  if (
    shipRegion.width < 0.16 ||
    shipRegion.height < 0.037 ||
    numberRegion.height > 0.08
  )
    return;
  return {
    invoiceId: destinations[0].id,
    invoiceNo,
    originalNumber: n,
    regions: [numberRegion, shipRegion],
  };
}

export function mergePaddleRecovery(
  page: ScanPage,
  plan: PaddlePlan,
  read: PaddleHeaderRead,
): ScanPage | undefined {
  const [numberRegion, shipRegion] = plan.regions;
  const number = readExactNumber(read, numberRegion, plan.invoiceNo);
  if (!number) return;
  if (
    read.ship.length < 3 ||
    read.ship.length > 10 ||
    read.ship.filter((line) => addressLabel.test(line.text)).length !== 1 ||
    read.ship.some(
      (line) => line.confidence < CONFIDENCE || !centerIn(line, shipRegion),
    )
  )
    return;

  const firstPass = page.lines.filter((line) => centerIn(line, shipRegion));
  const reread = new Set(read.ship.map((line) => words(line.text)));
  if (
    firstPass.some(
      (line) => line.confidence >= CONFIDENCE && !reread.has(words(line.text)),
    )
  )
    return;

  return {
    page: page.page,
    lines: [
      ...page.lines.filter(
        (line) =>
          !centerIn(line, shipRegion) && !sameLine(line, plan.originalNumber),
      ),
      number,
      ...read.ship,
    ],
  };
}

export function matchSlip(
  pages: ScanPage[],
  invoices: InvoiceCandidate[],
  corrections?: CorrectionContext,
): MatchResult {
  return match(pages, invoices, candidateIndex(invoices, corrections));
}

function pageBoundary(page: ScanPage) {
  const rows = rowsFor(page);
  const pagination = rows.flatMap((row) => {
    const count = [...row.text.matchAll(paginationShape)].length;
    return count || row.lines.some((line) => pageIndexOnly.test(line.text))
      ? [{ row, count }]
      : [];
  });
  const parsed =
    pagination.length === 1 &&
    pagination[0].count === 1 &&
    pageMarker.exec(pagination[0].row.text);
  const marker = parsed
    ? { index: Number(parsed[1]), total: Number(parsed[2]) }
    : undefined;
  const continuations = rows
    .flatMap((row) => row.lines)
    .filter((line) => continuedTitle.test(line.text));
  const uncertain =
    Boolean(
      pagination.length &&
        (!marker ||
          marker.index < 1 ||
          marker.index > marker.total ||
          marker.total > 200 ||
          pagination[0].row.confidence < CONFIDENCE),
    ) ||
    continuations.some((line) => line.confidence < CONFIDENCE) ||
    Boolean(marker?.index === 1 && continuations.length);
  return { marker, continued: continuations.length > 0, uncertain };
}

function completeBoundary(pages: ScanPage[]): boolean {
  const boundaries = pages.map(pageBoundary);
  if (boundaries.some((boundary) => boundary.uncertain)) return false;
  const numbered = boundaries.flatMap((boundary) =>
    boundary.marker ? [boundary.marker] : [],
  );
  if (numbered.length) {
    return (
      numbered.length === pages.length &&
      numbered.every((marker) => marker.total === pages.length) &&
      new Set(numbered.map((marker) => marker.index)).size === pages.length
    );
  }
  const count = boundaries.filter((boundary) => boundary.continued).length;
  return (
    (pages.length === 1 && count === 0) || (pages.length === 2 && count === 1)
  );
}

function numberIdentity(numbers: Field[]): string {
  if (numbers.some((field) => field.confidence < CONFIDENCE)) return '';
  const values = highValues(numbers, numberKey);
  return values.length === 1 ? values[0] : '';
}

export function analyzePages(
  pages: ScanPage[],
  invoices: InvoiceCandidate[],
  independentlyRead?: ReadonlyMap<number, number>,
  corrections?: CorrectionContext,
): SlipProposal[] {
  const index = candidateIndex(invoices, corrections);
  const entries = [...pages]
    .sort((a, b) => a.page - b.page)
    .map((page) => {
      const evidence = extract([page]);
      const [header] = evidence.headers;
      const nearIdentity =
        !header.conflictingTitle &&
        header.titleConfidence >= NEAR_CONFIDENCE &&
        evidence.numbers.length === 1 &&
        evidence.numbers[0].confidence >= NEAR_CONFIDENCE
          ? numberKey(evidence.numbers[0].text)
          : '';
      return {
        page,
        nearIdentity,
        ...pageBoundary(page),
        identity: evidence.documentOk ? numberIdentity(evidence.numbers) : '',
      };
    });
  type Entry = (typeof entries)[number];
  const additions = new Map<Entry, Entry[]>();
  const candidateHeads = new Set<Entry>();
  for (const tail of entries) {
    const tailNumber = tail.identity || tail.nearIdentity;
    if (
      !tailNumber ||
      tail.uncertain ||
      !(tail.marker ? tail.marker.index > 1 : tail.continued)
    )
      continue;
    const heads = entries.filter(
      (head) =>
        !head.uncertain &&
        !head.continued &&
        (head.identity || head.nearIdentity) === tailNumber &&
        (tail.marker
          ? head.marker?.index === 1 && head.marker.total === tail.marker.total
          : !head.marker),
    );
    heads.forEach((head) => candidateHeads.add(head));
    // Borderline numbers identify possible companions for review, but only
    // the original high-confidence route may group and attach the pages.
    if (
      heads.length === 1 &&
      tail.identity &&
      heads[0].identity === tail.identity
    )
      additions.set(heads[0], [...(additions.get(heads[0]) || []), tail]);
  }
  const groups = new Map<Entry, SlipProposal>();
  const assigned = new Set<Entry>();
  for (const [head, tails] of additions) {
    const members = [head, ...tails]
      .map((entry) => entry.page)
      .sort((a, b) => a.page - b.page);
    if (!completeBoundary(members)) continue;
    const result = match(members, invoices, index, independentlyRead);
    if (!result.verified) continue;
    groups.set(head, { pages: members.map((page) => page.page), result });
    tails.forEach((tail) => assigned.add(tail));
  }
  return entries.flatMap((entry) => {
    if (assigned.has(entry)) return [];
    const group = groups.get(entry);
    if (group) return [group];
    let result = match([entry.page], invoices, index, independentlyRead);
    if (result.verified && candidateHeads.has(entry)) {
      result = {
        verified: false,
        invoiceNumberConfidence: result.invoiceNumberConfidence,
        route: 'review',
        candidates: result.candidates,
        reasons: [
          'Page sequence is incomplete or ambiguous. Verify all continuation pages.',
        ],
      };
    }
    return [{ pages: [entry.page.page], result }];
  });
}

export function readPackingCorrectionOptions(
  pages: ScanPage[],
  invoice: InvoiceCandidate,
  knownCustomerNames: string[],
): CorrectionOption[] {
  const e = extract(pages);
  return correctionOptions(
    {
      customers: [
        ...highValues(e.customers, (value) => value),
        ...[...e.billing, ...e.addresses]
          .map((field) => recipient(field))
          .filter(Boolean),
      ],
      addresses: e.addresses
        .filter((field) => field.confidence >= CONFIDENCE)
        .flatMap((field) => {
          const start = field.parts.findIndex((part) =>
            billingAddressLine.test(words(part)),
          );
          return start < 0 ? [] : [field.parts.slice(start).join(' ')];
        }),
    },
    invoice,
    knownCustomerNames,
  );
}
