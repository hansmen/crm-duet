import { z } from 'zod';
import { CF_EXCEPT_JOINERS, plainText, queryText } from './text.js';

const messages = (r: { success: boolean; error?: { issues: { message: string }[] } }) =>
  r.error?.issues.map((i) => i.message) ?? [];

describe('plainText (BR1, BR4-BR6)', () => {
  const s = plainText({ max: 10 });
  const multi = plainText({ max: 10, multiline: true });

  it('trims the edges (Unicode whitespace included) and keeps inner whitespace', () => {
    expect(s.parse('  A  B \t')).toBe('A  B');
    expect(s.parse('\u3000\uFEFF\u00A0X\u2003')).toBe('X');
  });

  it.each(['', '   ', '\t\n', '\u3000'])('rejects the empty value %j', (v) => {
    expect(messages(s.safeParse(v))).toEqual(['must not be empty']);
  });

  it('counts code points: max passes, max + 1 fails', () => {
    expect(s.safeParse('A'.repeat(10)).success).toBe(true);
    expect(messages(s.safeParse('A'.repeat(11)))).toEqual(['must be at most 10 characters']);
    expect(s.safeParse('😀'.repeat(10)).success).toBe(true);
    expect(s.safeParse('😀'.repeat(11)).success).toBe(false);
  });

  it('has a cheap raw bound of 4 x max UTF-16 units before trim', () => {
    expect(new Set(messages(s.safeParse('A'.repeat(41))))).toEqual(new Set(['must be at most 10 characters']));
    expect(s.safeParse(' '.repeat(30) + 'A' + ' '.repeat(9)).success).toBe(true);
  });

  it.each([null, 1, ['a'], {}, true, undefined])('rejects the non-string %j', (v) => {
    expect(s.safeParse(v).success).toBe(false);
  });

  it.each(['a\nb', 'a\rb', 'a\tb', 'a\u0000b', 'a\u0007b', 'a\u007fb'])('single line rejects Cc in %j', (v) => {
    expect(messages(s.safeParse(v))).toEqual(['must not contain control characters']);
  });

  it('multiline allows \\t \\n \\r inside but no other Cc', () => {
    expect(multi.parse('a\nb\r\nc\td')).toBe('a\nb\r\nc\td');
    expect(multi.safeParse('a\u0000b').success).toBe(false);
    expect(multi.safeParse('a\u0007b').success).toBe(false);
  });

  it.each(['Ac\u200Bme', 'Ac\u200Eme', 'Ac\u202Eme', 'Ac\u2060me', 'Ac\u00ADme', 'Ac\u{E0041}me', 'Ac\u2066me'])(
    'rejects Cf in %j',
    (v) => {
      expect(messages(s.safeParse(v))).toEqual(['must not contain invisible or bidirectional control characters']);
    },
  );

  it('allows ZWJ and ZWNJ', () => {
    expect(s.safeParse('👩\u200D💻 X').success).toBe(true);
    expect(s.safeParse('می\u200Cخ').success).toBe(true);
  });

  it('stores verbatim after trim (no normalization, no escaping)', () => {
    expect(s.parse('<b>é</b>')).toBe('<b>é</b>');
    expect(plainText({ max: 40 }).parse("'; DROP TABLE x;--")).toBe("'; DROP TABLE x;--");
  });

  it('is usable as an optional nullable field', () => {
    const o = z.object({ f: s.nullable().optional() });
    expect(o.parse({})).toEqual({});
    expect(o.parse({ f: null })).toEqual({ f: null });
    expect(o.safeParse({ f: '' }).success).toBe(false);
  });
});

describe('queryText (BR7, BR11)', () => {
  const q = queryText(5);
  it('trims; empty becomes undefined; absent is undefined', () => {
    expect(q.parse('  ab ')).toBe('ab');
    expect(q.parse('')).toBeUndefined();
    expect(q.parse('   ')).toBeUndefined();
    expect(q.parse(undefined)).toBeUndefined();
  });
  it('limits to max code points', () => {
    expect(q.safeParse('😀'.repeat(5)).success).toBe(true);
    expect(messages(q.safeParse('😀'.repeat(6)))).toEqual(['must be at most 5 characters']);
  });
  it.each(['a\u0000b', 'a\nb', 'a\u007fb'])('rejects Cc in %j', (v) => {
    expect(messages(q.safeParse(v))).toEqual(['must not contain control characters']);
  });
  it('rejects a repeated parameter (array)', () => {
    expect(q.safeParse(['a', 'b']).success).toBe(false);
  });
  it('keeps % _ \\ as they are', () => {
    expect(q.parse('%_\\')).toBe('%_\\');
  });
});

describe('CF_EXCEPT_JOINERS', () => {
  it('matches Cf but not ZWJ/ZWNJ', () => {
    expect(CF_EXCEPT_JOINERS.test('\u200B')).toBe(true);
    expect(CF_EXCEPT_JOINERS.test('\u200C')).toBe(false);
    expect(CF_EXCEPT_JOINERS.test('\u200D')).toBe(false);
    expect(CF_EXCEPT_JOINERS.test('abc')).toBe(false);
  });
});
