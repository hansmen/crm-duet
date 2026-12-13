import { assertSeedAllowed } from '../../prisma/seed-data.js';

describe('assertSeedAllowed', () => {
  it('AC3.9 refuses to seed when NODE_ENV=production', () => {
    expect(() => assertSeedAllowed({ NODE_ENV: 'production' })).toThrow(/production/);
  });

  it.each(['development', 'test'])('allows NODE_ENV=%s', (NODE_ENV) => {
    expect(() => assertSeedAllowed({ NODE_ENV })).not.toThrow();
  });

  it.each([undefined, '', 'staging', 'prod', 'Development'])('refuses NODE_ENV=%s (not on the allowlist)', (NODE_ENV) => {
    expect(() => assertSeedAllowed({ NODE_ENV })).toThrow(/Refusing to seed/);
  });

  it.each(['production', 'staging', undefined])('ALLOW_SEED=1 overrides NODE_ENV=%s', (NODE_ENV) => {
    expect(() => assertSeedAllowed({ NODE_ENV, ALLOW_SEED: '1' })).not.toThrow();
  });

  it.each(['0', 'true', ''])('ignores ALLOW_SEED=%s', (ALLOW_SEED) => {
    expect(() => assertSeedAllowed({ NODE_ENV: 'production', ALLOW_SEED })).toThrow(/Refusing to seed/);
  });

  it('does not leak connection strings in the message', () => {
    const env = { NODE_ENV: 'production', DATABASE_URL: 'postgresql://u:secret@host:5432/db' };
    expect(() => assertSeedAllowed(env)).toThrow(/^(?!.*(secret|postgresql:)).*$/s);
  });
});
