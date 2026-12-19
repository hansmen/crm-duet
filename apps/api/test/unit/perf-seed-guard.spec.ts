import { assertPerfSeedAllowed } from '../../scripts/seed-search-perf.js';

const URL_OK = 'postgresql://crm:pw@localhost:5432/crm?schema=public';

/** AC5.1 of CRM-045: the perf seed refuses to run anywhere but a local, non-test, non-CI database with an explicit opt-in. */
describe('assertPerfSeedAllowed (CRM-045 AC5.1)', () => {
  it('accepts a local dev database with PERF_SEED=1', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      const url = assertPerfSeedAllowed({ DATABASE_URL: `postgresql://u:p@${host}:5432/crm`, PERF_SEED: '1' });
      expect(url.pathname).toBe('/crm');
    }
  });

  it.each([
    ['no DATABASE_URL', {}, /DATABASE_URL/],
    ['a remote host', { DATABASE_URL: 'postgresql://u:p@db.example.com:5432/crm', PERF_SEED: '1' }, /not local/],
    ['a look-alike host', { DATABASE_URL: 'postgresql://u:p@localhost.evil.test:5432/crm', PERF_SEED: '1' }, /not local/],
    ['CI', { DATABASE_URL: URL_OK, PERF_SEED: '1', CI: 'true' }, /CI/],
    ['no PERF_SEED', { DATABASE_URL: URL_OK }, /PERF_SEED=1/],
    ['PERF_SEED=0', { DATABASE_URL: URL_OK, PERF_SEED: '0' }, /PERF_SEED=1/],
    ['a *_test database', { DATABASE_URL: 'postgresql://u:p@localhost:5432/crm_test', PERF_SEED: '1' }, /test database/],
  ])('refuses %s', (_name, env, message) => {
    expect(() => assertPerfSeedAllowed(env as NodeJS.ProcessEnv)).toThrow(message);
  });
});
