import { normalizeEmail } from './normalize-email.js';

describe('normalizeEmail (BR2)', () => {
  it.each([
    [' Alice@ACME.test ', 'alice@acme.test'],
    ['ÉLODIE@Example.TEST', 'élodie@example.test'],
    ['john.doe+crm@acme.test', 'john.doe+crm@acme.test'],
    ['\t\nBob@Acme.Test\u00A0', 'bob@acme.test'],
  ])('AC1.6 normalizes %j to %j', (input, expected) => {
    expect(normalizeEmail(input)).toBe(expected);
  });

  it('AC1.6 lowercases locale-independently (Turkish dotted I stays i + combining dot)', () => {
    expect(normalizeEmail('I@X.TEST')).toBe('i@x.test');
    expect(normalizeEmail('İ@x.test')).toBe('İ'.toLowerCase() + '@x.test');
  });
});
