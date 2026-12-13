import { resolveTestDatabaseUrl } from './test-database.js';

function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('expected the guard to throw');
}

describe('resolveTestDatabaseUrl', () => {
  it('returns the URL of a *_test database', () => {
    const url = 'postgresql://crm:pw@localhost:5432/crm_test?schema=public';
    expect(resolveTestDatabaseUrl({ TEST_DATABASE_URL: url })).toBe(url);
    expect(resolveTestDatabaseUrl({ TEST_DATABASE_URL: 'postgres://h/x_test' })).toBe('postgres://h/x_test');
  });

  it.each([undefined, ''])('AC5.3 fails when TEST_DATABASE_URL is %j, without falling back to DATABASE_URL', (value) => {
    const message = messageOf(() =>
      resolveTestDatabaseUrl({ TEST_DATABASE_URL: value, DATABASE_URL: 'postgresql://h/crm_test' }),
    );
    expect(message).toMatch(/TEST_DATABASE_URL is not set/);
  });

  it.each(['mysql://u:secretpw@h:3306/crm_test', 'not-a-url', 'postgresql://'])(
    'AC7.4 rejects %s with a message that names TEST_DATABASE_URL but not the value (AC7.5)',
    (value) => {
      const message = messageOf(() => resolveTestDatabaseUrl({ TEST_DATABASE_URL: value }));
      expect(message).toBe('TEST_DATABASE_URL must be a postgresql:// URL');
      expect(message).not.toContain('secretpw');
    },
  );

  it.each([
    'postgresql://crm:secretpw@localhost:5432/crm?schema=public',
    'postgresql://crm:secretpw@localhost:5432/crm_test_copy',
    'postgresql://crm:secretpw@localhost:5432/',
    'postgresql://crm:secretpw@localhost:5432/crm_test/extra',
  ])('AC5.4 refuses %s because the database name does not end with _test', (value) => {
    const message = messageOf(() => resolveTestDatabaseUrl({ TEST_DATABASE_URL: value }));
    expect(message).toBe('TEST_DATABASE_URL must point to a database whose name ends with _test');
    expect(message).not.toContain('secretpw');
  });
});
