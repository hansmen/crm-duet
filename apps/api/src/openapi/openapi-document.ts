/**
 * CRM-047: builds the OpenAPI document WITHOUT a database, Redis or SMTP. The application is created in Nest's
 * `preview` mode: the module graph is scanned (that is all Swagger needs) but no provider is instantiated, so nothing
 * connects anywhere. The output is deterministic: object keys are sorted and nothing depends on time or environment.
 */
import { NestFactory } from '@nestjs/core';
import type { OpenAPIObject } from '@nestjs/swagger';

/** Placeholder settings so the environment schema accepts the configuration; they never leave this process. */
const PLACEHOLDER_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://openapi:openapi@127.0.0.1:1/openapi?schema=public',
  JWT_ACCESS_SECRET: 'openapi-export-access-secret-0123456789',
  JWT_REFRESH_SECRET: 'openapi-export-refresh-secret-012345678',
  REDIS_URL: 'redis://127.0.0.1:1',
  QUEUE_WORKER_ENABLED: 'false',
  SESSION_CLEANUP_ENABLED: 'false',
};

/** Recursively sorts object keys (arrays keep their order: it is part of the contract, e.g. parameters). */
export function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, v]) => [key, sortKeys(v)]),
    );
  }
  return value;
}

/** The committed file format: sorted keys, two-space indent, trailing newline. */
export function serializeOpenApi(document: OpenAPIObject): string {
  return `${JSON.stringify(sortKeys(document), null, 2)}\n`;
}

export async function generateOpenApiDocument(): Promise<OpenAPIObject> {
  const previous = Object.fromEntries(Object.keys(PLACEHOLDER_ENV).map((key) => [key, process.env[key]]));
  Object.assign(process.env, PLACEHOLDER_ENV);
  // Imported after the placeholders are set: ConfigModule validates process.env when AppModule is imported.
  const { AppModule } = await import('../app.module.js');
  const { createOpenApiDocument, enableApiVersioning } = await import('../setup-app.js');
  const app = await NestFactory.create(AppModule, { preview: true, logger: false, abortOnError: false });
  try {
    enableApiVersioning(app);
    return createOpenApiDocument(app);
  } finally {
    await app.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
