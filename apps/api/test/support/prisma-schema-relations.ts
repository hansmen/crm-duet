import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** One relation field of a model: the target model name and whether it is to-many (`Model[]`). */
export interface RelationField {
  target: string;
  list: boolean;
}

/** What the guard needs to know about one Prisma model. */
export interface SchemaModel {
  /** Scalar and relation field names. */
  fields: ReadonlySet<string>;
  /** Relation fields only (a field whose type is another model). */
  relations: ReadonlyMap<string, RelationField>;
}

const MODEL_BLOCK = /^model (\w+) \{([\s\S]*?)^\}/gm;
const FIELD_LINE = /^\s+(\w+)\s+(\w+)(\[\])?\??(?=\s|$)/;

/**
 * Parses `model X { ... }` blocks of a Prisma schema into model metadata (CRM-037 Q9). A field is a relation when
 * its type is the name of another model; enums and scalars are not. No dependency on the generated client: Prisma 7
 * does not export `Prisma.dmmf` and its runtime data model is internal.
 *
 * Limits of the regex parser (a violation is not silent: an unknown model fails `expectScopedCalls`):
 *  - a block starts with exactly `model <Name> {` (one space) at column 0 and ends with `}` at column 0;
 *  - one field per line: `<indent><name> <Type>[]?|?` (attributes after it are ignored); a field split over lines is not seen;
 *  - `type`, `view` and `enum` blocks are ignored (a composite type or a view is never a relation target);
 *  - lines starting with `//` or `@@` are skipped; a trailing comment after the type is fine.
 */
export function parseSchema(text: string): Map<string, SchemaModel> {
  const blocks = [...text.matchAll(MODEL_BLOCK)].map((m) => ({ name: m[1]!, body: m[2]! }));
  const names = new Set(blocks.map((b) => b.name));
  const models = new Map<string, SchemaModel>();
  for (const { name, body } of blocks) {
    const fields = new Set<string>();
    const relations = new Map<string, RelationField>();
    for (const line of body.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === '' || trimmed.startsWith('//') || trimmed.startsWith('@@')) continue;
      const m = FIELD_LINE.exec(line);
      if (!m) continue;
      fields.add(m[1]!);
      if (names.has(m[2]!)) relations.set(m[1]!, { target: m[2]!, list: m[3] === '[]' });
    }
    models.set(name, { fields, relations });
  }
  return models;
}

let cached: Map<string, SchemaModel> | undefined;

/** The models of `prisma/schema.prisma` (cached for the default path). */
export function loadSchemaModels(schemaPath?: string): Map<string, SchemaModel> {
  if (schemaPath !== undefined) return parseSchema(readFileSync(schemaPath, 'utf8'));
  cached ??= parseSchema(readFileSync(join(import.meta.dirname, '..', '..', 'prisma', 'schema.prisma'), 'utf8'));
  return cached;
}

/** `Map<model, Map<relation field, target model>>` (design Q9). */
export function loadRelations(schemaPath?: string): Map<string, Map<string, string>> {
  return new Map(
    [...loadSchemaModels(schemaPath)].map(([model, m]) => [model, new Map([...m.relations].map(([f, r]) => [f, r.target]))]),
  );
}

/** Prisma delegate key (`refreshToken`) -> model name (`RefreshToken`). */
export const modelOfDelegate = (delegate: string): string => delegate.charAt(0).toUpperCase() + delegate.slice(1);
