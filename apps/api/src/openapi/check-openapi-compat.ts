/** `node dist/openapi/check-openapi-compat.js <base.json> <next.json>` — exits 1 when `/v1` changed non-additively. */
import { readFile } from 'node:fs/promises';
import { findBreakingChanges } from './openapi-compat.js';

const [basePath, nextPath] = process.argv.slice(2);
if (!basePath || !nextPath) {
  console.error('usage: check-openapi-compat <base.json> <next.json>');
  process.exit(2);
}
const [base, next] = await Promise.all([basePath, nextPath].map(async (p) => JSON.parse(await readFile(p, 'utf8')) as unknown));
const breaking = findBreakingChanges(base, next);
if (breaking.length > 0) {
  console.error(`Breaking changes in /v1 (only additive changes are allowed; a breaking change needs /v2):\n- ${breaking.join('\n- ')}`);
  process.exit(1);
}
console.log('OpenAPI /v1: additive changes only');
