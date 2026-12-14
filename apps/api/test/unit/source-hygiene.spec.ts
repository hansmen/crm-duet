import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

// Invisible characters must be written as \uXXXX in sources (AC0.5): a reviewer cannot see a literal ZWSP/NBSP/bidi mark.
// This pattern itself is written with escapes only.
const INVISIBLE = /[\p{Cf}\p{Zl}\p{Zp}]|(?! )\p{Zs}|(?![\n\t])\p{Cc}/u;
const CATEGORIES: [string, RegExp][] = [
  ['Cf', /\p{Cf}/u],
  ['Zl', /\p{Zl}/u],
  ['Zp', /\p{Zp}/u],
  ['Zs', /\p{Zs}/u],
  ['Cc', /\p{Cc}/u],
];

export interface Finding {
  line: number;
  column: number;
  codePoint: string;
  category: string;
}

/** Every literal invisible character (Cf, Zl, Zp, Zs except U+0020, Cc except \n and \t) with its position. */
export function scan(text: string): Finding[] {
  const found: Finding[] = [];
  let line = 1;
  let column = 1;
  for (const ch of text) {
    if (ch === '\n') {
      line += 1;
      column = 1;
      continue;
    }
    if (INVISIBLE.test(ch)) {
      const hex = ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
      found.push({
        line,
        column,
        codePoint: `U+${hex}`,
        category: CATEGORIES.find(([, re]) => re.test(ch))![0],
      });
    }
    column += 1;
  }
  return found;
}

const root = join(import.meta.dirname, '..', '..');

// src (not src/generated), test and prisma (seed, seed-data, ...; not prisma/migrations): *.ts; prisma/migrations: *.sql;
// plus prisma/schema.prisma.
function sources(): string[] {
  const out: string[] = [];
  for (const [dir, ext] of [['src', '.ts'], ['test', '.ts'], ['prisma', '.ts'], ['prisma/migrations', '.sql']] as const) {
    for (const entry of readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })) {
      const parts = entry.split(sep);
      if (dir === 'src' && parts[0] === 'generated') continue;
      if (parts.includes('node_modules')) continue;
      if (entry.endsWith(ext)) out.push(join(root, dir, entry));
    }
  }
  out.push(join(root, 'prisma', 'schema.prisma'));
  return out.sort();
}

describe('source hygiene (AC0.5): no literal invisible characters', () => {
  it('src/**/*.ts (except src/generated), test/**/*.ts, prisma/**/*.ts, prisma/migrations/**/*.sql and prisma/schema.prisma contain none', () => {
    const files = sources();
    expect(files.length).toBeGreaterThan(20);
    expect(files.filter((f) => f.endsWith('.sql')).length).toBeGreaterThanOrEqual(4);
    expect(files.some((f) => f.endsWith('schema.prisma'))).toBe(true);
    expect(files.some((f) => /prisma[\\/]seed-data\.ts$/.test(f))).toBe(true);
    const problems = files.flatMap((file) =>
      scan(readFileSync(file, 'utf8')).map(
        (f) => `${relative(root, file)}:${f.line}:${f.column} ${f.codePoint} (${f.category}) - write it as \\u${f.codePoint.slice(2)}`,
      ),
    );
    expect(problems).toEqual([]);
  });

  describe('scanner self-check', () => {
    it.each([
      ['ZWSP', 'a\u200Bb', 'U+200B', 'Cf'],
      ['ZWJ inside an emoji sequence', '\u{1F469}\u200D\u{1F4BB}', 'U+200D', 'Cf'],
      ['NBSP', 'a\u00A0b', 'U+00A0', 'Zs'],
      ['ideographic space', '\u3000', 'U+3000', 'Zs'],
      ['BOM', '\uFEFFx', 'U+FEFF', 'Cf'],
      ['bidi override', 'a\u202Eb', 'U+202E', 'Cf'],
      ['LINE SEPARATOR', 'a\u2028b', 'U+2028', 'Zl'],
      ['carriage return', 'a\rb', 'U+000D', 'Cc'],
      ['NUL', 'a\u0000b', 'U+0000', 'Cc'],
    ])('flags %s', (_name, text, codePoint, category) => {
      expect(scan(text)).toEqual([expect.objectContaining({ codePoint, category })]);
    });

    it('reports line and column', () => {
      expect(scan('ab\ncd\u200B')).toEqual([{ line: 2, column: 3, codePoint: 'U+200B', category: 'Cf' }]);
    });

    it.each([
      ['Cyrillic', 'привіт'],
      ['an emoji without ZWJ', '\u{1F600}'],
      ['a tab and newlines', 'a\tb\nc\n'],
      ['plain ASCII with spaces', 'a b  c'],
    ])('passes %s', (_name, text) => {
      expect(scan(text)).toEqual([]);
    });
  });
});
