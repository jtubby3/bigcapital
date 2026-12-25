import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import { createHash, randomUUID } from 'node:crypto';
import {
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { TENANCY_DB_CONNECTION } from '../Tenancy/TenancyDB/TenancyDB.constants';
import { TenancyContext } from '../Tenancy/TenancyContext.service';
import { S3_CLIENT } from '../S3/S3.module';
import { SaleInvoice } from '../SaleInvoices/models/SaleInvoice';
import { TenantModelProxy } from '../System/models/TenantBaseModel';
import { AuthorizationGuard } from '../Roles/Authorization.guard';
import { LocalPackingScan } from './LocalPackingScan';
import { PackingSlipCorrectionsService } from './PackingSlipCorrections.service';
import {
  analyzePages,
  matchSlip,
  readInvoiceNumberConfidence,
  readPackingCorrectionOptions,
} from './packingSlipMatching';
import {
  addPaddleSuggestions,
  verifyScanOnlyMatches,
} from './packingSlipPaddle';
import {
  InvoiceCandidate,
  MatchResult,
  PaddleRegion,
  PackingSlipSelection,
  ScanPage,
  ScanPageProgress,
  SlipProposal,
} from './packingSlip.types';
import {
  assertMailSize,
  invoiceFingerprint,
  requireVersion,
  validateGroups,
  validateScanFile,
  validateSelections,
  MAX_SCAN_BYTES,
} from './packingSlipValidation';
import { requirePackingAccess } from './PackingSlips.guard';

const PADDLE_PASS_TIMEOUT_MS = 20000;
const PADDLE_REVIEW_PAGES = 2;

const BATCH = 'packing_scan_batches',
  FILE = 'packing_scan_files',
  SLIP = 'packing_scan_slips',
  CONFIRMATION_BATCH = 'packing_scan_confirmation_batches';
const json = (value: any) =>
  typeof value === 'string' ? JSON.parse(value) : value;
const unpack = (row: any) =>
  row && {
    ...row,
    pages: json(row.pages),
    evidence: json(row.evidence),
    pageData: json(row.pageData),
  };
const hash = (bytes: Buffer | string) =>
  createHash('sha256').update(bytes).digest('hex');
const date = (value: any) =>
  value
    ? String(value instanceof Date ? value.toISOString() : value).slice(0, 10)
    : '';
function matchOutcome(
  evidence?: MatchResult,
): 'automatic' | 'paddle' | 'review' {
  if (!evidence?.verified || !evidence.invoiceId) return 'review';
  return evidence.paddleSuggestion ? 'paddle' : 'automatic';
}

@Injectable()
export class PackingSlipsService {
  private rowMatchCache?: { key: string; proposals: SlipProposal[] };
  constructor(
    @Inject(TENANCY_DB_CONNECTION) private readonly db: () => Knex,
    @Inject(SaleInvoice.name)
    private readonly invoices: TenantModelProxy<typeof SaleInvoice>,
    @Inject(S3_CLIENT) private readonly s3: S3Client,
    private readonly config: ConfigService,
    private readonly cls: ClsService,
    private readonly tenancy: TenancyContext,
    private readonly authorization: AuthorizationGuard,
    private readonly native: LocalPackingScan,
    @InjectQueue('packing-slip-scan') private readonly queue: Queue,
    @InjectQueue('SendSaleInvoiceQueue') private readonly mailQueue: Queue,
    private readonly corrections: PackingSlipCorrectionsService,
  ) {}
  async access(write = false, remove = false) {
    requirePackingAccess(
      await this.authorization.getAbilityForUser(),
      write,
      remove,
    );
  }
  private correctionContext(trx?: Knex.Transaction) {
    return this.corrections.context(trx, !!trx);
  }
  async listCorrections() {
    await this.access();
    return this.corrections.list();
  }
  async forgetCorrection(id: number) {
    await this.access(true);
    return this.corrections.forget(id);
  }
  async correctionOptions(id: number, invoiceId: number) {
    await this.access();
    const slip = await this.slip(id),
      file = await this.file(slip.fileId),
      invoice = await this.loadInvoice(invoiceId);
    if (!invoice) throw new NotFoundException('Invoice no longer exists.');
    if (slip.superseded || file.status !== 'ready')
      throw new ConflictException('The scan changed. Reopen review.');
    return {
      slipVersion: slip.version,
      invoiceId,
      invoiceFingerprint: invoiceFingerprint(invoice),
      options: readPackingCorrectionOptions(
        (file.pageData || []).filter((page) => slip.pages.includes(page.page)),
        invoice,
        await this.corrections.knownCustomerNames(),
      ),
    };
  }
  async health() {
    await this.access();
    return this.native.health();
  }
  async mailJobStatus(id: string) {
    const ability = await this.authorization.getAbilityForUser();
    if (!ability.can('Edit', 'SaleInvoice'))
      throw new ForbiddenException('Invoice edit permission required.');
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(id))
      throw new NotFoundException('Email job not found.');
    const job = await this.mailQueue.getJob(id);
    if (
      !job ||
      job.data.organizationId !== this.cls.get('organizationId') ||
      job.data.userId !== this.cls.get('userId')
    )
      throw new NotFoundException('Email job not found.');
    const state = await job.getState();
    return {
      state,
      error:
        state === 'failed'
          ? 'Invoice email failed. Review the invoice and packing slip selection before sending again.'
          : undefined,
    };
  }
  async createBatch() {
    await this.access(true);
    const [id] = await this.db()(BATCH).insert({
      userId: this.cls.get('userId'),
    });
    return this.batch(id);
  }
  async listBatches() {
    await this.access();
    const rows = await this.db()(BATCH)
      .select(
        '*',
        this.db().raw('UNIX_TIMESTAMP(??) as ??', [
          'createdAt',
          'createdAtEpoch',
        ]),
      )
      .orderBy('id', 'desc')
      .limit(50);
    return rows.map((row) => this.batchView(row));
  }
  private confirmationBatch(
    filter: { scanBatchId: number } | { confirmationBatchId: number },
    trx?: Knex.Transaction,
  ) {
    return (trx || this.db())(CONFIRMATION_BATCH).where(filter).first();
  }
  private async batch(id: number, trx?: Knex.Transaction, lock = false) {
    const sql = trx || this.db();
    const q = sql(BATCH)
      .select(
        '*',
        sql.raw('UNIX_TIMESTAMP(??) as ??', ['createdAt', 'createdAtEpoch']),
      )
      .where({ id });
    if (lock) q.forUpdate();
    const row = await q.first();
    if (!row) throw new NotFoundException('Scan batch not found.');
    return this.batchView(row);
  }
  private batchView(row: any) {
    const { createdAtEpoch, ...value } = row;
    return {
      ...value,
      cancelled: !!value.cancelled,
      scanOnly: !!value.scanOnly,
      createdAt: new Date(Number(createdAtEpoch) * 1000).toISOString(),
    };
  }
  private async requireEditableBatch(id: number, trx?: Knex.Transaction) {
    if ((await this.batch(id, trx)).scanOnly)
      throw new ConflictException(
        'This is a scan-only batch. Its results cannot change invoice attachments.',
      );
  }
  private async file(id: number, trx?: Knex.Transaction, lock = false) {
    const q = (trx || this.db())(FILE).where({ id });
    if (lock) q.forUpdate();
    const row = await q.first();
    if (!row) throw new NotFoundException('Scan file not found.');
    return unpack(row);
  }
  private async slip(id: number, trx?: Knex.Transaction, lock = false) {
    const q = (trx || this.db())(SLIP).where({ id });
    if (lock) q.forUpdate();
    const row = await q.first();
    if (!row) throw new NotFoundException('Packing slip not found.');
    return unpack(row);
  }
  private async paddleReview(
    file: { key: string; mime: string },
    pages: ScanPage[],
    invoices: InvoiceCandidate[],
    proposals: SlipProposal[],
    pending: Set<number>,
    budget: { remaining: number; until: number },
    source?: Buffer,
    scanOnly = false,
  ): Promise<SlipProposal[]> {
    if (!this.native?.paddleEnabled || !budget.remaining) return proposals;
    const read = async (page: number, regions: PaddleRegion[]) => {
      if (!budget.remaining || budget.until - Date.now() < 500)
        return undefined;
      budget.remaining--;
      source ??= await this.read(file.key);
      const timeout = Math.min(
        PADDLE_PASS_TIMEOUT_MS,
        budget.until - Date.now(),
      );
      return this.native.scanPaddleHeader(
        source,
        file.mime,
        page,
        regions,
        timeout,
      );
    };
    return scanOnly
      ? verifyScanOnlyMatches(pages, invoices, proposals, read)
      : addPaddleSuggestions(pages, invoices, proposals, pending, read);
  }

  private async linkedMatches(keys: string[]) {
    if (!keys.length) return new Map();
    const rows = await this.db()(SLIP)
      .join('document_links', 'document_links.documentId', `${SLIP}.documentId`)
      .join('sales_invoices', 'sales_invoices.id', `${SLIP}.invoiceId`)
      .where(`${SLIP}.status`, 'attached')
      .where(`${SLIP}.superseded`, false)
      .where('document_links.modelRef', 'SaleInvoice')
      .whereRaw('?? = ??', ['document_links.modelId', `${SLIP}.invoiceId`])
      .whereIn(`${SLIP}.activeKey`, keys)
      .select(
        `${SLIP}.activeKey`,
        `${SLIP}.invoiceId`,
        'sales_invoices.invoiceNo',
      );
    return new Map<string, { invoiceId: number; invoiceNo: string }>(
      rows.map(({ activeKey, invoiceId, invoiceNo }) => [
        activeKey,
        { invoiceId, invoiceNo },
      ]),
    );
  }

  async getBatch(id: number, recheck = false) {
    await this.access();
    const batch = await this.batch(id);
    const preparation = await this.confirmationBatch(
      batch.scanOnly ? { scanBatchId: id } : { confirmationBatchId: id },
    );
    const files = await this.db()(FILE).where({ batchId: id }).orderBy('id');
    const savedPages = new Map<number, ScanPage[]>();
    const slips = await this.db()(SLIP)
      .where({ batchId: id, superseded: false })
      .orderBy('id');
    const linked =
      preparation && !batch.scanOnly
        ? await this.linkedMatches(
            slips
              .filter((slip) => ['review', 'duplicate'].includes(slip.status))
              .map((slip) => slip.identityHash),
          )
        : undefined;
    const targets = await Promise.all(
      [...new Set(slips.map((s) => s.invoiceId).filter(Boolean))].map((id) =>
        this.loadInvoice(id),
      ),
    );
    const invoiceMap = new Map(targets.filter(Boolean).map((i) => [i.id, i]));
    const shouldReassess = (slip: any) =>
      slip.status === 'review' &&
      (recheck || !unpack(slip).evidence?.paddleSuggestion);
    const hasReview =
      !batch.scanOnly && !preparation && slips.some(shouldReassess);
    const auto =
      hasReview ||
      slips.some(
        (s) => s.status === 'attached' && s.confirmedBy === 'automatic',
      )
        ? await this.loadInvoices()
        : undefined;
    const corrections = hasReview ? await this.correctionContext() : undefined;
    const reviewMatches = new Map<number, ReturnType<typeof analyzePages>>();
    if (hasReview && auto) {
      const budget = {
        remaining: PADDLE_REVIEW_PAGES,
        until: Date.now() + 27000,
      };
      const pendingFiles = new Set(
        slips.filter(shouldReassess).map((slip) => slip.fileId),
      );
      for (const file of files) {
        if (
          file.status === 'ready' &&
          file.pageData &&
          pendingFiles.has(file.id)
        ) {
          const pages: ScanPage[] = unpack(file).pageData;
          const primary = analyzePages(pages, auto, undefined, corrections);
          const pendingPages = new Set<number>();
          for (const row of slips) {
            if (row.fileId !== file.id || !shouldReassess(row)) continue;
            const group = unpack(row).pages;
            if (group.length === 1) pendingPages.add(group[0]);
          }
          reviewMatches.set(
            file.id,
            recheck
              ? await this.paddleReview(
                  file,
                  pages,
                  auto,
                  primary,
                  pendingPages,
                  budget,
                )
              : primary,
          );
        }
      }
    }
    return {
      ...batch,
      confirmationBatchId: batch.scanOnly
        ? preparation?.confirmationBatchId
        : undefined,
      sourceScanBatchId: batch.scanOnly ? undefined : preparation?.scanBatchId,
      files: await Promise.all(
        files.map(async (file) => {
          const { id, name, status, error, pageCount } = file;
          const progress =
            status === 'processing' && !batch.cancelled
              ? await this.scanProgress(file)
              : undefined;
          return {
            id,
            name,
            status,
            error,
            pageCount,
            ...(progress && { progress }),
          };
        }),
      ),
      slips: await Promise.all(
        slips.map(async (raw) => {
          const slip = unpack(raw),
            invoice = invoiceMap.get(slip.invoiceId),
            file = files.find((f) => f.id === slip.fileId);
          const stale =
            slip.status === 'attached' &&
            !(await this.isCurrent(slip, invoice, undefined, auto));
          const proposals =
            shouldReassess(slip) && reviewMatches.get(slip.fileId);
          const group =
            proposals &&
            proposals.find(
              (proposal) => proposal.pages.join(',') === slip.pages.join(','),
            );
          let evidence = group
            ? group.result
            : proposals
              ? {
                  ...slip.evidence,
                  verified: false,
                  invoiceId: undefined,
                  route: 'review',
                  reasons: [
                    'The full scan suggests a different page grouping. Review the original pages before confirming.',
                  ],
                }
              : hasReview && shouldReassess(slip)
                ? {
                    ...slip.evidence,
                    verified: false,
                    invoiceId: undefined,
                    route: 'review',
                    reasons: [
                      'Current invoices or saved scan data are unavailable. Review before attaching.',
                    ],
                  }
                : slip.evidence;
          if (evidence && evidence.invoiceNumberConfidence == null) {
            if (!savedPages.has(slip.fileId))
              savedPages.set(slip.fileId, unpack(file)?.pageData || []);
            const confidence = readInvoiceNumberConfidence(
              (savedPages.get(slip.fileId) || []).filter((page) =>
                slip.pages.includes(page.page),
              ),
            );
            if (confidence !== undefined)
              evidence = { ...evidence, invoiceNumberConfidence: confidence };
          }
          return {
            id: slip.id,
            fileId: slip.fileId,
            name: this.filename(invoice, slip),
            pages: slip.pages,
            status: stale ? 'stale' : slip.status,
            version: slip.version,
            invoiceId: slip.invoiceId,
            invoiceNo: invoice?.invoiceNo,
            customerName: invoice?.customerName,
            evidence,
            scanOutcome: batch.scanOnly ? matchOutcome(evidence) : undefined,
            existingAttachment: linked?.get(slip.identityHash),
            error: stale
              ? 'Invoice or attachment changed. Review and confirm again.'
              : slip.error,
            sourceName: file?.name,
          };
        }),
      ),
    };
  }
  private async put(bytes: Buffer, mime: string): Promise<string> {
    const organization = this.cls.get<string>('organizationId');
    if (!organization)
      throw new BadRequestException('Tenant context required.');
    const key = `${organization}/packing-slips/${randomUUID()}`;
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.config.get('s3.bucket'),
        Key: key,
        Body: bytes,
        ContentType: mime,
        ACL: 'private',
      }),
    );
    return key;
  }
  private async removeObject(key: string) {
    await this.s3.send(
      new DeleteObjectCommand({
        Bucket: this.config.get('s3.bucket'),
        Key: key,
      }),
    );
  }
  private async read(key: string, max = MAX_SCAN_BYTES): Promise<Buffer> {
    if (!key?.startsWith(`${this.cls.get('organizationId')}/packing-slips/`))
      throw new BadRequestException('Invalid scan storage reference.');
    const result = await this.s3.send(
      new GetObjectCommand({ Bucket: this.config.get('s3.bucket'), Key: key }),
    );
    if (result.ContentLength > max)
      throw new BadRequestException('Scan object exceeds the permitted size.');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of result.Body as any) {
      const b = Buffer.from(chunk);
      size += b.length;
      if (size > max) {
        (result.Body as any)?.destroy?.();
        throw new BadRequestException(
          'Scan object exceeds the permitted size.',
        );
      }
      chunks.push(b);
    }
    return Buffer.concat(chunks);
  }
  async addFile(batchId: number, file: Express.Multer.File) {
    await this.access(true);
    if (!file) throw new BadRequestException('Choose a scan file.');
    const bytes = file.buffer,
      mime = validateScanFile(bytes, file.originalname),
      contentHash = hash(bytes);
    let key: string;
    try {
      const result = await this.db().transaction(async (trx) => {
        const batch = await this.batch(batchId, trx, true);
        if (batch.scanOnly)
          throw new ConflictException(
            'Start a new batch to upload another file.',
          );
        if (batch.cancelled)
          throw new ConflictException(
            'This batch is cancelled. Create a new batch to upload scans.',
          );
        const existing = await trx(FILE)
          .where({ batchId, contentHash })
          .first();
        if (existing) return existing;
        const count = await trx(FILE)
          .where({ batchId })
          .count({ total: 'id' })
          .first();
        if (Number(count.total) >= 20)
          throw new BadRequestException('A batch supports up to 20 files.');
        const previous = await trx(FILE)
          .where({ contentHash, status: 'ready' })
          .whereIn(
            'batchId',
            trx(BATCH).select('id').where({ scanOnly: false }),
          )
          .first();
        key = previous?.key || (await this.put(bytes, mime));
        const [id] = await trx(FILE).insert({
          batchId,
          userId: this.cls.get('userId'),
          key,
          mime,
          contentHash,
          name: file.originalname,
          status: previous ? 'duplicate' : 'queued',
          error: previous
            ? `Already scanned in batch ${previous.batchId}. Open that batch to review its matches.`
            : null,
          pageCount: previous?.pageCount || 0,
        });
        return trx(FILE).where({ id }).first();
      });
      if (result.status === 'queued') await this.enqueue(result.id);
      return {
        id: result.id,
        name: result.name,
        status: result.status,
        error: result.error,
      };
    } catch (error) {
      if (key && !(await this.db()(FILE).where({ key }).first()))
        await this.removeObject(key).catch(() => undefined);
      throw error;
    }
  }
  async rescan(fileId: number) {
    await this.access(true);
    const userId = this.cls.get('userId');
    const { batchId, queuedId } = await this.db().transaction(async (trx) => {
      const source = await this.file(fileId, trx, true);
      if (!['ready', 'duplicate'].includes(source.status))
        throw new ConflictException('Wait for the original scan to finish.');
      const [batchId] = await trx(BATCH).insert({ userId, scanOnly: true });
      const [queuedId] = await trx(FILE).insert({
        batchId,
        userId,
        key: source.key,
        name: source.name,
        mime: source.mime,
        contentHash: source.contentHash,
        status: 'queued',
      });
      return { batchId, queuedId };
    });
    await this.enqueue(queuedId);
    return this.batch(batchId);
  }
  async prepareConfirmationBatch(id: number) {
    await this.access(true);
    const userId = this.cls.get('userId');
    return this.db().transaction(async (trx) => {
      const source = await this.batch(id, trx, true);
      if (!source.scanOnly || source.cancelled)
        throw new ConflictException('Choose a completed scan-only batch.');
      const prepared = await this.confirmationBatch({ scanBatchId: id }, trx);
      if (prepared) return this.batch(prepared.confirmationBatchId, trx);

      const files = await trx(FILE).where({ batchId: id }).orderBy('id');
      if (!files.length || files.some((file) => file.status !== 'ready'))
        throw new ConflictException('All files must finish scanning first.');
      const slips = (
        await trx(SLIP).where({ batchId: id, superseded: false }).orderBy('id')
      ).map(unpack);
      if (
        !slips.length ||
        slips.some(
          (slip) =>
            slip.status !== 'review' ||
            slip.documentId ||
            slip.invoiceId ||
            slip.activeKey,
        )
      ) {
        throw new ConflictException(
          'The scan has no pending matches to prepare.',
        );
      }

      const invoiceIds = [
        ...new Set<number>(
          slips
            .filter(({ evidence }) => matchOutcome(evidence) === 'automatic')
            .map(({ evidence }) => evidence.invoiceId),
        ),
      ];
      const invoices = new Map(
        (await this.matchedInvoices(invoiceIds, trx)).map((invoice) => [
          invoice.id,
          invoice,
        ]),
      );
      const [batchId] = await trx(BATCH).insert({ userId, scanOnly: false });
      const fileIds = new Map<number, number>();
      for (const file of files) {
        const [fileId] = await trx(FILE).insert({
          batchId,
          userId,
          key: file.key,
          name: file.name,
          mime: file.mime,
          contentHash: file.contentHash,
          pageCount: file.pageCount,
          pageData: JSON.stringify(unpack(file).pageData),
          status: 'ready',
        });
        fileIds.set(file.id, fileId);
      }
      for (const slip of slips) {
        let evidence: MatchResult = slip.evidence;
        let fingerprint: string | undefined;
        if (matchOutcome(evidence) === 'automatic') {
          const candidate = evidence.candidates.find(
            (entry) => entry.invoiceId === evidence.invoiceId,
          );
          const invoice = invoices.get(evidence.invoiceId);
          if (
            invoice?.eligible &&
            candidate &&
            candidate.invoiceNo === invoice.invoiceNo &&
            candidate.customerName === invoice.customerName
          ) {
            fingerprint = invoiceFingerprint(invoice);
          } else {
            evidence = {
              ...evidence,
              verified: false,
              invoiceId: undefined,
              reasons: [
                'Invoice details changed since the scan. Review before attaching.',
                ...evidence.reasons,
              ],
            };
          }
        }
        await trx(SLIP).insert({
          batchId,
          fileId: fileIds.get(slip.fileId),
          pages: JSON.stringify(slip.pages),
          evidence: JSON.stringify(evidence),
          status: 'review',
          identityHash: slip.identityHash,
          invoiceFingerprint: fingerprint,
        });
      }
      await trx(CONFIRMATION_BATCH).insert({
        scanBatchId: id,
        confirmationBatchId: batchId,
      });
      return this.batch(batchId, trx);
    });
  }
  private jobId(organizationId: string, file: any) {
    return `packing-${hash(organizationId)}-${file.id}-${file.attempt}`;
  }
  private async scanProgress(file: { id: number; attempt: number }) {
    const job = await this.queue
      .getJob(this.jobId(this.cls.get<string>('organizationId'), file))
      .catch(() => undefined);
    const progress = job?.progress as Partial<ScanPageProgress> | undefined;
    const { scannedPages, totalPages } = progress || {};
    if (
      Number.isInteger(scannedPages) &&
      Number.isInteger(totalPages) &&
      totalPages > 0 &&
      scannedPages >= 0 &&
      scannedPages <= totalPages
    )
      return { scannedPages, totalPages };
  }
  private async enqueue(fileId: number) {
    const file = await this.file(fileId),
      organizationId = this.cls.get<string>('organizationId');
    const batch = await this.batch(file.batchId);
    const userId = file.userId ?? batch.userId;
    if (batch.cancelled || !['queued', 'processing'].includes(file.status))
      return;
    try {
      await this.queue.add(
        'scan',
        { organizationId, userId, fileId, attempt: file.attempt },
        {
          jobId: this.jobId(organizationId, file),
          attempts: 2,
          backoff: { type: 'exponential', delay: 3000 },
          removeOnComplete: 100,
          removeOnFail: 100,
        },
      );
    } catch (error) {
      await this.db()(FILE)
        .where({ id: fileId, attempt: file.attempt, status: file.status })
        .update({
          status: 'failed',
          error: 'Could not queue scan. Resume this file.',
        });
      throw error;
    }
  }
  async retry(fileId: number) {
    await this.access(true);
    let enqueue = false;
    await this.db().transaction(async (trx) => {
      const file = await this.file(fileId, trx, true),
        batch = await this.batch(file.batchId, trx);
      if (batch.cancelled)
        throw new ConflictException('Cancelled batches cannot be retried.');
      if (
        !['queued', 'processing', 'failed', 'cancelled'].includes(file.status)
      )
        throw new ConflictException('This file has already finished.');
      const job = await this.queue.getJob(
        this.jobId(this.cls.get('organizationId'), file),
      );
      const state = job ? await job.getState() : undefined;
      if (
        [
          'active',
          'waiting',
          'delayed',
          'waiting-children',
          'prioritized',
        ].includes(state)
      )
        return;
      const attempt =
        !job && ['queued', 'processing'].includes(file.status)
          ? file.attempt
          : file.attempt + 1;
      await trx(FILE)
        .where({ id: fileId, attempt: file.attempt, status: file.status })
        .update({ status: 'queued', attempt, error: null });
      enqueue = true;
    });
    if (enqueue) await this.enqueue(fileId);
    return { status: 'queued' };
  }
  async cancel(id: number) {
    await this.access(true);
    await this.db().transaction(async (trx) => {
      await this.batch(id, trx, true);
      await trx(BATCH).where({ id }).update({ cancelled: true });
      await trx(FILE).where({ batchId: id, status: 'queued' }).update({
        status: 'cancelled',
        error: 'Batch cancelled. Existing attachments are preserved.',
      });
    });
    return { status: 'cancelled' };
  }
  async processFile(
    fileId: number,
    attempt?: number,
    onProgress?: (progress: ScanPageProgress) => Promise<void>,
  ) {
    const deadline = Date.now() + 20 * 60 * 1000;
    const file = await this.file(fileId);
    if (
      (attempt !== undefined && file.attempt !== attempt) ||
      ['ready', 'duplicate', 'cancelled'].includes(file.status)
    )
      return;
    const expected = { id: fileId, attempt: file.attempt };
    try {
      await this.access(true);
      const batch = await this.batch(file.batchId);
      if (batch.cancelled) {
        await this.db()(FILE).where(expected).update({ status: 'cancelled' });
        return;
      }
      await this.db()(FILE)
        .where(expected)
        .update({ status: 'processing', error: null });
      await onProgress?.({ scannedPages: 0, totalPages: 0 });
      const source = await this.read(file.key);
      const pages: ScanPage[] =
        file.pageData ||
        (await this.native.scan(source, file.mime, { onProgress }));
      if (file.pageData) {
        await onProgress?.({
          scannedPages: pages.length,
          totalPages: pages.length,
        });
      }
      if (!pages.length || pages.length > 200)
        throw new BadRequestException(
          'Each file must contain between 1 and 200 pages.',
        );
      await this.db().transaction(async (trx) => {
        await this.batch(file.batchId, trx, true);
        const others = await trx(FILE)
          .where({ batchId: file.batchId })
          .whereNot({ id: fileId })
          .sum({ total: 'pageCount' })
          .first();
        if (Number(others.total || 0) + pages.length > 500)
          throw new BadRequestException(
            'Batch exceeds 500 pages. Split the scan into another batch.',
          );
        await trx(FILE)
          .where(expected)
          .update({ pageData: JSON.stringify(pages), pageCount: pages.length });
      });
      const candidates = (await this.loadInvoices()) || [];
      const primary = analyzePages(
        pages,
        candidates,
        batch.scanOnly ? new Map() : undefined,
        batch.scanOnly ? undefined : await this.correctionContext(),
      );
      const proposals = await this.paddleReview(
        file,
        pages,
        candidates,
        primary,
        new Set(pages.map((page) => page.page)),
        {
          remaining: batch.scanOnly ? pages.length : PADDLE_REVIEW_PAGES,
          until: batch.scanOnly
            ? deadline
            : Math.min(deadline, Date.now() + 27000),
        },
        source,
        !!batch.scanOnly,
      );
      validateGroups(
        proposals.map((p) => p.pages),
        pages.length,
      );
      await this.db().transaction(async (trx) => {
        const currentBatch = await this.batch(file.batchId, trx, true);
        const active = await this.file(fileId, trx, true);
        if (active.attempt !== file.attempt)
          throw new ConflictException('Scan attempt superseded.');
        const existing = await trx(SLIP).where({ fileId }).first();
        if (!existing) {
          for (const proposal of proposals)
            await trx(SLIP).insert({
              batchId: file.batchId,
              fileId,
              pages: JSON.stringify(proposal.pages),
              evidence: JSON.stringify(proposal.result),
              identityHash: hash(
                `${file.contentHash}:${proposal.pages.join(',')}`,
              ),
              status: 'review',
            });
        }
        await trx(FILE)
          .where(expected)
          .update({
            status: currentBatch.cancelled ? 'cancelled' : 'ready',
            error: currentBatch.cancelled
              ? 'Batch cancelled. Review unfinished slips separately.'
              : null,
          });
      });
    } catch (error) {
      await this.db()(FILE)
        .where(expected)
        .update({
          status: 'failed',
          error:
            error instanceof BadRequestException ||
            error instanceof ConflictException ||
            /^(?:Invalid (?:PDF document|image data|single-page image)|Encrypted or locked PDFs are not supported|PDF must contain between 1 and 200 pages|Image exceeds 40 million decoded pixels|PDF page dimensions are invalid)\.$/.test(
              error.message || '',
            )
              ? error.message
              : 'Scan processing failed. Retry the file or check local recognition availability.',
        });
      throw error;
    }
  }
  async candidate(id: number) {
    await this.access();
    const invoice = await this.loadInvoice(id);
    if (!invoice) throw new NotFoundException('Invoice no longer exists.');
    return { ...invoice, fingerprint: invoiceFingerprint(invoice) };
  }
  async candidates(search = '') {
    await this.access();
    const query = this.invoices()
      .query()
      .joinRelated('customer')
      .select('sales_invoices.*')
      .withGraphFetched('[customer, entries.item]')
      .orderBy('sales_invoices.id', 'desc')
      .limit(50);
    const text = search.trim();
    if (text)
      query.where((builder) =>
        builder
          .where('sales_invoices.invoiceNo', 'like', `%${text}%`)
          .orWhere('sales_invoices.referenceNo', 'like', `%${text}%`)
          .orWhere('customer.displayName', 'like', `%${text}%`),
      );
    return (await query).map((row) => {
      const value = this.mapInvoice(row);
      return { ...value, fingerprint: invoiceFingerprint(value) };
    });
  }
  private async loadInvoice(
    id: number,
    trx?: Knex.Transaction,
  ): Promise<InvoiceCandidate | undefined> {
    const row = await this.invoices()
      .query(trx)
      .findById(id)
      .withGraphFetched('[customer, entries.item]');
    return row ? this.mapInvoice(row) : undefined;
  }
  private async matchedInvoices(ids: number[], trx: Knex.Transaction) {
    if (!ids.length) return [];
    const rows = await this.invoices()
      .query(trx)
      .whereIn('id', ids)
      .withGraphFetched('[customer, entries.item]');
    return rows.map((row) => this.mapInvoice(row));
  }
  private async loadInvoices(
    trx?: Knex.Transaction,
    lock = false,
  ): Promise<InvoiceCandidate[] | null> {
    const query = this.invoices()
      .query(trx)
      .withGraphFetched('[customer, entries.item]')
      .orderBy('id', 'desc')
      .limit(5001);
    if (lock) query.forShare();
    const rows = await query;
    return rows.length > 5000 ? null : rows.map((row) => this.mapInvoice(row));
  }
  private mapInvoice(i: SaleInvoice): InvoiceCandidate {
    const c = i.customer;
    const address =
      i.shippingAddressText ??
      (c
        ? [
            c.shippingAddress1,
            c.shippingAddress2,
            c.shippingAddressCity,
            c.shippingAddressState,
            c.shippingAddressPostcode,
            c.shippingAddressCountry,
          ]
            .filter(Boolean)
            .join('\n')
        : '');
    return {
      id: i.id,
      invoiceNo: i.invoiceNo || '',
      customerId: i.customerId,
      customerName: c?.displayName || '',
      shippingAddress: address,
      referenceNo: i.referenceNo || '',
      trackingNo: i.trackingNo || '',
      shippingDate: date(i.shippingDate),
      invoiceDate: date(i.invoiceDate),
      eligible: !!i.deliveredAt,
      entries: (i.entries || []).map((e) => ({
        code: e.item?.code || '',
        name: e.item?.name || '',
        description: e.description || '',
        quantity: Number(e.quantity),
        unit: (e.item as any)?.unit || undefined,
      })),
    };
  }

  private filename(invoice: InvoiceCandidate | undefined, slip: any) {
    return `Packing-slip-${(invoice?.invoiceNo || 'review').replace(/[^a-zA-Z0-9._-]/g, '_')}-${slip.id}.pdf`;
  }
  private async isCurrent(
    slip: any,
    invoice: InvoiceCandidate | undefined,
    trx?: Knex.Transaction,
    candidates?: InvoiceCandidate[] | null,
  ): Promise<boolean> {
    if (
      slip.status !== 'attached' ||
      !invoice?.eligible ||
      slip.invoiceFingerprint !== invoiceFingerprint(invoice) ||
      !slip.documentId
    )
      return false;
    const sql = trx || this.db();
    const link = await sql('document_links')
      .where({
        documentId: slip.documentId,
        modelRef: 'SaleInvoice',
        modelId: invoice.id,
      })
      .first();
    const doc = await sql('documents').where({ id: slip.documentId }).first();
    if (!link || !doc) return false;
    if (slip.confirmedBy === 'automatic') {
      const all =
        candidates === undefined ? await this.loadInvoices(trx) : candidates;
      if (!all) return false;
      const file = await this.file(slip.fileId, trx);
      const result = matchSlip(
        file.pageData.filter((p) => slip.pages.includes(p.page)),
        all,
      );
      return result.verified && result.invoiceId === invoice.id;
    }
    return true;
  }
  private async currentRowMatch(slip: any, file: any, trx?: Knex.Transaction) {
    const invoices = await this.loadInvoices(trx);
    const corrections = await this.correctionContext(trx);
    if (!invoices)
      throw new ConflictException(
        'Automatic verification is unavailable. Review this slip manually.',
      );
    const key = hash(
      JSON.stringify([
        this.cls?.get('organizationId'),
        file.id,
        file.key,
        file.pageData || [],
        invoices,
        corrections,
      ]),
    );
    // Reuse assessment only when the full scan and current invoice set agree.
    if (this.rowMatchCache?.key !== key)
      this.rowMatchCache = {
        key,
        proposals: analyzePages(
          file.pageData || [],
          invoices,
          undefined,
          corrections,
        ),
      };
    return this.rowMatchCache.proposals.find(
      (proposal) => proposal.pages.join(',') === slip.pages.join(','),
    )?.result;
  }
  async attachMatch(id: number, invoiceId: number, version: number) {
    return this.confirm(id, invoiceId, version, undefined, true);
  }
  async confirm(
    id: number,
    invoiceId: number,
    version: number,
    expectedFingerprint?: string,
    fromMatchedRow = false,
    rememberCorrections: string[] = [],
  ) {
    await this.access(true);
    if (
      !Array.isArray(rememberCorrections) ||
      rememberCorrections.length > 4 ||
      rememberCorrections.some(
        (key) => typeof key !== 'string' || key.length > 1200,
      )
    )
      throw new BadRequestException('Choose valid printed corrections.');
    if (fromMatchedRow && rememberCorrections.length)
      throw new BadRequestException(
        'Only explicit review can remember corrections.',
      );
    if (!Number.isSafeInteger(invoiceId) || invoiceId < 1)
      throw new BadRequestException('Choose an existing invoice.');
    const current = await this.slip(id),
      file = await this.file(current.fileId);
    await this.requireEditableBatch(file.batchId);
    if (fromMatchedRow) {
      requireVersion(current.version, version);
      if (
        file.status !== 'ready' ||
        current.superseded ||
        current.status !== 'review' ||
        current.documentId
      ) {
        throw new ConflictException('The match changed. Review this slip.');
      }
      const prepared =
        current.invoiceFingerprint &&
        (await this.confirmationBatch({ confirmationBatchId: file.batchId }));
      const evidence = prepared
        ? current.evidence
        : await this.currentRowMatch(current, file);
      if (
        matchOutcome(evidence) !== 'automatic' ||
        evidence?.invoiceId !== invoiceId
      )
        throw new ConflictException('The match changed. Review this slip.');
    }
    const buffer = await this.native.extract(
      await this.read(file.key),
      file.mime,
      current.pages,
    );
    if (buffer.length > MAX_SCAN_BYTES)
      throw new BadRequestException(
        'Derived slip exceeds the 25 MiB attachment limit.',
      );
    let newKey: string;
    try {
      return await this.db().transaction(async (trx) => {
        const lockedFile = await this.file(file.id, trx, true);
        const slip = await this.slip(id, trx, true);
        requireVersion(slip.version, version);
        await this.access(true, !!slip.documentId);
        if (slip.superseded)
          throw new ConflictException(
            'Page groups changed. Refresh before confirming.',
          );
        const candidateRow = await this.invoices()
          .query(trx)
          .findById(invoiceId)
          .forUpdate();
        if (!candidateRow)
          throw new NotFoundException('Invoice no longer exists.');
        const invoice = await this.loadInvoice(invoiceId, trx);
        if (!invoice?.eligible)
          throw new ConflictException(
            'Choose a saved, finalized invoice. Draft invoices cannot receive packing slips.',
          );
        const preparedMatch =
          fromMatchedRow &&
          slip.invoiceFingerprint &&
          (await this.confirmationBatch(
            { confirmationBatchId: file.batchId },
            trx,
          ));
        const fingerprint = preparedMatch
          ? slip.invoiceFingerprint
          : expectedFingerprint;
        if (
          (!fromMatchedRow || preparedMatch) &&
          fingerprint !== invoiceFingerprint(invoice)
        )
          throw new ConflictException(
            'Invoice details changed. Review this slip before confirming.',
          );
        const evidence = preparedMatch
          ? slip.evidence
          : fromMatchedRow
            ? await this.currentRowMatch(slip, lockedFile, trx)
            : matchSlip(
                (lockedFile.pageData as ScanPage[]).filter((p) =>
                  slip.pages.includes(p.page),
                ),
                [invoice],
                await this.correctionContext(trx),
              );
        if (
          fromMatchedRow &&
          (matchOutcome(evidence) !== 'automatic' ||
            evidence?.invoiceId !== invoiceId)
        )
          throw new ConflictException(
            'Invoice verification changed. Review this slip.',
          );
        if (fromMatchedRow && (await this.batch(file.batchId, trx)).cancelled)
          throw new ConflictException('Batch cancelled.');
        const duplicate = await trx(SLIP)
          .where({ activeKey: slip.identityHash })
          .whereNot({ id })
          .first();
        if (duplicate) {
          await trx(SLIP)
            .where({ id })
            .update({
              status: 'duplicate',
              version: slip.version + 1,
              error: `These pages are already attached as packing slip ${duplicate.id}.`,
              evidence: JSON.stringify(evidence),
            });
          return { status: 'duplicate' };
        }
        if (!fromMatchedRow) {
          await this.corrections.revokeSources([id], trx);
          await this.corrections.remember(
            (lockedFile.pageData || []).filter((page) =>
              slip.pages.includes(page.page),
            ),
            invoice,
            rememberCorrections,
            id,
            this.cls.get('userId'),
            trx,
          );
        }
        newKey = await this.put(buffer, 'application/pdf');
        if (slip.documentId)
          await trx('document_links')
            .where({
              documentId: slip.documentId,
              modelRef: 'SaleInvoice',
              modelId: slip.invoiceId,
            })
            .delete();
        const [documentId] = await trx('documents').insert({
          key: newKey,
          originName: this.filename(invoice, slip),
          mimeType: 'application/pdf',
          size: buffer.length,
          createdAt: trx.fn.now(),
        });
        await trx('document_links').insert({
          documentId,
          modelRef: 'SaleInvoice',
          modelId: invoiceId,
          createdAt: trx.fn.now(),
        });
        await trx(SLIP)
          .where({ id })
          .update({
            status: 'attached',
            invoiceId,
            documentId,
            invoiceFingerprint: invoiceFingerprint(invoice),
            activeKey: slip.identityHash,
            version: slip.version + 1,
            evidence: JSON.stringify({
              ...evidence,
              manualConfirmation: true,
            }),
            confirmedBy: 'manual',
            userId: this.cls.get('userId'),
            error: null,
          });
        return { status: 'attached', id, version: slip.version + 1 };
      });
    } catch (error) {
      if (newKey) await this.removeObject(newKey).catch(() => undefined);
      throw error;
    }
  }
  async detach(id: number, version: number, ignore = false) {
    await this.access(true, true);
    const current = await this.slip(id);
    await this.db().transaction(async (trx) => {
      const file = await this.file(current.fileId, trx, true);
      await this.requireEditableBatch(file.batchId, trx);
      const slip = await this.slip(id, trx, true);
      requireVersion(slip.version, version);
      if (slip.superseded)
        throw new ConflictException('Page groups changed. Refresh first.');
      if (slip.documentId)
        await trx('document_links')
          .where({
            documentId: slip.documentId,
            modelRef: 'SaleInvoice',
            modelId: slip.invoiceId,
          })
          .delete();
      await this.corrections.revokeSources([id], trx);
      await trx(SLIP)
        .where({ id })
        .update({
          status: ignore ? 'ignored' : 'review',
          version: slip.version + 1,
          activeKey: null,
          invoiceId: null,
          documentId: null,
          invoiceFingerprint: null,
          error: null,
        });
    });
    return { status: ignore ? 'ignored' : 'review' };
  }
  async regroup(fileId: number, groups: unknown, versions: unknown) {
    await this.access(true, true);
    const expected = validateSelections(versions, 200);
    await this.db().transaction(async (trx) => {
      const file = await this.file(fileId, trx, true);
      await this.requireEditableBatch(file.batchId, trx);
      if (!['ready', 'cancelled'].includes(file.status) || !file.pageData)
        throw new ConflictException(
          'Wait for scan processing to finish before regrouping.',
        );
      const partition = validateGroups(groups, file.pageCount);
      const slips = await trx(SLIP)
        .where({ fileId, superseded: false })
        .forUpdate();
      if (
        expected.length !== slips.length ||
        slips.some(
          (s) => expected.find((e) => e.id === s.id)?.version !== s.version,
        )
      )
        throw new ConflictException(
          'Page groups changed. Refresh before regrouping.',
        );
      await this.corrections.revokeSources(
        slips.map((slip) => slip.id),
        trx,
      );
      for (const slip of slips) {
        if (slip.documentId)
          await trx('document_links')
            .where({
              documentId: slip.documentId,
              modelRef: 'SaleInvoice',
              modelId: slip.invoiceId,
            })
            .delete();
        await trx(SLIP)
          .where({ id: slip.id })
          .update({
            superseded: true,
            status: 'ignored',
            version: slip.version + 1,
            activeKey: null,
            invoiceId: null,
            documentId: null,
          });
      }
      const invoices = (await this.loadInvoices(trx)) || [];
      const corrections = await this.correctionContext(trx);
      for (const pages of partition) {
        const evidence = matchSlip(
          file.pageData.filter((p) => pages.includes(p.page)),
          invoices,
          corrections,
        );
        await trx(SLIP).insert({
          batchId: file.batchId,
          fileId,
          pages: JSON.stringify(pages),
          evidence: JSON.stringify(evidence),
          identityHash: hash(`${file.contentHash}:${pages.join(',')}`),
          version: 2,
          confirmedBy: 'regrouped',
          status: 'review',
        });
      }
    });
    return { status: 'review' };
  }
  async preview(fileId: number, page: number) {
    await this.access();
    const file = await this.file(fileId);
    if (!Number.isSafeInteger(page) || page < 1 || page > file.pageCount)
      throw new BadRequestException('Source page not found.');
    return this.native.preview(await this.read(file.key), file.mime, page);
  }
  async pdf(id: number, version?: number) {
    await this.access();
    const slip = await this.slip(id);
    if (version !== undefined) requireVersion(slip.version, version);
    if (slip.superseded)
      throw new ConflictException('Page groups changed. Refresh the preview.');
    if (slip.status === 'attached') {
      const invoice = await this.loadInvoice(slip.invoiceId);
      if (!(await this.isCurrent(slip, invoice)))
        throw new ConflictException(
          'Invoice or attachment changed. Review before downloading.',
        );
      const doc = await this.db()('documents')
        .where({ id: slip.documentId })
        .first();
      return this.read(doc.key);
    }
    const file = await this.file(slip.fileId);
    return this.native.extract(
      await this.read(file.key),
      file.mime,
      slip.pages,
    );
  }
  async listInvoice(invoiceId: number) {
    await this.access();
    const rows = await this.db()(SLIP)
      .where({ invoiceId, status: 'attached', superseded: false })
      .orderBy('id');
    const invoice = await this.loadInvoice(invoiceId);
    if (!invoice) throw new NotFoundException('Invoice not found.');
    if (!rows.length) return [];
    const auto = rows.some((s) => s.confirmedBy === 'automatic')
      ? await this.loadInvoices()
      : undefined;
    return Promise.all(
      rows.map(async (raw) => {
        const slip = unpack(raw),
          valid = await this.isCurrent(slip, invoice, undefined, auto);
        return {
          id: slip.id,
          batchId: slip.batchId,
          version: slip.version,
          name: this.filename(invoice, slip),
          pages: slip.pages,
          status: valid ? 'attached' : 'stale',
          evidence: slip.evidence,
          error: valid
            ? null
            : 'Invoice, matching evidence or attachment changed. Review and confirm again.',
        };
      }),
    );
  }
  private async accessMail(hasSlips: boolean) {
    const ability = await this.authorization.getAbilityForUser();
    if (
      !ability.can('Edit', 'SaleInvoice') ||
      !ability.can('View', 'SaleInvoice')
    )
      throw new ForbiddenException(
        'Invoice email requires current invoice edit permission.',
      );
    if (hasSlips) requirePackingAccess(ability);
  }
  async withMailLock<T>(
    invoiceId: number,
    value: unknown,
    send: () => Promise<T>,
  ): Promise<T> {
    const selections = validateSelections(value);
    await this.accessMail(selections.length > 0);
    if (!selections.length) return send();
    const rows = await this.db()(SLIP).whereIn(
      'id',
      selections.map((s) => s.id),
    );
    if (rows.length !== selections.length)
      throw new ConflictException('A selected packing slip no longer exists.');
    return this.db().transaction(async (trx) => {
      // Match the file/slip/invoice lock order used by corrections; keep it until send finishes.
      await trx(FILE)
        .whereIn('id', [...new Set(rows.map((s) => s.fileId))])
        .orderBy('id')
        .forUpdate();
      const locked = await trx(SLIP)
        .whereIn(
          'id',
          selections.map((s) => s.id),
        )
        .orderBy('id')
        .forUpdate();
      await this.invoices().query(trx).findById(invoiceId).forUpdate();
      for (const slip of locked) {
        requireVersion(
          slip.version,
          selections.find((s) => s.id === slip.id).version,
        );
        if (
          slip.invoiceId !== invoiceId ||
          slip.status !== 'attached' ||
          slip.superseded
        )
          throw new ConflictException(
            'A selected packing slip changed. Review before sending.',
          );
        await trx('documents').where({ id: slip.documentId }).forUpdate();
        await trx('document_links')
          .where({
            documentId: slip.documentId,
            modelRef: 'SaleInvoice',
            modelId: invoiceId,
          })
          .forUpdate();
      }
      const invoice = await this.loadInvoice(invoiceId, trx);
      const auto = locked.some((s) => s.confirmedBy === 'automatic')
        ? await this.loadInvoices(trx, true)
        : undefined;
      for (const slip of locked) {
        if (!(await this.isCurrent(slip, invoice, trx, auto)))
          throw new ConflictException(
            'A selected packing slip changed. Review before sending.',
          );
      }
      return send();
    });
  }
  async snapshotForMail(
    invoiceId: number,
    value?: unknown,
  ): Promise<PackingSlipSelection[]> {
    const selections =
      value === undefined
        ? (
            await this.db()(SLIP).where({
              invoiceId,
              status: 'attached',
              superseded: false,
            })
          ).map((s) => ({ id: s.id, version: s.version }))
        : validateSelections(value);
    validateSelections(selections);
    if (!selections.length) return [];
    await this.mailAttachments(invoiceId, selections);
    return selections;
  }
  async mailAttachments(
    invoiceId: number,
    value: unknown,
  ): Promise<{ filename: string; content: Buffer }[]> {
    const selections = validateSelections(value);
    if (!selections.length) return [];
    await this.accessMail(true);
    const invoice = await this.loadInvoice(invoiceId);
    let auto: InvoiceCandidate[] | null | undefined;
    const attachments = [];
    for (const selection of selections) {
      const slip = await this.slip(selection.id);
      requireVersion(slip.version, selection.version);
      if (slip.confirmedBy === 'automatic' && auto === undefined)
        auto = await this.loadInvoices();
      if (
        slip.invoiceId !== invoiceId ||
        slip.superseded ||
        !(await this.isCurrent(slip, invoice, undefined, auto))
      )
        throw new ConflictException(
          'A selected packing slip changed or is no longer attached to this invoice. Review before sending.',
        );
      const doc = await this.db()('documents')
        .where({ id: slip.documentId })
        .first();
      attachments.push({
        filename: this.filename(invoice, slip),
        content: await this.read(doc.key),
      });
      assertMailSize(attachments.map((a) => a.content));
    }
    return attachments;
  }
}
