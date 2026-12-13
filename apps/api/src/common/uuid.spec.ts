import { isUuidShaped } from './uuid.js';

describe('isUuidShaped', () => {
  it.each([
    '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e',
    '8C0E1B9A-1F2D-4C3B-8A4E-5F6A7B8C9D0E',
    '00000000-0000-0000-0000-000000000000',
  ])('accepts %s', (v) => expect(isUuidShaped(v)).toBe(true));

  it.each([
    'abc',
    '123',
    '',
    "'; DROP TABLE",
    '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0ex',
    'x8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e',
    '8c0e1b9a1f2d4c3b8a4e5f6a7b8c9d0e',
    '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0g',
    '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e\n',
    undefined,
    null,
    42,
    ['8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e'],
  ])('rejects %j', (v) => expect(isUuidShaped(v)).toBe(false));
});
