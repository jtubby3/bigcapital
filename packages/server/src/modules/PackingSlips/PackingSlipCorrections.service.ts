import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Knex } from 'knex';
import { createHash } from 'node:crypto';
import { TENANCY_DB_CONNECTION } from '../Tenancy/TenancyDB/TenancyDB.constants';
import { InvoiceCandidate, ScanPage } from './packingSlip.types';
import {
  CorrectionContext,
  PackingSlipCorrection,
  correctionOptionKey,
} from './packingSlipCorrections';
import { readPackingCorrectionOptions } from './packingSlipMatching';

const TABLE = 'packing_slip_corrections';
@Injectable()
export class PackingSlipCorrectionsService {
  constructor(@Inject(TENANCY_DB_CONNECTION) private readonly db: () => Knex) {}
  async knownCustomerNames(trx?: Knex.Transaction): Promise<string[]> {
    const rows = await (trx || this.db())('contacts')
      .where({ contactService: 'Customer' })
      .select('displayName');
    return rows.map((row) => row.displayName).filter(Boolean);
  }
  async context(
    trx?: Knex.Transaction,
    lock = false,
  ): Promise<CorrectionContext> {
    const query = (trx || this.db())(TABLE)
      .select(`${TABLE}.*`)
      .join(
        'packing_scan_slips as source',
        'source.id',
        `${TABLE}.sourceSlipId`,
      )
      .join(
        'documents as source_document',
        'source_document.id',
        'source.documentId',
      )
      .join(
        'document_links as source_link',
        'source_link.documentId',
        'source.documentId',
      )
      .where('source_link.modelRef', 'SaleInvoice')
      .whereRaw('?? = ??', ['source_link.modelId', 'source.invoiceId'])
      .whereNull(`${TABLE}.revokedAt`)
      .where({
        'source.status': 'attached',
        'source.superseded': false,
        'source.confirmedBy': 'manual',
      })
      .orderBy(`${TABLE}.id`);
    if (lock) query.forShare();
    const rows: PackingSlipCorrection[] = await query;
    const memories = [...new Map(rows.map((row) => [row.id, row])).values()];
    return {
      memories,
      knownCustomerNames: memories.length
        ? await this.knownCustomerNames(trx)
        : [],
    };
  }
  async list() {
    return this.db()(TABLE)
      .select(
        'id',
        'kind',
        'observed',
        'corrected',
        'customerName',
        'createdAt',
        'sourceSlipId',
      )
      .whereNull('revokedAt')
      .orderBy('id', 'desc');
  }
  async remember(
    pages: ScanPage[],
    invoice: InvoiceCandidate,
    keys: string[],
    sourceSlipId: number,
    userId: number,
    trx: Knex.Transaction,
  ) {
    if (!keys.length) return;
    if (keys.length > 4 || new Set(keys).size !== keys.length)
      throw new BadRequestException(
        'Choose at most four distinct printed corrections.',
      );
    const options = readPackingCorrectionOptions(
      pages,
      invoice,
      await this.knownCustomerNames(trx),
    );
    const selected = keys.map((key) =>
      options.find((option) => option.key === key),
    );
    if (selected.some((option) => !option))
      throw new BadRequestException(
        'Correction choices changed or are not supported by the scanned page. Reopen review.',
      );
    for (const option of selected) {
      const activeKey = createHash('sha256')
        .update(
          JSON.stringify([
            correctionOptionKey(option.kind, option.observed),
            invoice.customerId,
            invoice.customerName,
            invoice.shippingAddress,
          ]),
        )
        .digest('hex');
      const existing = await trx(TABLE).where({ activeKey }).forShare().first();
      if (
        existing &&
        !(await this.context(trx, true)).memories.some(
          (memory) => memory.id === existing.id,
        )
      ) {
        // A generic attachment removal can leave an audited but unusable rule.
        await trx(TABLE)
          .where({ id: existing.id, activeKey })
          .update({ revokedAt: trx.fn.now(), activeKey: null });
      }
      await trx(TABLE)
        .insert({
          kind: option.kind,
          observed: option.observed,
          corrected: option.corrected,
          customerId: invoice.customerId,
          customerName: invoice.customerName,
          shippingAddress: invoice.shippingAddress,
          sourceSlipId,
          userId,
          activeKey,
        })
        .onConflict('activeKey')
        .ignore();
    }
  }
  async revokeSources(ids: number[], trx: Knex.Transaction) {
    if (ids.length)
      await trx(TABLE)
        .whereIn('sourceSlipId', ids)
        .whereNull('revokedAt')
        .update({ revokedAt: trx.fn.now(), activeKey: null });
  }
  async forget(id: number) {
    await this.db().transaction(async (trx) => {
      const row = await trx(TABLE).where({ id }).forUpdate().first();
      if (!row) throw new NotFoundException('Remembered correction not found.');
      if (!row.revokedAt)
        await trx(TABLE)
          .where({ id })
          .update({ revokedAt: trx.fn.now(), activeKey: null });
    });
    return { forgotten: true };
  }
}
