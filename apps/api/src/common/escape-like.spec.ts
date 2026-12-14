import { escapeLike } from './escape-like.js';

describe('escapeLike (BR11, spike S4)', () => {
  it.each([
    ['plain', 'plain'],
    ['%', '\\%'],
    ['_', '\\_'],
    ['\\', '\\\\'],
    ['100%_x\\y', '100\\%\\_x\\\\y'],
    ['%%', '\\%\\%'],
    ['ромашка', 'ромашка'],
    ['', ''],
  ])('escapes %j as %j', (input, expected) => {
    expect(escapeLike(input)).toBe(expected);
  });
});
