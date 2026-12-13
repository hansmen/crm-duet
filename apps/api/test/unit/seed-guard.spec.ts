import { assertSeedAllowed } from '../../prisma/seed-data.js';

describe('assertSeedAllowed', () => {
  it('AC3.9 refuses to seed when NODE_ENV=production', () => {
    expect(() => assertSeedAllowed({ NODE_ENV: 'production' })).toThrow(/production/);
  });

  const LOCAL = 'postgresql://u:p@localhost:5432/crm';

  it.each(['development', 'test'])('allows NODE_ENV=%s with a local database', (NODE_ENV) => {
    expect(() => assertSeedAllowed({ NODE_ENV, DATABASE_URL: LOCAL })).not.toThrow();
  });

  it.each([
    'postgresql://u:p@localhost:5432/db',
    'postgres://u@127.0.0.1/db',
    'postgresql://u:p@[::1]:5432/db',
    'postgresql://u:p@LOCALHOST/db',
    'postgresql://u:p@localhost:5432/db?sslmode=disable&application_name=seed',
  ])('allows local host %s', (DATABASE_URL) => {
    expect(() => assertSeedAllowed({ NODE_ENV: 'development', DATABASE_URL })).not.toThrow();
  });

  it.each([
    'postgresql://u:p@db.prod.example.com:5432/crm',
    'postgresql://u:p@10.0.0.5/crm',
    'postgresql://u:p@postgres:5432/crm',
    'postgresql://u:p@localhost.evil.com/crm',
    'postgresql://localhost:secret@evil.com/crm',
    'postgresql://u:p@localhost:5432/db?host=db.prod.example.com',
    'postgresql://u:p@localhost/db?host=/cloudsql/proj:region:inst',
    'postgresql://u:p@localhost/db?hostaddr=10.0.0.5',
    'postgresql://u:p@localhost/db?sslmode=require&HOST=db.prod.example.com',
    'socket://localhost/var/run/postgresql',
    'postgresql:///db?host=/var/run/postgresql',
    'not a url',
    '',
    undefined,
  ])('CRM-021 refuses NODE_ENV=development with non-local DATABASE_URL %s', (DATABASE_URL) => {
    expect(() => assertSeedAllowed({ NODE_ENV: 'development', DATABASE_URL })).toThrow(/Refusing to seed/);
  });

  it.each([undefined, '', 'staging', 'prod', 'Development'])('refuses NODE_ENV=%s (not on the allowlist)', (NODE_ENV) => {
    expect(() => assertSeedAllowed({ NODE_ENV, DATABASE_URL: LOCAL })).toThrow(/Refusing to seed/);
  });

  it.each(['production', 'staging', undefined])('ALLOW_SEED=1 overrides NODE_ENV=%s and a remote host', (NODE_ENV) => {
    expect(() =>
      assertSeedAllowed({ NODE_ENV, ALLOW_SEED: '1', DATABASE_URL: 'postgresql://u:p@db.example.com/crm' }),
    ).not.toThrow();
  });

  it.each(['0', 'true', ''])('ignores ALLOW_SEED=%s', (ALLOW_SEED) => {
    expect(() => assertSeedAllowed({ NODE_ENV: 'production', ALLOW_SEED, DATABASE_URL: LOCAL })).toThrow(
      /Refusing to seed/,
    );
  });

  it('does not leak connection strings in the message', () => {
    const env = { NODE_ENV: 'development', DATABASE_URL: 'postgresql://u:secret@host.example.com:5432/db' };
    expect(() => assertSeedAllowed(env)).toThrow(/^(?!.*(secret|postgresql:|host\.example)).*$/s);
  });
});
