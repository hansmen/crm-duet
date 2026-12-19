import { envSchema, postgresUrl, validateEnv } from './env.schema.js';

const valid = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  // 32 characters, 25+ distinct: passes the production entropy floor (CRM-048 D8)
  JWT_ACCESS_SECRET: 'k3Xq9ZpL2mVb7NwT5yRhJ8dFs4GcA6Ue',
  JWT_REFRESH_SECRET: 'Qw8Er5Ty2Ui9Op4As7Df3Gh6Jk1Lz0Xc',
  CORS_ORIGIN: 'https://crm.test',
  REDIS_URL: 'redis://localhost:6379',
  // absolute: the production cases below must not fail on the (relative) default (CRM-008)
  STORAGE_LOCAL_DIR: '/var/crm/attachments',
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
      validateEnv({ ...valid, NODE_ENV: 'production', PASSWORD_RESET_URL: 'https://crm.example.com/reset', JWT_ACCESS_SECRET: 'replace_me_with_long_random_string_1' }),
    ).toThrow(/placeholder/);
  });

  describe('production config checks (CRM-048 D8)', () => {
    const prod = { ...valid, NODE_ENV: 'production', PASSWORD_RESET_URL: 'https://crm.test/reset' };

    it('accepts a well-formed production configuration', () => {
      expect(validateEnv(prod).NODE_ENV).toBe('production');
    });

    it('AC18 accepts a random hex secret that happens to lack one hex digit', () => {
      const hexMissingF = '0123456789abcde'.repeat(5).slice(0, 64);
      expect(new Set(hexMissingF).size).toBe(15);
      expect(validateEnv({ ...prod, JWT_ACCESS_SECRET: hexMissingF }).JWT_ACCESS_SECRET).toBe(hexMissingF);
    });

    it('AC18 rejects a JWT secret with fewer than 10 distinct characters and never echoes it', () => {
      const lowVariety = 'abab'.repeat(8);
      for (const key of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET'] as const) {
        const other = key === 'JWT_ACCESS_SECRET' ? { JWT_REFRESH_SECRET: valid.JWT_REFRESH_SECRET } : { JWT_ACCESS_SECRET: valid.JWT_ACCESS_SECRET };
        let message = '';
        try {
          validateEnv({ ...prod, ...other, [key]: lowVariety });
        } catch (err) {
          message = (err as Error).message;
        }
        expect(message).toMatch(new RegExp(`${key}: must contain at least 10 distinct characters`));
        expect(message).not.toContain(lowVariety);
      }
      expect(validateEnv({ ...valid, JWT_ACCESS_SECRET: 'abab'.repeat(8) }).JWT_ACCESS_SECRET).toBe('abab'.repeat(8)); // outside production
    });

    it.each(['replace_me_' + 'x1Y2z3W4v5U6t7S8r9Q0', 'ChangeMe-' + 'k3Xq9ZpL2mVb7NwT5yRh', 'my-Example-' + 'k3Xq9ZpL2mVb7NwT5yR', 'Password-' + 'k3Xq9ZpL2mVb7NwT5yR'])(
      'AC19 rejects the placeholder secret %s in every secret',
      (placeholder) => {
        for (const key of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'PASSWORD_RESET_SECRET'] as const) {
          expect(() => validateEnv({ ...prod, [key]: placeholder })).toThrow(new RegExp(`${key}: must not be a placeholder`));
        }
        expect(() => validateEnv({ ...prod, SMTP_USER: 'u', SMTP_PASS: placeholder })).toThrow(/SMTP_PASS: must not be a placeholder/);
      },
    );

    it('AC19 rejects an http CORS origin in production only', () => {
      expect(() => validateEnv({ ...prod, CORS_ORIGIN: 'https://a.test,http://b.test' })).toThrow(/CORS_ORIGIN: every origin must be an https/);
      expect(validateEnv({ ...valid, CORS_ORIGIN: 'http://localhost:5173' }).CORS_ORIGIN).toBe('http://localhost:5173');
    });
  });

  describe('LOG_FORMAT and LOG_LEVEL (CRM-048)', () => {
    it('LOG_FORMAT is optional (the default depends on NODE_ENV), LOG_LEVEL defaults to log', () => {
      const env = validateEnv(valid);
      expect(env.LOG_FORMAT).toBeUndefined();
      expect(env.LOG_LEVEL).toBe('log');
      expect(validateEnv({ ...valid, LOG_FORMAT: 'json', LOG_LEVEL: 'debug' })).toMatchObject({ LOG_FORMAT: 'json', LOG_LEVEL: 'debug' });
    });

    it.each([['LOG_FORMAT', 'xml'], ['LOG_LEVEL', 'verbose'], ['LOG_LEVEL', 'info']])('rejects %s=%j', (key, value) => {
      expect(() => validateEnv({ ...valid, [key]: value })).toThrow(new RegExp(key));
    });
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
      expect(() => validateEnv({ ...valid, NODE_ENV, PASSWORD_RESET_URL: 'https://crm.example.com/reset' })).not.toThrow();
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

// CRM-024 AC-S4: queue / mail / password reset settings. Messages never echo the (possibly secret) value.
describe('validateEnv: queue, mail and password reset (CRM-024)', () => {
  it('applies the defaults', () => {
    const env = validateEnv(valid);
    expect(env).toMatchObject({
      REDIS_URL: 'redis://localhost:6379',
      QUEUE_PREFIX: 'crm',
      QUEUE_WORKER_ENABLED: true,
      QUEUE_ENQUEUE_TIMEOUT_MS: 2000,
      EMAIL_JOB_ATTEMPTS: 5,
      EMAIL_JOB_BACKOFF_MS: 5000,
      SMTP_HOST: 'localhost',
      SMTP_PORT: 1025,
      SMTP_SECURE: false,
      MAIL_FROM: 'CRM <no-reply@crm.local>',
      PASSWORD_RESET_URL: 'http://localhost:5173/reset-password',
      PASSWORD_RESET_TTL: 1800,
    });
    expect(env.SMTP_USER).toBeUndefined();
  });

  it.each([undefined, '', 'localhost:6379', 'http://localhost:6379', 'redis://'])('rejects REDIS_URL %j', (value) => {
    expect(() => validateEnv({ ...valid, REDIS_URL: value })).toThrow(/REDIS_URL/);
  });

  it('accepts rediss:// and never echoes a bad REDIS_URL', () => {
    expect(validateEnv({ ...valid, REDIS_URL: 'rediss://:secret@redis.example.com:6380' }).REDIS_URL).toContain('rediss://');
    expect(() => validateEnv({ ...valid, REDIS_URL: 'http://:topsecret@host' })).toThrow(/REDIS_URL/);
    try {
      validateEnv({ ...valid, REDIS_URL: 'http://:topsecret@host' });
    } catch (err) {
      expect((err as Error).message).not.toContain('topsecret');
    }
  });

  it('requires SMTP_USER and SMTP_PASS together', () => {
    expect(() => validateEnv({ ...valid, SMTP_USER: 'u' })).toThrow(/SMTP_PASS/);
    expect(() => validateEnv({ ...valid, SMTP_PASS: 'p' })).toThrow(/SMTP_USER/);
    expect(validateEnv({ ...valid, SMTP_USER: 'u', SMTP_PASS: 'p' }).SMTP_USER).toBe('u');
  });

  it.each(['http://localhost/reset#x', 'http://localhost/reset#', 'ftp://localhost/reset', 'not a url'])(
    'rejects PASSWORD_RESET_URL %j',
    (value) => {
      expect(() => validateEnv({ ...valid, PASSWORD_RESET_URL: value })).toThrow(/PASSWORD_RESET_URL/);
    },
  );

  it('PASSWORD_RESET_SECRET is optional and must be at least 32 characters', () => {
    expect(validateEnv(valid).PASSWORD_RESET_SECRET).toBeUndefined();
    expect(validateEnv({ ...valid, PASSWORD_RESET_SECRET: 'r'.repeat(32) }).PASSWORD_RESET_SECRET).toBe('r'.repeat(32));
    expect(() => validateEnv({ ...valid, PASSWORD_RESET_SECRET: 'short' })).toThrow(/PASSWORD_RESET_SECRET/);
  });

  it('requires https for PASSWORD_RESET_URL in production only', () => {
    const prod = { ...valid, NODE_ENV: 'production' };
    expect(() => validateEnv({ ...prod, PASSWORD_RESET_URL: 'http://crm.example.com/reset' })).toThrow(/PASSWORD_RESET_URL/);
    expect(validateEnv({ ...prod, PASSWORD_RESET_URL: 'https://crm.example.com/reset' }).PASSWORD_RESET_URL).toBe(
      'https://crm.example.com/reset',
    );
  });

  it.each([['5m', 300], ['30m', 1800], ['2h', 7200]])('accepts PASSWORD_RESET_TTL %s', (raw, seconds) => {
    expect(validateEnv({ ...valid, PASSWORD_RESET_TTL: raw }).PASSWORD_RESET_TTL).toBe(seconds);
  });

  it.each(['4m', '121m', '3h', 'abc'])('rejects PASSWORD_RESET_TTL %j', (raw) => {
    expect(() => validateEnv({ ...valid, PASSWORD_RESET_TTL: raw })).toThrow(/PASSWORD_RESET_TTL/);
  });

  it.each([
    ['QUEUE_PREFIX', 'Bad_Prefix'],
    ['QUEUE_PREFIX', 'a'.repeat(33)],
    ['QUEUE_WORKER_ENABLED', 'yes'],
    ['QUEUE_ENQUEUE_TIMEOUT_MS', '99'],
    ['EMAIL_JOB_ATTEMPTS', '0'],
    ['EMAIL_JOB_ATTEMPTS', '21'],
    ['EMAIL_JOB_BACKOFF_MS', '9'],
    ['SMTP_PORT', '0'],
    ['SMTP_PORT', '65536'],
    ['SMTP_SECURE', '1'],
    ['MAIL_FROM', ''],
  ])('rejects %s=%j', (key, value) => {
    expect(() => validateEnv({ ...valid, [key]: value })).toThrow(new RegExp(key));
  });
});

// CRM-008 AC29: attachment storage settings.
describe('validateEnv: attachment storage (CRM-008, AC29)', () => {
  const prod = { ...valid, NODE_ENV: 'production', PASSWORD_RESET_URL: 'https://crm.example.com/reset' };

  it('applies the defaults', () => {
    expect(validateEnv({ ...valid, STORAGE_LOCAL_DIR: undefined })).toMatchObject({
      STORAGE_DRIVER: 'local',
      STORAGE_LOCAL_DIR: './storage/attachments',
      S3_FORCE_PATH_STYLE: false,
      ATTACHMENT_MAX_BYTES: 10_485_760,
      QUOTA_ATTACHMENTS: 10_000,
      QUOTA_ATTACHMENT_BYTES: 1_073_741_824,
      ATTACHMENT_UPLOADS_PER_USER: 2,
      ATTACHMENT_UPLOADS_PER_INSTANCE: 8,
      QUOTA_OWNER_ATTACHMENT_BYTES: 5_368_709_120,
      ATTACHMENT_TRASH_RETENTION_DAYS: 30,
      ATTACHMENT_ORPHAN_MIN_AGE_HOURS: 24,
      ATTACHMENT_PURGE_BATCH_SIZE: 100,
      ATTACHMENT_PURGE_ENABLED: true,
      ATTACHMENT_PURGE_INTERVAL_MINUTES: 60,
      ATTACHMENT_SWEEP_INTERVAL_MINUTES: 360,
    });
  });

  it('s3 without bucket and region fails with a readable message', () => {
    expect(() => validateEnv({ ...valid, STORAGE_DRIVER: 's3' })).toThrow(/S3_BUCKET: is required[\s\S]*S3_REGION: is required/);
    expect(validateEnv({ ...valid, STORAGE_DRIVER: 's3', S3_BUCKET: 'b', S3_REGION: 'eu-central-1' }).STORAGE_DRIVER).toBe('s3');
  });

  it('rejects an unknown driver, bad limits and a bad endpoint', () => {
    for (const [name, value] of [
      ['STORAGE_DRIVER', 'gcs'],
      ['ATTACHMENT_MAX_BYTES', '0'],
      ['ATTACHMENT_MAX_BYTES', '26214401'],
      ['QUOTA_ATTACHMENTS', '0'],
      ['ATTACHMENT_UPLOADS_PER_USER', '0'],
      ['ATTACHMENT_UPLOADS_PER_INSTANCE', '1001'],
      ['QUOTA_ATTACHMENT_BYTES', '1000'],
      ['QUOTA_OWNER_ATTACHMENT_BYTES', '1000'],
      ['ATTACHMENT_TRASH_RETENTION_DAYS', '0'],
      ['ATTACHMENT_PURGE_BATCH_SIZE', '1001'],
      ['S3_ENDPOINT', 'ftp://x'],
    ] as const) expect(() => validateEnv({ ...valid, [name]: value }), `${name}=${value}`).toThrow(new RegExp(name));
  });

  it('production: a relative local dir and an http S3 endpoint are errors; messages never echo the value', () => {
    expect(() => validateEnv({ ...prod, STORAGE_LOCAL_DIR: './files' })).toThrow(/STORAGE_LOCAL_DIR: must be an absolute path/);
    expect(validateEnv({ ...prod, STORAGE_LOCAL_DIR: '/var/crm/files' }).STORAGE_LOCAL_DIR).toBe('/var/crm/files');
    const s3 = { ...prod, STORAGE_DRIVER: 's3', S3_BUCKET: 'b', S3_REGION: 'r', STORAGE_LOCAL_DIR: '/x' };
    expect(() => validateEnv({ ...s3, S3_ENDPOINT: 'http://secret-host.internal:9000' })).toThrow(/S3_ENDPOINT: must be an https/);
    try {
      validateEnv({ ...s3, S3_ENDPOINT: 'http://secret-host.internal:9000' });
    } catch (err) {
      expect(String(err)).not.toContain('secret-host');
    }
    expect(validateEnv({ ...s3, S3_ENDPOINT: 'https://s3.example.com' }).S3_ENDPOINT).toBe('https://s3.example.com');
  });
});

describe('validateEnv: rate limit storage (CRM-047)', () => {
  it('defaults to memory with a 250 ms Redis timeout', () => {
    const env = validateEnv({ ...valid });
    expect([env.RATE_LIMIT_STORAGE, env.RATE_LIMIT_REDIS_TIMEOUT_MS]).toEqual(['memory', 250]);
  });

  it('accepts redis and a custom timeout', () => {
    const env = validateEnv({ ...valid, RATE_LIMIT_STORAGE: 'redis', RATE_LIMIT_REDIS_TIMEOUT_MS: '1000' });
    expect([env.RATE_LIMIT_STORAGE, env.RATE_LIMIT_REDIS_TIMEOUT_MS]).toEqual(['redis', 1000]);
  });

  it.each([
    ['RATE_LIMIT_STORAGE', 'file'],
    ['RATE_LIMIT_STORAGE', ''],
    ['RATE_LIMIT_REDIS_TIMEOUT_MS', '49'],
    ['RATE_LIMIT_REDIS_TIMEOUT_MS', '5001'],
    ['RATE_LIMIT_REDIS_TIMEOUT_MS', 'fast'],
  ])('rejects %s=%j', (key, value) => {
    expect(() => validateEnv({ ...valid, [key]: value })).toThrow(key);
  });
});

describe('validateEnv: idempotency and audit (CRM-046, AC29)', () => {
  it('applies the defaults', () => {
    expect(validateEnv(valid)).toMatchObject({
      IDEMPOTENCY_TTL_HOURS: 24,
      IDEMPOTENCY_LEASE_SECONDS: 30,
      IDEMPOTENCY_CLEANUP_INTERVAL_MINUTES: 60,
      AUDIT_RETENTION_DAYS: 365,
      AUDIT_RETENTION_INTERVAL_MINUTES: 1440,
    });
  });

  it('rejects values out of bounds and accepts the bounds', () => {
    for (const [name, bad, ok] of [
      ['IDEMPOTENCY_TTL_HOURS', ['0', '169'], ['1', '168']],
      ['IDEMPOTENCY_LEASE_SECONDS', ['9', '301'], ['10', '300']],
      ['IDEMPOTENCY_CLEANUP_INTERVAL_MINUTES', ['0', '1441'], ['1', '1440']],
      ['AUDIT_RETENTION_DAYS', ['29', '3651'], ['30', '3650']],
      ['AUDIT_RETENTION_INTERVAL_MINUTES', ['0', '10081'], ['1', '10080']],
    ] as const) {
      for (const v of bad) expect(() => validateEnv({ ...valid, [name]: v }), `${name}=${v}`).toThrow(new RegExp(name));
      for (const v of ok) expect(validateEnv({ ...valid, [name]: v })[name]).toBe(Number(v));
    }
  });
});
