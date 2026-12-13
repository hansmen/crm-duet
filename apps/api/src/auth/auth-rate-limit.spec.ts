import { AUTH_RATE_LIMITS, emailTracker } from './auth-rate-limit.js';

describe('AUTH_RATE_LIMITS (ADR 0003 Amendment CRM-023)', () => {
  it('has the documented values (ttl in milliseconds)', () => {
    expect(AUTH_RATE_LIMITS).toEqual({
      login: { default: { limit: 10, ttl: 60_000 }, email: { limit: 10, ttl: 900_000 } },
      register: { default: { limit: 10, ttl: 3_600_000 } },
      refresh: { default: { limit: 30, ttl: 60_000 } },
      logout: { default: { limit: 30, ttl: 60_000 } },
    });
  });
});

describe('emailTracker', () => {
  it('AC-T2 normalizes the email (trim, lower case)', () => {
    expect(emailTracker({ body: { email: '  Alice@Acme.TEST ' }, ip: '1.2.3.4' })).toBe('email:alice@acme.test');
  });

  it.each([
    ['no body', {}],
    ['body without email', { body: {} }],
    ['non-string email', { body: { email: 42 } }],
    ['email over 320 characters', { body: { email: 'a'.repeat(321) } }],
  ])('falls back to the IP for %s', (_n, req) => {
    expect(emailTracker({ ...req, ip: '1.2.3.4' })).toBe('ip:1.2.3.4');
  });
});
