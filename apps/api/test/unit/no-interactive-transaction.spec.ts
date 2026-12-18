import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

// CRM-027: interactive `$transaction(fn)` is forbidden (see the comment on PrismaService). Only the batch form
// `$transaction([a, b], opts)` (or a variable holding an array) is allowed.
export const INTERACTIVE = /\$transaction(?:<[^>]*>)?\(\s*(?:async\b|function\b|\(|[A-Za-z_$][\w$]*\s*=>)/;

const root = join(import.meta.dirname, '..', '..', 'src');

function sources(): string[] {
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((e) => e.endsWith('.ts') && !e.endsWith('.spec.ts') && e.split(sep)[0] !== 'generated')
    .map((e) => join(root, e));
}

describe('no interactive transactions (CRM-027)', () => {
  it('AC5 src/** (except generated and specs) has none', () => {
    const files = sources();
    expect(files.length).toBeGreaterThan(20);
    const bad = files.filter((f) => INTERACTIVE.test(readFileSync(f, 'utf8'))).map((f) => relative(root, f));
    expect(bad).toEqual([]);
  });

  it.each([
    '$transaction(async (tx) => {})',
    'this.prisma.$transaction(async tx => 1)',
    '$transaction((tx) => 1)',
    '$transaction(function (tx) {})',
    '$transaction(tx => 1)',
    '$transaction(\n  async (tx) => 1)',
  ])('AC4 flags %j', (code) => {
    expect(INTERACTIVE.test(code)).toBe(true);
  });

  it.each(['$transaction([a, b])', '$transaction(\n  [lock, stmt],\n  { isolationLevel: x })', '$transaction(ops)'])(
    'AC4 passes %j',
    (code) => {
      expect(INTERACTIVE.test(code)).toBe(false);
    },
  );
});
