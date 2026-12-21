import { PackingSlipsService } from './PackingSlips.service';
import * as packingSlipMatching from './packingSlipMatching';
import { invoiceFingerprint } from './packingSlipValidation';
beforeEach(() =>
  jest
    .spyOn(PackingSlipsService.prototype as any, 'correctionContext')
    .mockResolvedValue({ memories: [], knownCustomerNames: [] }),
);
afterEach(() => jest.restoreAllMocks());
import { requirePackingAccess } from './PackingSlips.guard';
const invoice = {
  id: 1,
  invoiceNo: '0001',
  customerId: 2,
  customerName: 'Orchard Cafe',
  shippingAddress: '12 Main Street',
  referenceNo: 'PO-55',
  trackingNo: '',
  shippingDate: '2026-11-16',
  invoiceDate: '2026-11-15',
  eligible: true,
  entries: [],
};
function fixture() {
  const slip = {
    id: 7,
    invoiceId: 1,
    status: 'attached',
    version: 2,
    superseded: false,
    documentId: 9,
    invoiceFingerprint: invoiceFingerprint(invoice),
  };
  let hasLink = true;
  const service = Object.assign(Object.create(PackingSlipsService.prototype), {
    corrections: { revokeSources: async () => {}, remember: async () => {} },
    access: jest.fn().mockResolvedValue(undefined),
    loadInvoices: async () => [invoice],
    loadInvoice: async () => invoice,
    confirmationBatch: async () => undefined,
    authorization: { getAbilityForUser: async () => ({ can: () => true }) },
    slip: async () => slip,
    read: jest
      .fn()
      .mockResolvedValue(Buffer.from('only the correct scanned pages')),
    db: () => (table: string) => ({
      where: () => ({
        first: async () =>
          table === 'documents'
            ? { id: 9, key: 'tenant/packing-slips/key' }
            : hasLink
              ? { id: 1 }
              : undefined,
      }),
    }),
  }) as PackingSlipsService;
  return {
    service,
    slip,
    noLink: () => {
      hasLink = false;
    },
  };
}
describe('packing slip email authority', () => {
  it('reads only a current selected invoice association', async () => {
    const s = fixture();
    const result = await s.service.mailAttachments(1, [{ id: 7, version: 2 }]);
    expect(result[0].content.toString()).toBe('only the correct scanned pages');
    expect(result[0].filename).toContain('0001');
  });
  it.each(['version', 'invoice', 'superseded', 'identity', 'link'])(
    'rejects changed %s before retrieving content',
    async (change) => {
      const s = fixture();
      if (change === 'version') s.slip.version = 3;
      if (change === 'invoice') s.slip.invoiceId = 8;
      if (change === 'superseded') s.slip.superseded = true;
      if (change === 'identity') s.slip.invoiceFingerprint = 'old';
      if (change === 'link') s.noLink();
      await expect(
        s.service.mailAttachments(1, [{ id: 7, version: 2 }]),
      ).rejects.toThrow();
      expect(s.service['read']).not.toHaveBeenCalled();
    },
  );
  it('rechecks current permissions in the worker before reading files', async () => {
    const s = fixture();
    s.service['authorization'].getAbilityForUser = async () => {
      throw new Error('permission revoked');
    };
    await expect(
      s.service.mailAttachments(1, [{ id: 7, version: 2 }]),
    ).rejects.toThrow('permission revoked');
    expect(s.service['read']).not.toHaveBeenCalled();
  });
  it('allows explicitly excluding all slips without reading any scan', async () => {
    const s = fixture();
    expect(await s.service.snapshotForMail(1, [])).toEqual([]);
    expect(s.service['read']).not.toHaveBeenCalled();
  });
  it('requires invoice and attachment permission at each write and removal boundary', () => {
    const ability = { can: jest.fn().mockReturnValue(true) };
    expect(() => requirePackingAccess(ability, true, true)).not.toThrow();
    expect(ability.can).toHaveBeenCalledWith('Delete', 'Attachment');
    expect(() => requirePackingAccess({ can: () => false })).toThrow();
  });
});

describe('queued invoice mail status', () => {
  function statusFixture() {
    const s = fixture().service;
    Object.assign(s, {
      authorization: { getAbilityForUser: async () => ({ can: () => true }) },
      cls: { get: (key: string) => (key === 'organizationId' ? 'tenant' : 3) },
      mailQueue: {
        getJob: async () => ({
          data: { organizationId: 'tenant', userId: 3 },
          getState: async () => 'failed',
        }),
      },
    });
    return s;
  }
  it('reports a send failure without exposing transport details', async () => {
    expect(await statusFixture().mailJobStatus('123')).toEqual({
      state: 'failed',
      error: expect.stringContaining('failed'),
    });
  });
  it('does not expose another tenant or user job', async () => {
    const s = statusFixture();
    s['mailQueue'].getJob = async () =>
      ({ data: { organizationId: 'other', userId: 3 } }) as never;
    await expect(s.mailJobStatus('123')).rejects.toThrow('not found');
  });
  it('requires current invoice edit permission to inspect a queued send', async () => {
    const s = statusFixture();
    s['authorization'].getAbilityForUser = async () =>
      ({ can: () => false }) as never;
    await expect(s.mailJobStatus('123')).rejects.toThrow('permission');
  });
});

