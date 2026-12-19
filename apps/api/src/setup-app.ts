import { INestApplication, StandardSchemaValidationPipe, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { AllExceptionsFilter } from './common/all-exceptions.filter.js';
import type { Env } from './config/env.schema.js';
import { accessLogMiddleware, requestIdMiddleware } from './observability/http-middleware.js';

/**
 * Global HTTP setup shared by main.ts and the e2e tests,
 * so tests exercise exactly the same pipeline as the real server.
 */
export function setupApp(app: INestApplication): void {
  const config = app.get(ConfigService<Env, true>);

  // req.ip (rate limiting) honours X-Forwarded-For only for this many trusted proxy hops; 0 ignores it.
  app.getHttpAdapter().getInstance().set('trust proxy', config.get('TRUST_PROXY', { infer: true }));

  // First: every later middleware, guard and log line of the request sees its ID (CRM-048 D2, D4).
  app.use(requestIdMiddleware);
  app.use(accessLogMiddleware);
  app.use(helmet());
  // Tenant data must not be stored by browsers or shared caches (ADR 0004, point 5).
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(cookieParser());
  const origins = config.get('CORS_ORIGIN', { infer: true }).split(',').map((o: string) => o.trim());
  app.enableCors({ origin: origins, credentials: true });
  // Login/register set cookies, so a cross-site POST must be rejected (403, common error format).
  // Requests without an Origin header (curl, supertest) and from a trusted origin pass.
  app.enableCsrfProtection({ trustedOrigins: origins });

  // Routes become /v1/...; /health and /ready are version-neutral.
  enableApiVersioning(app);

  // Validates every @Body/@Query/@Param that declares a Zod schema.
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();

  SwaggerModule.setup('docs', app, () => createOpenApiDocument(app));
}

/** `/v1/...` URI versioning; shared with the OpenAPI export, which must see the same paths as the real server. */
export function enableApiVersioning(app: INestApplication): void {
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
}

/** The OpenAPI document of the running API (served at /docs-json) and of docs/api/openapi.json (CRM-047). */
export function createOpenApiDocument(app: INestApplication): OpenAPIObject {
  const swaggerConfig = new DocumentBuilder()
    .setTitle('CRM API')
    .setVersion('1')
    .addCookieAuth('access_token', undefined, 'access_token')
    .addCookieAuth('refresh_token', undefined, 'refresh_token')
    .build();
  return SwaggerModule.createDocument(app, swaggerConfig);
}
