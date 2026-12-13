import { codePoints } from './code-points.js';

describe('codePoints', () => {
  it('counts an emoji as one', () => {
    expect(codePoints('🔑🔑')).toBe(2);
    expect('🔑🔑'.length).toBe(4);
    expect(codePoints('')).toBe(0);
  });
});