describe('final review regressions', () => {
  it('keeps tenant-local file numbers distinct on the shared Redis queue', async () => {
    const service = fixture().service;
    let organizationId = 'tenant-a';
    const jobs = new Map();
    Object.assign(service, {
      file: async () => ({ id: 1, attempt: 0, userId: 3, status: 'queued' }),
      batch: async () => ({ cancelled: false, userId: 3 }),
      cls: { get: () => organizationId },
      tenancy: {
        getTenantJobPayload: async () => ({ organizationId, userId: 3 }),
      },
      queue: {
        add: async (_name, data, options) => {
          if (!jobs.has(options.jobId)) jobs.set(options.jobId, data);
          return { id: options.jobId };
        },
      },
    });
    await service['enqueue'](1);
    organizationId = 'tenant-b';
    await service['enqueue'](1);
    expect(jobs.size).toBe(2);
  });
  it('rejects an automatic match that is no longer unique at mail preflight', async () => {
    const s = fixture();
    Object.assign(s.slip, { confirmedBy: 'automatic', pages: [1], fileId: 1 });
    s.service['file'] = async () =>
      ({
        pageData: [
          {
            page: 1,
            lines: [
              'PACKING SLIP',
              'Invoice No: 0001',
              'Customer: Orchard Cafe',
            ].map((text, i) => ({
              text,
              confidence: 1,
              x: 0.05,
              y: 0.05 + i * 0.05,
              width: 0.8,
              height: 0.025,
            })),
          },
        ],
      }) as never;
    s.service['loadInvoices'] = async () => [invoice, { ...invoice, id: 2 }];
    await expect(
      s.service.mailAttachments(1, [{ id: 7, version: 2 }]),
    ).rejects.toThrow();
    expect(s.service['read']).not.toHaveBeenCalled();
  });
  it('preserves ordinary invoice-only callers when no scan exists and attachment access is denied', async () => {
    const s = fixture().service;
    s['access'] = jest
      .fn()
      .mockRejectedValue(new Error('no attachment permission'));
    (s as any).db = (() => () => ({
      where: () => ({ then: (resolve) => Promise.resolve([]).then(resolve) }),
    })) as never;
    expect(await s.snapshotForMail(1)).toEqual([]);
  });
  it('does not invoke the bulk matcher for a slip-free invoice', async () => {
    const s = fixture().service;
    s['loadInvoices'] = jest.fn().mockRejectedValue(new Error('5001 invoices'));
    (s as any).db = (() => () => ({
      where: () => ({ orderBy: async () => [] }),
    })) as never;
    expect(await s.listInvoice(1)).toEqual([]);
    expect(s['loadInvoices']).not.toHaveBeenCalled();
  });
  it('rejects send after invoice edit permission is revoked', async () => {
    const s = fixture();
    s.service['authorization'].getAbilityForUser = async () =>
      ({ can: (action: string) => action !== 'Edit' }) as never;
    await expect(
      s.service.mailAttachments(1, [{ id: 7, version: 2 }]),
    ).rejects.toThrow('permission');
    expect(s.service['read']).not.toHaveBeenCalled();
  });
  it('downloads a confirmed immutable PDF without rereading its source or invoking OCR', async () => {
    const s = fixture();
    (s.service as any).native = {
      extract: jest.fn().mockRejectedValue(new Error('compiler removed')),
    } as never;
    s.service['file'] = jest
      .fn()
      .mockRejectedValue(new Error('source removed'));
    expect((await s.service.pdf(7, 2)).toString()).toBe(
      'only the correct scanned pages',
    );
    expect(s.service['native'].extract).not.toHaveBeenCalled();
  });
});

describe('saved scan recovery', () => {
  function recover(state?: string) {
    const service = fixture().service;
    const row = { id: 4, batchId: 2, userId: 9, attempt: 0, status: 'queued' };
    const sql: any = () => ({
      where: () => ({
        update: async (value) => {
          Object.assign(row, value);
        },
      }),
    });
    sql.transaction = async (fn) => fn(sql);
    Object.assign(service, {
      file: async () => ({ ...row }),
      batch: async () => ({ cancelled: false, userId: 1 }),
      cls: { get: () => 'tenant' },
      db: () => sql,
      queue: {
        getJob: async () =>
          state ? { getState: async () => state } : undefined,
      },
      enqueue: jest.fn(),
    });
    return { service, row };
  }
  it('recovers a committed queued file whose Redis job was never created', async () => {
    const s = recover();
    await s.service.retry(4);
    expect(s.row.status).toBe('queued');
    expect(s.row.userId).toBe(9);
    expect(s.service['enqueue']).toHaveBeenCalledWith(4);
  });
  it('does not duplicate an active or waiting worker when resuming a batch', async () => {
    for (const state of ['active', 'waiting', 'delayed']) {
      const s = recover(state);
      await s.service.retry(4);
      expect(s.service['enqueue']).not.toHaveBeenCalled();
    }
  });
  it('rejects work from an outdated saved attempt before invoking recognition', async () => {
    const s = recover();
    s.row.attempt = 2;
    (s.service as any).native = { scan: jest.fn() } as never;
    await s.service.processFile(4, 1);
    expect(s.service['native'].scan).not.toHaveBeenCalled();
  });
});

