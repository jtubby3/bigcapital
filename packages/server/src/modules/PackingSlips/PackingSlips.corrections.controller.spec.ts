import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { PackingSlipsController } from './PackingSlips.controller';
import { PackingSlipsService } from './PackingSlips.service';
import { PackingSlipsGuard } from './PackingSlips.guard';
import { AuthorizationGuard } from '../Roles/Authorization.guard';
import { SerializeInterceptor } from '@/common/interceptors/serialize.interceptor';
import { ValidationPipe } from '@/common/pipes/ClassValidation.pipe';

describe('correction memory HTTP contract', () => {
  let app: INestApplication;
  let canEdit = true;
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PackingSlipsController],
      providers: [
        {
          provide: PackingSlipsService,
          useValue: {
            confirm: async (
              _id: number,
              invoiceId: number,
              _version: number,
              _fingerprint: string,
              _fromMatched: boolean,
              rememberCorrections: string[] = [],
            ) => ({ invoiceId, rememberCorrections }),
            correctionOptions: async (id: number, invoiceId: number) => ({
              slipVersion: 3,
              invoiceId,
              options: [],
            }),
            listCorrections: async () => [],
            forgetCorrection: async () => ({ forgotten: true }),
          },
        },
        PackingSlipsGuard,
      ],
    })
      .overrideGuard(AuthorizationGuard)
      .useValue({
        canActivate(context) {
          context.switchToHttp().getRequest().ability = {
            can: (action) => action === 'View' || canEdit,
          };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalInterceptors(new SerializeInterceptor());
    app.useGlobalPipes(new ValidationPipe());
    await app.init();
  });
  beforeEach(() => {
    canEdit = true;
  });
  afterAll(() => app.close());
  test('snake-case correction options query reaches the selected numeric invoice', async () => {
    const response = await request(app.getHttpServer())
      .get('/packing-slips/slips/7/correction-options?invoice_id=42')
      .expect(200);
    expect(response.body).toEqual({
      slip_version: 3,
      invoice_id: 42,
      options: [],
    });
  });
  test('manual confirmation accepts bounded opted-in keys through case conversion', async () => {
    const response = await request(app.getHttpServer())
      .post('/packing-slips/slips/7/confirm')
      .send({
        invoice_id: 42,
        version: 3,
        invoice_fingerprint: 'a'.repeat(64),
        remember_corrections: ['customer:PRINTED LABEL'],
      })
      .expect(200);
    expect(response.body).toEqual({
      invoice_id: 42,
      remember_corrections: ['customer:PRINTED LABEL'],
    });
  });
  test.each([
    { keys: ['a', 'b', 'c', 'd', 'e'] },
    { keys: [4] },
    { keys: [''] },
    { keys: ['x'.repeat(1201)] },
    { keys: null },
  ])('rejects invalid correction selection %j', async ({ keys }) => {
    await request(app.getHttpServer())
      .post('/packing-slips/slips/7/confirm')
      .send({
        invoice_id: 42,
        version: 3,
        invoice_fingerprint: 'a'.repeat(64),
        remember_corrections: keys,
      })
      .expect(400);
  });
  test('view-only users can read memory but cannot forget or confirm it', async () => {
    canEdit = false;
    await request(app.getHttpServer())
      .get('/packing-slips/correction-memories')
      .expect(200);
    await request(app.getHttpServer())
      .post('/packing-slips/correction-memories/1/forget')
      .expect(403);
    await request(app.getHttpServer())
      .post('/packing-slips/slips/7/confirm')
      .send({})
      .expect(403);
  });
});
