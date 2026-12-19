import { canonicalJson, requestHash } from './canonical-json.js';

describe('canonicalJson / requestHash (CRM-046, AC14)', () => {
  it('sorts object keys recursively and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 1], c: null } })).toBe('{"a":{"c":null,"d":[3,1]},"b":1}');
  });

  it('is the same for any key order, different for other values and other array order', () => {
    expect(requestHash({ a: 1, b: { x: 1, y: 2 } })).toBe(requestHash({ b: { y: 2, x: 1 }, a: 1 }));
    expect(requestHash({ a: 1 })).not.toBe(requestHash({ a: 2 }));
    expect(requestHash({ a: [1, 2] })).not.toBe(requestHash({ a: [2, 1] }));
    expect(requestHash({ a: null })).not.toBe(requestHash({}));
  });

  it('is a 64 character hex digest', () => {
    expect(requestHash('x')).toMatch(/^[0-9a-f]{64}$/);
  });
});
