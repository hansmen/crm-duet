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

  describe('MAX_OWNED_WORKSPACES', () => {
    it('defaults to 20', () => {
      expect(validateEnv(valid).MAX_OWNED_WORKSPACES).toBe(20);
    });

    it.each([['1', 1], ['3', 3], ['1000', 1000]])('accepts %s', (raw, expected) => {
      expect(validateEnv({ ...valid, MAX_OWNED_WORKSPACES: raw }).MAX_OWNED_WORKSPACES).toBe(expected);
    });

    it.each(['0', 'abc', '1.5', '1001', '-1', '', ' 5'])('rejects %j', (raw) => {
      expect(() => validateEnv({ ...valid, MAX_OWNED_WORKSPACES: raw })).toThrow(/MAX_OWNED_WORKSPACES/);
    });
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

  describe('JWT TTLs (CRM-005)', () => {
    it('parses durations to seconds', () => {
      const env = validateEnv({ ...valid, JWT_ACCESS_TTL: '15m', JWT_REFRESH_TTL: '30d' });
      expect(env.JWT_ACCESS_TTL).toBe(900);
      expect(env.JWT_REFRESH_TTL).toBe(2_592_000);
    });

    it('defaults to 15m and 30d', () => {
      const env = validateEnv(valid);
      expect(env.JWT_ACCESS_TTL).toBe(900);
      expect(env.JWT_REFRESH_TTL).toBe(2_592_000);
    });

    it('accepts plain seconds, hours', () => {
      expect(validateEnv({ ...valid, JWT_ACCESS_TTL: '900' }).JWT_ACCESS_TTL).toBe(900);
      expect(validateEnv({ ...valid, JWT_ACCESS_TTL: '1h' }).JWT_ACCESS_TTL).toBe(3600);
    });

    it.each(['abc', '0m', '2h', '', '-5m', '1.5h', '59s'])('rejects access TTL %j', (ttl) => {
      expect(() => validateEnv({ ...valid, JWT_ACCESS_TTL: ttl })).toThrow(/JWT_ACCESS_TTL/);
    });

    it.each(['30m', '91d', 'forever'])('rejects refresh TTL %j', (ttl) => {
      expect(() => validateEnv({ ...valid, JWT_REFRESH_TTL: ttl })).toThrow(/JWT_REFRESH_TTL/);
    });

    it('rejects access TTL not shorter than refresh TTL', () => {
      expect(() => validateEnv({ ...valid, JWT_ACCESS_TTL: '1h', JWT_REFRESH_TTL: '1h' })).toThrow(
        /JWT_ACCESS_TTL/,
      );
    });

    it('rejects identical access and refresh secrets without echoing them', () => {
      const secret = 'same-secret-'.repeat(4);
      let message = '';
      try {
        validateEnv({ ...valid, JWT_ACCESS_SECRET: secret, JWT_REFRESH_SECRET: secret });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toMatch(/JWT_REFRESH_SECRET/);
      expect(message).not.toContain(secret);
    });
  });

  describe('CORS_ORIGIN (CRM-005)', () => {
    it('accepts a comma-separated list of origins', () => {
      expect(() =>
        validateEnv({ ...valid, CORS_ORIGIN: 'http://localhost:5173, https://app.example.com' }),
      ).not.toThrow();
    });

    it.each(['localhost:5173', 'http://localhost:5173/', 'http://a.test/path', 'http://a.test,', '*'])(
      'rejects %j',
      (origin) => {
        expect(() => validateEnv({ ...valid, CORS_ORIGIN: origin })).toThrow(/CORS_ORIGIN/);
      },
    );
  });
});

describe('TRUST_PROXY (CRM-023)', () => {
  it('AC-T7 defaults to 0 when absent', () => {
    expect(validateEnv(valid).TRUST_PROXY).toBe(0);
  });

  it.each([['0', 0], ['1', 1], ['5', 5]])('AC-T7 accepts %s', (raw, expected) => {
    expect(validateEnv({ ...valid, TRUST_PROXY: raw }).TRUST_PROXY).toBe(expected);
  });

  it.each(['-1', '6', 'abc', 'true', '1.5', ''])('AC-T7 rejects %j without echoing the value', (raw) => {
    let message = '';
    try {
      validateEnv({ ...valid, TRUST_PROXY: raw });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/TRUST_PROXY/);
    if (raw !== '') expect(message.split('TRUST_PROXY: ')[1]).not.toContain(raw);
  });
});


describe('write limits, quotas and session cleanup (CRM-027..035)', () => {
  it('AC12 applies defaults', () => {
    const env = validateEnv(valid);
    expect(env).toMatchObject({
      WRITE_RATE_LIMIT: 120,
      WRITE_RATE_WINDOW_SECONDS: 60,
      QUOTA_COMPANIES: 10_000,
      QUOTA_CONTACTS: 50_000,
      QUOTA_DEALS: 50_000,
      QUOTA_TASKS: 50_000,
      SESSION_CLEANUP_ENABLED: true,
      SESSION_CLEANUP_INTERVAL_MINUTES: 60,
      SESSION_RETENTION_DAYS: 30,
    });
  });

  it('AC12 accepts overrides', () => {
    const env = validateEnv({ ...valid, WRITE_RATE_LIMIT: '5', QUOTA_TASKS: '2', SESSION_CLEANUP_ENABLED: 'false' });
    expect([env.WRITE_RATE_LIMIT, env.QUOTA_TASKS, env.SESSION_CLEANUP_ENABLED]).toEqual([5, 2, false]);
  });

  it.each([
    ['WRITE_RATE_LIMIT', '0'],
    ['WRITE_RATE_LIMIT', '100001'],
    ['WRITE_RATE_WINDOW_SECONDS', '3601'],
    ['QUOTA_COMPANIES', 'abc'],
    ['QUOTA_DEALS', '-1'],
    ['SESSION_CLEANUP_ENABLED', 'yes'],
    ['SESSION_CLEANUP_INTERVAL_MINUTES', '1441'],
    ['SESSION_RETENTION_DAYS', '0'],
  ])('AC12 rejects %s=%s', (name, value) => {
    expect(() => validateEnv({ ...valid, [name]: value })).toThrow(new RegExp(name));
  });
});
