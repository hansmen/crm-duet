import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateOpenApiDocument, serializeOpenApi, sortKeys } from './openapi-document.js';

const committed = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../docs/api/openapi.json');

describe('OpenAPI document (CRM-047)', () => {
  it('sortKeys sorts object keys recursively and keeps array order', () => {
    expect(JSON.stringify(sortKeys({ b: 1, a: [{ d: 1, c: 2 }, 'z', 'y'] }))).toBe('{"a":[{"c":2,"d":1},"z","y"],"b":1}');
  });

  it('is generated without a database, Redis or SMTP, and /v1 paths come out versioned while /health and /ready stay neutral', async () => {
    const document = await generateOpenApiDocument();
    const paths = Object.keys(document.paths);
    expect(paths).toContain('/health');
    expect(paths).toContain('/ready');
    expect(paths.filter((p) => p !== '/health' && p !== '/ready').every((p) => p.startsWith('/v1/'))).toBe(true);
    expect(serializeOpenApi(document)).toBe(serializeOpenApi(await generateOpenApiDocument()));
  }, 30_000);

  it('docs/api/openapi.json is up to date: regenerate it with `pnpm openapi:export` and commit it with the change', async () => {
    const fresh = serializeOpenApi(await generateOpenApiDocument());
    expect(fresh).toBe(await readFile(committed, 'utf8'));
  }, 30_000);
});
