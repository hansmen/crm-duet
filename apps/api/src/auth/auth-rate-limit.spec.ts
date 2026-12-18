import { AUTH_RATE_LIMITS, emailTracker } from './auth-rate-limit.js';
import { LoginBody } from './auth.schemas.js';

describe('AUTH_RATE_LIMITS (ADR 0003 Amendment CRM-023)', () => {
  it('has the documented values (ttl in milliseconds)', () => {
    expect(AUTH_RATE_LIMITS).toEqual({
      login: { default: { limit: 10, ttl: 60_000 }, email: { limit: 10, ttl: 900_000 } },
      register: { default: { limit: 10, ttl: 3_600_000 } },
      refresh: { default: { limit: 30, ttl: 60_000 } },
      logout: { default: { limit: 30, ttl: 60_000 } },
      passwordResetRequest: { default: { limit: 5, ttl: 900_000 }, email: { limit: 3, ttl: 3_600_000 } },
      passwordResetConfirm: { default: { limit: 10, ttl: 900_000 } },
    });
  });
});

describe('emailTracker', () => {
  it('AC-T2 normalizes the email (trim, lower case)', () => {
    expect(emailTracker({ body: { email: '  Alice@Acme.TEST ' }, ip: '1.2.3.4' })).toBe('email:alice@acme.test');
  });

  it('AC-T2 a padded address (400 spaces) gets the same key as the bare address (security review #1)', () => {
    const bare = emailTracker({ body: { email: 'victim@example.com' }, ip: '1.2.3.4' });
    const padded = emailTracker({ body: { email: `${' '.repeat(400)}Victim@Example.com` }, ip: '9.9.9.9' });
    expect(padded).toBe('email:victim@example.com');
    expect(padded).toBe(bare);
  });

  it('uses the email key up to 254 normalized characters and the IP above', () => {
    const at = (n: number) => `${'a'.repeat(n - 12)}@example.com`;
    expect(emailTracker({ body: { email: at(254) }, ip: '1.2.3.4' })).toBe(`email:${at(254)}`);
    expect(emailTracker({ body: { email: at(255) }, ip: '1.2.3.4' })).toBe('ip:1.2.3.4');
  });

  it('the key is exactly what LoginBody signs in (same normalization)', () => {
    for (const raw of ['  Alice@Acme.TEST ', `\t\n${'x'.repeat(10)}@a.test `]) {
      const parsed = LoginBody.parse({ email: raw, password: 'x' });
      expect(emailTracker({ body: { email: raw }, ip: '1.2.3.4' })).toBe(`email:${parsed.email}`);
    }
  });

  it.each([
    ['no body', {}],
    ['body without email', { body: {} }],
    ['non-string email', { body: { email: 42 } }],
    ['email over 254 characters after normalization', { body: { email: 'a'.repeat(255) } }],
  ])('falls back to the IP for %s', (_n, req) => {
    expect(emailTracker({ ...req, ip: '1.2.3.4' })).toBe('ip:1.2.3.4');
  });
});