describe('attaching a verified match from its row', () => {
  it.each([
    'ordinary',
    'old saved review',
    'incomplete group',
    'changed group',
    'prepared',
    'prepared suggestion',
    'changed invoice',
    'already attached',
  ])(
    'confirms a %s match only when it can safely create the link',
    async (scenario) => {
      const prepared = ![
        'ordinary',
        'old saved review',
        'incomplete group',
        'changed group',
      ].includes(scenario);
      const current =
        scenario === 'changed invoice'
          ? { ...invoice, referenceNo: 'updated' }
          : invoice;
      const { service, slip } = fixture();
      Object.assign(slip, {
        status: 'review',
        documentId: null,
        pages: [1],
        identityHash: 'page-one',
        invoiceFingerprint: prepared ? invoiceFingerprint(invoice) : undefined,
        evidence: {
          verified: scenario !== 'old saved review',
          invoiceId: invoice.id,
          ...(scenario === 'prepared suggestion'
            ? { paddleSuggestion: true }
            : {}),
        },
      });
      const pageData = [
        {
          page: 1,
          lines: prepared
            ? []
            : ['Packing Slip', 'Invoice # 0001', 'Customer: Orchard Cafe'].map(
                (text, index) => ({
                  text,
                  x: 0.1,
                  y: 0.1 + index * 0.06,
                  width: 0.3,
                  height: 0.02,
                  confidence: 0.99,
                }),
              ),
        },
      ];
      if (scenario === 'incomplete group') {
        pageData.push({
          page: 2,
          lines: pageData[0].lines.map((line) => ({
            ...line,
            text:
              line.text === 'Packing Slip'
                ? 'Packing Slip Continued'
                : line.text,
          })),
        });
      }
      let fileReads = 0;
      const insertLink = jest.fn();
      const updateSlip = jest.fn();
      const put = jest.fn().mockResolvedValue('attachment-key');
      const trx = Object.assign(
        (table: string) => ({
          where: () => ({
            whereNot: () => ({
              first: async () =>
                scenario === 'already attached' ? { id: 4 } : undefined,
            }),
            update: updateSlip,
          }),
          insert:
            table === 'documents'
              ? jest.fn().mockResolvedValue([42])
              : insertLink,
        }),
        { fn: { now: () => 'now' } },
      );
      Object.assign(service, {
        file: async () => ({
          id: 4,
          batchId: 9,
          status: 'ready',
          key: 'source',
          pageData:
            scenario === 'changed group' && ++fileReads > 1
              ? [
                  ...pageData,
                  {
                    page: 2,
                    lines: pageData[0].lines.map((line) => ({
                      ...line,
                      text:
                        line.text === 'Packing Slip'
                          ? 'Packing Slip Continued'
                          : line.text,
                    })),
                  },
                ]
              : pageData,
        }),
        batch: async () => ({ id: 9, scanOnly: false, cancelled: false }),
        native: { extract: async () => Buffer.from('packing slip pages') },
        invoices: () => ({
          query: () => ({
            findById: () => ({ forUpdate: async () => invoice }),
          }),
        }),
        loadInvoice: async () => current,
        confirmationBatch: async () =>
          prepared ? { scanBatchId: 16 } : undefined,
        cls: { get: () => 3 },
        db: () => ({ transaction: async (run) => run(trx) }),
        put,
      });

      const confirmation = service.attachMatch(
        slip.id,
        invoice.id,
        slip.version,
      );
      if (
        [
          'changed invoice',
          'already attached',
          'incomplete group',
          'changed group',
          'prepared suggestion',
        ].includes(scenario)
      ) {
        if (scenario === 'changed invoice')
          await expect(confirmation).rejects.toThrow('Invoice details changed');
        else if (scenario === 'already attached')
          await expect(confirmation).resolves.toEqual({ status: 'duplicate' });
        else await expect(confirmation).rejects.toThrow(/review|verification/i);
        expect(put).not.toHaveBeenCalled();
        expect(insertLink).not.toHaveBeenCalled();
        return;
      }
      await expect(confirmation).resolves.toMatchObject({ status: 'attached' });
      expect(put).toHaveBeenCalledTimes(1);
      expect(insertLink).toHaveBeenCalledWith(
        expect.objectContaining({
          documentId: 42,
          modelRef: 'SaleInvoice',
          modelId: invoice.id,
        }),
      );
      expect(updateSlip).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'attached',
          confirmedBy: 'manual',
          userId: 3,
        }),
      );
    },
  );

  it.each(['attached', 'scan-only', 'different invoice', 'unverified'])(
    'does not read or attach pages for a %s row',
    async (reason) => {
      const { service, slip } = fixture();
      Object.assign(slip, {
        status: reason === 'attached' ? 'attached' : 'review',
        documentId: reason === 'attached' ? 9 : null,
        evidence: {
          verified: reason !== 'unverified',
          invoiceId: reason === 'different invoice' ? 2 : 1,
        },
      });
      Object.assign(service, {
        file: async () => ({ batchId: 9, key: 'source', status: 'ready' }),
        batch: async () => ({ id: 9, scanOnly: reason === 'scan-only' }),
      });
      await expect(async () => service.attachMatch(7, 1, 2)).rejects.toThrow(
        reason === 'scan-only' ? /scan-only batch/ : /review this slip/i,
      );
      expect(service['read']).not.toHaveBeenCalled();
    },
  );
});

