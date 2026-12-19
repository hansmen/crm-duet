import { buildTsQuery } from './search-query.js';

describe('buildTsQuery (design AC1.2)', () => {
  it.each([
    ['Петр', "'петр':*"],
    ['іван  ПЕТР', "'іван':* & 'петр':*"],
    ['ivan.petrenko@acme.com', "'ivan':* & 'petrenko':* & 'acme':* & 'com':*"],
    ["O'Brien", "'brien':*"],
    ['Мар\u2019яна', "'мар':* & 'яна':*"],
    ['foo:* bar\'', "'foo':* & 'bar':*"],
    ['Петренко-Ко', "'петренко':* & 'ко':*"],
    ['2024 q3', "'2024':* & 'q3':*"],
  ])('%j -> %j', (q, expected) => {
    expect(buildTsQuery(q)).toBe(expected);
  });

  it.each(['a & b | !c', 'x', '%_\\', '', '   ', '\' ) | ( \':', '<->', '!!', '\u{1F600}'])('%j has no usable term -> null', (q) => {
    expect(buildTsQuery(q)).toBeNull();
  });

  it('keeps only the first 8 terms', () => {
    const q = Array.from({ length: 10 }, (_, i) => `word${i}`).join(' ');
    const out = buildTsQuery(q)!;
    expect(out.split(' & ')).toHaveLength(8);
    expect(out).toContain("'word7':*");
    expect(out).not.toContain('word8');
  });

  it('counts the 8 after dropping 1-character words', () => {
    expect(buildTsQuery('a b cc dd')).toBe("'cc':* & 'dd':*");
  });

  it('lower-cases Cyrillic and mixed case', () => {
    expect(buildTsQuery('ІВАН Ivan')).toBe("'іван':* & 'ivan':*");
  });

  it('counts code points, not UTF-16 units (an astral letter is one)', () => {
    expect(buildTsQuery('\u{10400}')).toBeNull();
    expect(buildTsQuery('\u{10400}\u{10401}')).toBe("'\u{10428}\u{10429}':*");
  });

  it('never emits tsquery syntax characters', () => {
    const out = buildTsQuery("a&b|c!d(e)f:g*h'i\\j<k>l 'ab' (cd)")!;
    for (const part of out.split(' & ')) expect(part).toMatch(/^'[\p{L}\p{N}]+':\*$/u);
  });
});
