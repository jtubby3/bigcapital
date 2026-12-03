import { VendorInvoiceScanService } from './VendorInvoiceScan.service';

describe('Vendor invoice scanning progress', () => {
  it.each([
    { channel: 'web', requestKey: null, receiptChecked: true },
    {
      channel: 'Telegram',
      requestKey: 'telegram-request',
      receiptChecked: false,
    },
  ])(
    'reports scan progress and sets the initial stock confirmation for $channel',
    async ({ requestKey, receiptChecked }) => {
      const files = [
        { id: 4, key: 'page-1', mime: 'image/png', totalPages: 1 },
        { id: 5, key: 'page-2', mime: 'application/pdf', totalPages: 2 },
      ];
      const update = jest.fn().mockResolvedValue(1);
      const db = (table: string) => ({
        where: () => ({
          update,
          whereIn: () => ({ update }),
          orderBy: async () => files,
          select: async () => [],
        }),
      });
      const service = Object.assign(
        Object.create(VendorInvoiceScanService.prototype),
        {
          db: () => db,
          row: async () => ({ version: 1, status: 'processing', requestKey }),
          read: async (key: string) => Buffer.from(key),
          scanner: {
            scan: async (bytes, _mime, options) => {
              const file = files.find(
                (entry) => entry.key === bytes.toString(),
              );
              await options.onProgress?.({
                scannedPages: 0,
                totalPages: file.totalPages,
              });
              const pages = [];
              for (let page = 1; page <= file.totalPages; page++) {
                pages.push({ page, lines: [] });
                await options.onProgress?.({
                  scannedPages: page,
                  totalPages: file.totalPages,
                });
              }
              return pages;
            },
          },
        },
      ) as VendorInvoiceScanService;
      const progress = jest.fn();

      await service.process(21, 1, true, progress);

      expect(progress.mock.calls.map(([value]) => value)).toEqual([
        {
          stage: 'reading',
          fileNumber: 1,
          fileCount: 2,
          scannedPages: 0,
          totalPages: 0,
        },
        {
          stage: 'reading',
          fileNumber: 1,
          fileCount: 2,
          scannedPages: 0,
          totalPages: 1,
        },
        {
          stage: 'reading',
          fileNumber: 1,
          fileCount: 2,
          scannedPages: 1,
          totalPages: 1,
        },
        {
          stage: 'reading',
          fileNumber: 2,
          fileCount: 2,
          scannedPages: 0,
          totalPages: 0,
        },
        {
          stage: 'reading',
          fileNumber: 2,
          fileCount: 2,
          scannedPages: 0,
          totalPages: 2,
        },
        {
          stage: 'reading',
          fileNumber: 2,
          fileCount: 2,
          scannedPages: 1,
          totalPages: 2,
        },
        {
          stage: 'reading',
          fileNumber: 2,
          fileCount: 2,
          scannedPages: 2,
          totalPages: 2,
        },
        { stage: 'matching' },
      ]);
      const [saved] = update.mock.lastCall;
      expect(saved.status).toBe('review');
      expect(JSON.parse(saved.review)).toMatchObject({ receiptChecked });
    },
  );

  it('returns progress only for the current processing job', async () => {
    const progress = { stage: 'matching' };
    const row = { id: 21, status: 'processing', version: 3 };
    const getJob = jest.fn().mockResolvedValue({ progress });
    const service = Object.assign(
      Object.create(VendorInvoiceScanService.prototype),
      {
        access: async () => undefined,
        db: () => () => ({
          where: () => ({ select: () => ({ orderBy: async () => [] }) }),
        }),
        row: async () => row,
        queue: { getJob },
        cls: { get: () => 'tenant-a' },
      },
    ) as VendorInvoiceScanService;

    expect(await service.get(21)).toMatchObject({ progress });
    expect(getJob).toHaveBeenCalledWith('vendor-tenant-a-21-3');
    row.status = 'review';
    expect(await service.get(21)).not.toHaveProperty('progress');
    expect(getJob).toHaveBeenCalledTimes(1);
  });
});