describe('scan progress', () => {
  it('includes progress only for files currently processing', async () => {
    const { service } = fixture();
    const progress = { scannedPages: 2, totalPages: 5 };
    const getJob = jest.fn().mockResolvedValue({ progress });
    const files = [
      { id: 2, name: 'Active.pdf', status: 'processing', attempt: 3 },
      { id: 3, name: 'Failed.pdf', status: 'failed', attempt: 0 },
    ];
    Object.assign(service, {
      batch: async () => ({ id: 4, cancelled: false }),
      cls: { get: () => 'tenant' },
      queue: { getJob },
      db: () => (table: string) => ({
        where: () => ({
          orderBy: async () => (table === 'packing_scan_files' ? files : []),
        }),
      }),
    });

    const result = await service.getBatch(4);
    expect(result.files).toMatchObject([{ id: 2, progress }, { id: 3 }]);
    expect(result.files[1]).not.toHaveProperty('progress');
    expect(getJob).toHaveBeenCalledTimes(1);
    expect(getJob.mock.calls[0][0]).toMatch(/^packing-[a-f0-9]{64}-2-3$/);
  });
});

describe('rechecking a finished batch', () => {
  it('reassesses only pending matches without writing or detaching', async () => {
    const { service, slip } = fixture();
    const oldEvidence = {
      verified: false,
      route: 'review',
      reasons: ['Previous OCR result'],
      candidates: [],
    };
    const pending = {
      id: 8,
      fileId: 2,
      pages: [1],
      version: 1,
      status: 'review',
      evidence: oldEvidence,
    };
    const attached = {
      ...slip,
      fileId: 2,
      pages: [2],
      confirmedBy: 'manual',
      evidence: oldEvidence,
    };
    const pageData = [
      {
        page: 1,
        lines: [
          {
            text: 'PACKING SLIP',
            x: 0.1,
            y: 0.1,
            width: 0.3,
            height: 0.02,
            confidence: 0.99,
          },
          {
            text: 'Invoice # 0001',
            x: 0.1,
            y: 0.16,
            width: 0.3,
            height: 0.02,
            confidence: 0.99,
          },
          {
            text: 'Customer: Orchard Cafe',
            x: 0.1,
            y: 0.23,
            width: 0.3,
            height: 0.02,
            confidence: 0.99,
          },
        ],
      },
    ];
    Object.assign(service, {
      batch: async () => ({ id: 4, cancelled: false }),
      isCurrent: async () => true,
      db: () => (table: string) => ({
        where: () => ({
          orderBy: async () =>
            table === 'packing_scan_files'
              ? [
                  {
                    id: 2,
                    name: 'Original.pdf',
                    status: 'ready',
                    pageData: JSON.stringify(pageData),
                  },
                ]
              : [pending, attached],
        }),
      }),
    });
    const paddle = jest.fn(async (...args: any[]) => args[3]);
    Object.assign(service, { paddleReview: paddle });
    const refreshed = await service.getBatch(4);
    expect(paddle).not.toHaveBeenCalled();
    expect(refreshed.slips[0]).toMatchObject({
      status: 'review',
      version: 1,
      evidence: { verified: true, invoiceId: 1 },
    });
    expect(refreshed.slips[1]).toMatchObject({
      status: 'attached',
      version: 2,
      evidence: oldEvidence,
    });
    pageData.push({
      page: 2,
      lines: [
        { ...pageData[0].lines[0], text: 'Packing Slip Continued' },
        pageData[0].lines[1],
      ],
    });
    const withContinuation = await service.getBatch(4, true);
    expect(withContinuation.slips[0]).toMatchObject({
      status: 'review',
      evidence: {
        verified: false,
        reasons: [expect.stringContaining('different page grouping')],
      },
    });
    expect(withContinuation.slips[1]).toMatchObject({
      status: 'attached',
      version: 2,
    });
    expect(pending.evidence).toBe(oldEvidence);
  });
});

