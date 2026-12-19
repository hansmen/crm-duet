/** `pnpm openapi:export` — regenerates docs/api/openapi.json (run after `pnpm build`). */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateOpenApiDocument, serializeOpenApi } from './openapi-document.js';

const target = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../docs/api/openapi.json');
const document = await generateOpenApiDocument();
await mkdir(path.dirname(target), { recursive: true });
await writeFile(target, serializeOpenApi(document));
console.log(`OpenAPI written to ${path.relative(process.cwd(), target)} (${Object.keys(document.paths).length} paths)`);
process.exit(0);
