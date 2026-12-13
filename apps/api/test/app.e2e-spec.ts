import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/setup-app.js';

describe('HTTP boundary (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    setupApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /health is version-neutral', () => {
    return request(app.getHttpServer()).get('/health').expect(200).expect({ status: 'ok' });
  });

  it('every response carries Cache-Control: no-store (ADR 0004), errors included', async () => {
    const ok = await request(app.getHttpServer()).get('/health').expect(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    const notFound = await request(app.getHttpServer()).get('/v1/nope').expect(404);
    expect(notFound.headers['cache-control']).toBe('no-store');
  });

  it('unknown routes use the common error shape', async () => {
    const res = await request(app.getHttpServer()).get('/v1/nope').expect(404);
    expect(res.body).toMatchObject({ statusCode: 404, error: 'NOT_FOUND', path: '/v1/nope' });
  });

  it('serves the OpenAPI document', () => {
    return request(app.getHttpServer()).get('/docs-json').expect(200);
  });

  it('AC4.8 /ready is version-neutral; /v1/ready and /v1/health do not exist', async () => {
    await request(app.getHttpServer()).get('/ready').expect(200);
    for (const path of ['/v1/ready', '/v1/health']) {
      const res = await request(app.getHttpServer()).get(path).expect(404);
      expect(res.body).toMatchObject({ statusCode: 404, error: 'NOT_FOUND', path });
    }
  });

  it('AC4.9 POST /ready is 404 in the common error shape', async () => {
    const res = await request(app.getHttpServer()).post('/ready').expect(404);
    expect(res.body).toMatchObject({ statusCode: 404, error: 'NOT_FOUND', path: '/ready' });
  });

  it('AC4.10 OpenAPI documents /health and /ready (200 and 503)', async () => {
    const res = await request(app.getHttpServer()).get('/docs-json').expect(200);
    expect(res.body.paths['/health'].get.responses).toHaveProperty('200');
    expect(Object.keys(res.body.paths['/ready'].get.responses)).toEqual(
      expect.arrayContaining(['200', '503']),
    );
  });

  it.each(['/v1/users', '/v1/memberships'])(
    'AC1.24 %s does not exist (no new /v1 routes)',
    async (path) => {
      const res = await request(app.getHttpServer()).get(path).expect(404);
      expect(res.body).toMatchObject({ statusCode: 404, error: 'NOT_FOUND', path });
    },
  );
});