it('rechecks a pending page with PaddleOCR without writing or revisiting a confirmed file', async () => {
  const { service, slip } = fixture();
  const line = (text: string, x: number, y: number, confidence = 0.99) => ({
    text,
    x,
    y,
    width: 0.14,
    height: 0.01,
    confidence,
  });
  const number = line('Invoice # 0001', 0.67, 0.21, 0.88);
  const ship = [
    line('Ship To', 0.33, 0.21),
    line('Orchard Cafe', 0.34, 0.23),
    line('12 Main Street', 0.34, 0.25),
  ];
  const lines = [
    line('Packing Slip', 0.06, 0.17),
    number,
    ...ship.slice(0, 2),
    { ...ship[2], text: '12 M<in Street', confidence: 0.04 },
  ];
  const pending = {
    id: 8,
    fileId: 2,
    pages: [1],
    status: 'review',
    version: 1,
  };
  const evidence = { verified: true, invoiceId: invoice.id };
  const attached = {
    ...slip,
    fileId: 3,
    pages: [1],
    confirmedBy: 'manual',
    evidence,
  };
  const files = [2, 3].map((id) => ({
    id,
    status: 'ready',
    key: `original-${id}`,
    mime: 'application/pdf',
    pageData: JSON.stringify([{ page: 1, lines }]),
  }));
  const scanPaddleHeader = jest.fn().mockResolvedValue({
    number: [{ ...number, confidence: 0.99 }],
    ship,
  });
  Object.assign(service, {
    batch: async () => ({ id: 4 }),
    isCurrent: async () => true,
    native: { paddleEnabled: true, scanPaddleHeader },
    db: () => (table: string) => ({
      where: () => ({
        orderBy: async () =>
          table === 'packing_scan_files' ? files : [pending, attached],
      }),
    }),
  });
  const result = await service.getBatch(4, true);
  expect(result.slips).toMatchObject([
    {
      status: 'review',
      version: 1,
      evidence: {
        verified: true,
        invoiceId: invoice.id,
        paddleSuggestion: true,
      },
    },
    { status: 'attached', version: 2, evidence },
  ]);
  expect(scanPaddleHeader).toHaveBeenCalledTimes(1);
  expect(service['read']).toHaveBeenCalledWith('original-2');
  expect(service['read']).toHaveBeenCalledTimes(1);
  expect(attached.evidence).toBe(evidence);
});

