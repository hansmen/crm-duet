import { envSchema, postgresUrl, validateEnv } from './env.schema.js';

const valid = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
};

describe('validateEnv', () => {
  it('applies defaults and coerces numbers', () => {
    const env = validateEnv({ ...valid, PORT: '4000' });
    expect(env.PORT).toBe(4000);
    expect(env.NODE_ENV).toBe('development');
  });

  it('fails with a readable message when a required value is missing', () => {
    expect(() => validateEnv({ ...valid, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
  });

  it('rejects short secrets', () => {
    expect(() => validateEnv({ ...valid, JWT_ACCESS_SECRET: 'short' })).toThrow(/JWT_ACCESS_SECRET/);
  });

  it('rejects placeholder secrets in production', () => {
    expect(() =>
      validateEnv({ ...valid, NODE_ENV: 'production', JWT_ACCESS_SECRET: 'replace_me_with_long_random_string_1' }),
    ).toThrow(/placeholder/);
  });

  describe('DATABASE_URL', () => {
    it('AC7.1 rejects an empty DATABASE_URL', () => {
      expect(() => validateEnv({ ...valid, DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
    });

    it.each([
      'postgresql://u:p@localhost:5432/db?schema=public',
      'postgres://u:p@db.example.com/crm',
    ])('AC7.2 accepts %s', (url) => {
      expect(validateEnv({ ...valid, DATABASE_URL: url }).DATABASE_URL).toBe(url);
    });

    it.each([
      'mysql://u:secretpw@h:3306/db',
      'not-a-url',
      'postgresql://',
      'http://u:secretpw@localhost/db',
    ])('AC7.2 rejects %s and AC7.5 does not echo the value', (url) => {
      let message = '';
      try {
        validateEnv({ ...valid, DATABASE_URL: url });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toBe(
        'Invalid environment configuration:\n  - DATABASE_URL: must be a postgresql:// or postgres:// URL',
      );
      expect(message).not.toContain('secretpw');
    });
  });

  it('AC7.3 does not require TEST_DATABASE_URL at runtime', () => {
    expect(Object.keys(envSchema.shape)).not.toContain('TEST_DATABASE_URL');
    for (const NODE_ENV of ['development', 'production']) {
      expect(() => validateEnv({ ...valid, NODE_ENV })).not.toThrow();
    }
  });

  it('exports postgresUrl for reuse by the test database guard', () => {
    expect(postgresUrl.safeParse('postgresql://h/db_test').success).toBe(true);
    expect(postgresUrl.safeParse('mysql://h/db_test').success).toBe(false);
  });
});