describe('fresh scan batches', () => {
  it('reports an existing attachment separately from its prepared match', async () => {
    const { service } = fixture();
    const existingAttachment = { invoiceId: 1, invoiceNo: '0001' };
    const pending = {
      id: 70,
      fileId: 21,
      status: 'review',
      version: 1,
      pages: '[1]',
      identityHash: 'same-pages',
    };
    Object.assign(service, {
      batch: async () => ({ id: 17, scanOnly: false }),
      confirmationBatch: async () => ({ scanBatchId: 16 }),
      linkedMatches: async () => new Map([['same-pages', existingAttachment]]),
      db: () => (table: string) => ({
        where: () => ({
          orderBy: async () =>
            table === 'packing_scan_files'
              ? [{ id: 21, status: 'ready' }]
              : [pending],
        }),
      }),
    });

    const result = await service.getBatch(17);
    expect(result.slips[0]).toMatchObject({
      status: 'review',
      existingAttachment,
    });
    expect(pending.status).toBe('review');
  });

  it('prepares a separate batch from saved matches and reuses it on retry', async () => {
    const { service } = fixture();
    const source = { id: 16, scanOnly: true, cancelled: false };
    const prepared = { id: 17, scanOnly: false, cancelled: false };
    const files = [
      {
        id: 20,
        status: 'ready',
        key: 'original',
        mime: 'application/pdf',
        name: 'Scan.pdf',
        contentHash: 'hash',
        pageCount: 1,
        pageData: JSON.stringify([{ page: 1, lines: [] }]),
      },
    ];
    const evidence = {
      verified: true,
      invoiceId: 1,
      candidates: [
        {
          invoiceId: 1,
          invoiceNo: invoice.invoiceNo,
          customerName: invoice.customerName,
        },
      ],
    };
    const slips = [
      {
        id: 22,
        fileId: 20,
        status: 'review',
        identityHash: 'same-pages',
        pages: '[1]',
        evidence: JSON.stringify(evidence),
      },
    ];
    const inserts = {
      packing_scan_batches: jest.fn().mockResolvedValue([17]),
      packing_scan_files: jest.fn().mockResolvedValue([21]),
      packing_scan_slips: jest.fn(),
      packing_scan_confirmation_batches: jest.fn(),
    };
    const put = jest.fn();
    const trx = (table: string) => ({
      where: () => ({
        orderBy: async () => (table === 'packing_scan_files' ? files : slips),
        first: async () =>
          inserts.packing_scan_confirmation_batches.mock.calls[0]?.[0],
      }),
      insert: inserts[table],
    });
    Object.assign(service, {
      batch: async (id: number) => (id === source.id ? source : prepared),
      cls: { get: () => 3 },
      db: () => ({ transaction: async (run) => run(trx) }),
      matchedInvoices: async () => [invoice],
      confirmationBatch: async () =>
        inserts.packing_scan_confirmation_batches.mock.calls[0]?.[0],
      put,
    });

    const result = await service.prepareConfirmationBatch(source.id);
    expect(result).toEqual(prepared);
    expect(inserts.packing_scan_files).toHaveBeenCalledWith(
      expect.objectContaining({
        batchId: 17,
        key: 'original',
        status: 'ready',
      }),
    );
    expect(inserts.packing_scan_slips).toHaveBeenCalledWith(
      expect.objectContaining({
        fileId: 21,
        batchId: 17,
        status: 'review',
        identityHash: 'same-pages',
        invoiceFingerprint: invoiceFingerprint(invoice),
      }),
    );
    expect(inserts.packing_scan_slips.mock.calls[0][0]).not.toHaveProperty(
      'documentId',
    );
    expect(await service.prepareConfirmationBatch(source.id)).toEqual(prepared);
    expect(inserts.packing_scan_batches).toHaveBeenCalledTimes(1);
    expect(put).not.toHaveBeenCalled();
    expect(service['read']).not.toHaveBeenCalled();
  });

  it('queues the existing original as a new scan, including from a duplicate upload', async () => {
    const { service } = fixture();
    const original = {
      id: 8,
      batchId: 7,
      key: 'tenant/packing-slips/original',
      name: 'Original.pdf',
      mime: 'application/pdf',
      contentHash: 'same-document',
      status: 'duplicate',
      pageData: 'previous OCR',
    };
    const addBatch = jest.fn().mockResolvedValue([9]);
    const addFile = jest.fn().mockResolvedValue([10]);
    const enqueue = jest.fn();
    const trx = (table: string) => ({
      insert: table === 'packing_scan_batches' ? addBatch : addFile,
    });
    Object.assign(service, {
      file: jest.fn().mockResolvedValue(original),
      batch: jest.fn().mockResolvedValue({ id: 9, scanOnly: true }),
      cls: { get: () => 4 },
      db: () => ({ transaction: async (run) => run(trx) }),
      enqueue,
    });
    const result = await service['rescan'](8);
    expect(result).toEqual({ id: 9, scanOnly: true });
    expect(addBatch).toHaveBeenCalledWith({ userId: 4, scanOnly: true });
    expect(addFile).toHaveBeenCalledWith({
      batchId: 9,
      userId: 4,
      key: original.key,
      name: original.name,
      mime: original.mime,
      contentHash: original.contentHash,
      status: 'queued',
    });
    expect(enqueue).toHaveBeenCalledWith(10);
    expect(original.pageData).toBe('previous OCR');
    expect(service['read']).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'leaves a verified match pending any attachment with scanOnly=%s',
    async (scanOnly) => {
      const { service } = fixture();
      const row = {
        id: 10,
        batchId: 9,
        key: 'original',
        mime: 'application/pdf',
        attempt: 0,
        status: 'queued',
        contentHash: 'same-document',
      };
      const scan = jest.fn().mockResolvedValue([
        {
          page: 1,
          lines: [
            'Packing Slip',
            'Invoice # 0001',
            'Customer: Orchard Cafe',
          ].map((text, index) => ({
            text,
            x: 0.1,
            y: 0.1 + index * 0.06,
            width: 0.3,
            height: 0.02,
            confidence: 0.99,
          })),
        },
      ]);
      const confirm = jest.fn();
      const slips = [];
      const sql = Object.assign(
        (table: string) => ({
          where: () => ({
            update: async (values) => Object.assign(row, values),
            whereNot: () => ({
              sum: () => ({ first: async () => ({ total: 0 }) }),
            }),
            first: async () => slips[0],
            orderBy: async () => slips,
          }),
          insert: async (values) => {
            expect(table).toBe('packing_scan_slips');
            slips.push({ ...values, id: 12, version: 1 });
          },
        }),
        { transaction: async (run) => run(sql) },
      );
      Object.assign(service, {
        file: async () => ({ ...row }),
        batch: async () => ({ id: 9, scanOnly, cancelled: false }),
        native: { scan },
        db: () => sql,
        confirm,
      });
      await service.processFile(10, 0);
      expect(scan).toHaveBeenCalledTimes(1);
      expect(row.status).toBe('ready');
      expect(slips).toHaveLength(1);
      expect(JSON.parse(slips[0].evidence)).toMatchObject({
        verified: true,
        invoiceId: 1,
      });
      expect(slips[0]).toMatchObject({ status: 'review' });
      expect(slips[0].documentId).toBeUndefined();
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it('blocks confirmation before reading the PDF or attempting invoice attachment', async () => {
    const { service } = fixture();
    Object.assign(service, {
      file: async () => ({ batchId: 9, key: 'original' }),
      batch: async () => ({ id: 9, scanOnly: true }),
    });
    await expect(service.confirm(7, 1, 2)).rejects.toThrow('scan-only batch');
    expect(service['read']).not.toHaveBeenCalled();
  });

  it('keeps stored automatic matches and PaddleOCR suggestions distinct after refresh', async () => {
    const { service } = fixture();
    const evidence = [
      { verified: true, invoiceId: 1 },
      { verified: true, invoiceId: 1, paddleSuggestion: true },
      { verified: false },
    ];
    const loadInvoices = jest.fn();
    Object.assign(service, {
      batch: async () => ({ id: 9, scanOnly: true }),
      loadInvoices,
      db: () => (table: string) => ({
        where: () => ({
          orderBy: async () =>
            table === 'packing_scan_files'
              ? [{ id: 10, status: 'ready', name: 'Original.pdf' }]
              : evidence.map((result, index) => ({
                  id: index + 1,
                  fileId: 10,
                  pages: [index + 1],
                  status: 'review',
                  evidence: result,
                })),
        }),
      }),
    });
    const result = await service.getBatch(9, true);
    expect(result.slips.map((slip) => slip.scanOutcome)).toEqual([
      'automatic',
      'paddle',
      'review',
    ]);
    expect(loadInvoices).not.toHaveBeenCalled();
  });
});

describe('exact suggested invoice lookup', () => {
  test('loads the exact ID and returns its current confirmation fingerprint', async () => {
    const service = fixture().service as any;
    service.loadInvoice = jest.fn().mockResolvedValue(invoice);
    expect(await service.candidate(1)).toEqual({
      ...invoice,
      fingerprint: invoiceFingerprint(invoice),
    });
    expect(service.access).toHaveBeenCalled();
    expect(service.loadInvoice).toHaveBeenCalledWith(1);
  });
  test('checks permission before loading an invoice', async () => {
    const service = fixture().service as any;
    service.access = jest
      .fn()
      .mockRejectedValue(new Error('permission revoked'));
    service.loadInvoice = jest.fn();
    await expect(service.candidate(1)).rejects.toThrow('permission revoked');
    expect(service.loadInvoice).not.toHaveBeenCalled();
  });
  test('rejects a deleted or inaccessible suggested invoice', async () => {
    const service = fixture().service as any;
    service.loadInvoice = jest.fn().mockResolvedValue(undefined);
    await expect(service.candidate(1)).rejects.toThrow(
      'Invoice no longer exists.',
    );
  });
  test('returns draft eligibility without allowing an attachment', async () => {
    const service = fixture().service as any;
    service.loadInvoice = jest
      .fn()
      .mockResolvedValue({ ...invoice, eligible: false });
    expect(await service.candidate(1)).toMatchObject({
      id: 1,
      eligible: false,
    });
  });
});

describe('confidence on saved packing-slip batches', () => {
  const oldEvidence = {
    verified: false,
    route: 'review',
    reasons: ['Saved result'],
    candidates: [],
  };
  const pageData = [
    {
      page: 1,
      lines: [
        {
          text: 'Invoice # 0001',
          x: 0.1,
          y: 0.1,
          width: 0.3,
          height: 0.02,
          confidence: 0.934,
        },
      ],
    },
  ];
  function savedBatch(
    scanOnly = false,
    evidence: any = oldEvidence,
    preparation: any = undefined,
  ) {
    const { service } = fixture();
    const saved = {
      id: 8,
      fileId: 2,
      pages: [1],
      version: 1,
      status: 'review',
      evidence,
    };
    const file = {
      id: 2,
      name: 'Saved.pdf',
      status: 'ready',
      pageData: JSON.stringify(pageData),
    };
    Object.assign(service, {
      batch: async () => ({ id: 18, cancelled: false, scanOnly }),
      confirmationBatch: async () => preparation,
      linkedMatches: async () => new Map(),
      isCurrent: async () => true,
      loadInvoices: jest.fn(),
      db: () => (table) => ({
        where: () => ({
          orderBy: async () =>
            table === 'packing_scan_files' ? [file] : [saved],
        }),
      }),
    });
    return { service, saved, file };
  }
  test.each([false, true])(
    'shows old-batch OCR confidence without rechecking (scanOnly=%s)',
    async (scanOnly) => {
      const { service, saved } = savedBatch(scanOnly);
      const batch = await service.getBatch(18);
      expect(batch.slips[0]).toMatchObject({
        version: 1,
        status: 'review',
        evidence: { verified: false, invoiceNumberConfidence: 0.934 },
      });
      expect(saved.evidence).toEqual(oldEvidence);
      if (scanOnly) expect(service['loadInvoices']).not.toHaveBeenCalled();
      else expect(service['loadInvoices']).toHaveBeenCalled();
    },
  );
  test('shows confidence on saved confirmation snapshots without rematching', async () => {
    const { service } = savedBatch(false, oldEvidence, {
      scanBatchId: 18,
      confirmationBatchId: 19,
    });
    expect(
      (await service.getBatch(19)).slips[0].evidence.invoiceNumberConfidence,
    ).toBe(0.934);
    expect(service['loadInvoices']).not.toHaveBeenCalled();
  });
  test('shows confidence for attached old slips without changing the association', async () => {
    const { service, saved } = savedBatch();
    Object.assign(saved, {
      status: 'attached',
      invoiceId: 1,
      confirmedBy: 'manual',
    });
    expect((await service.getBatch(18)).slips[0]).toMatchObject({
      status: 'attached',
      invoiceId: 1,
      version: 1,
      evidence: { invoiceNumberConfidence: 0.934 },
    });
    expect(saved.evidence).toEqual(oldEvidence);
  });
  test('preserves an existing Paddle reread confidence', async () => {
    const { service } = savedBatch(false, {
      ...oldEvidence,
      invoiceNumberConfidence: 0.997,
    });
    expect(
      (await service.getBatch(18)).slips[0].evidence.invoiceNumberConfidence,
    ).toBe(0.997);
  });
  test('does not invent a percentage if saved number evidence is unavailable', async () => {
    const { service, file } = savedBatch();
    file.pageData = '[]';
    expect(
      (await service.getBatch(18)).slips[0].evidence.invoiceNumberConfidence,
    ).toBeUndefined();
  });
});

test('does not advertise a saved verified match when current verification is unavailable', async () => {
  const { service } = fixture();
  const saved = {
    id: 8,
    fileId: 2,
    pages: [1],
    version: 1,
    status: 'review',
    evidence: { verified: true, invoiceId: 1, reasons: [], candidates: [] },
  };
  Object.assign(service, {
    batch: async () => ({ id: 18, cancelled: false }),
    loadInvoices: async () => null,
    db: () => (table) => ({
      where: () => ({
        orderBy: async () =>
          table === 'packing_scan_files'
            ? [{ id: 2, status: 'ready', pageData: '[]' }]
            : [saved],
      }),
    }),
  });
  expect((await service.getBatch(18)).slips[0].evidence).toMatchObject({
    verified: false,
    route: 'review',
  });
  expect(saved.evidence.verified).toBe(true);
});

test('reuses full-file verification only while all matching inputs remain unchanged', async () => {
  const service = fixture().service as any;
  let candidates = [invoice],
    organization = 'tenant-one';
  Object.assign(service, {
    loadInvoices: async () => candidates,
    cls: { get: () => organization },
  });
  const page = {
    page: 1,
    lines: ['Packing Slip', 'Invoice # 0001'].map((text, index) => ({
      text,
      x: 0.1,
      y: 0.1 + index * 0.06,
      width: 0.3,
      height: 0.02,
      confidence: 0.99,
    })),
  };
  const file = { id: 1, key: 'source-one', pageData: [page] };
  const slip = { pages: [1] };
  const analyze = jest.spyOn(packingSlipMatching, 'analyzePages');
  try {
    expect((await service.currentRowMatch(slip, file)).verified).toBe(true);
    await service.currentRowMatch(slip, file);
    expect(analyze).toHaveBeenCalledTimes(1);
    candidates = [invoice, { ...invoice, id: 2 }];
    expect((await service.currentRowMatch(slip, file)).verified).toBe(false);
    expect(analyze).toHaveBeenCalledTimes(2);
    candidates = [invoice];
    page.lines[1].confidence = 0.4;
    expect((await service.currentRowMatch(slip, file)).verified).toBe(false);
    expect(analyze).toHaveBeenCalledTimes(3);
    page.lines[1].confidence = 0.99;
    file.key = 'source-two';
    await service.currentRowMatch(slip, file);
    expect(analyze).toHaveBeenCalledTimes(4);
    organization = 'tenant-two';
    await service.currentRowMatch(slip, file);
    expect(analyze).toHaveBeenCalledTimes(5);
    file.pageData.push({
      ...page,
      page: 2,
      lines: page.lines.map((line) => ({
        ...line,
        text:
          line.text === 'Packing Slip' ? 'Packing Slip Continued' : line.text,
      })),
    });
    expect(await service.currentRowMatch(slip, file)).toBeUndefined();
    expect(analyze).toHaveBeenCalledTimes(6);
  } finally {
    analyze.mockRestore();
  }
});

it('invalidates remembered-row cache when a correction is forgotten before attachment', async () => {
  const target = {
    ...invoice,
    customerName: 'Orchard Cafe',
    shippingAddress: '12 Main Street',
  };
  const scan = {
    page: 1,
    lines: ['Packing Slip', 'Invoice # 0001', 'Customer: Orchard Cale'].map(
      (text, i) => ({
        text,
        x: 0.1,
        y: 0.1 + i * 0.06,
        width: 0.3,
        height: 0.02,
        confidence: 0.99,
      }),
    ),
  };
  const memory = {
    id: 3,
    kind: 'customer',
    observed: 'Orchard Cale',
    corrected: target.customerName,
    customerId: target.customerId,
    customerName: target.customerName,
    shippingAddress: target.shippingAddress,
    sourceSlipId: 3,
  };
  let memories = [memory];
  const service: any = Object.create(PackingSlipsService.prototype);
  Object.assign(service, {
    loadInvoices: async () => [target],
    correctionContext: async () => ({
      memories,
      knownCustomerNames: [target.customerName],
    }),
    cls: { get: () => 'tenant' },
  });
  const slip = { pages: [1] },
    file = { id: 4, key: 'source', pageData: [scan] };
  expect((await service.currentRowMatch(slip, file)).verified).toBe(true);
  memories = [];
  expect((await service.currentRowMatch(slip, file)).verified).toBe(false);
});

it('requires current edit permission before forgetting a correction', async () => {
  const service: any = Object.create(PackingSlipsService.prototype);
  Object.assign(service, {
    access: async (write: boolean) => {
      if (write) throw Error('permission denied');
    },
    corrections: {
      forget: () => {
        throw Error('must not reach storage');
      },
    },
  });
  await expect(service.forgetCorrection(1)).rejects.toThrow(
    'permission denied',
  );
});
