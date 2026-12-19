import { isAbsolute } from 'node:path';
import { z } from 'zod';

/**
 * A PostgreSQL connection URL: `postgresql://` or `postgres://` with a host.
 * The error message never echoes the value, so passwords do not end up in logs.
 */
export const postgresUrl = z.url({
  protocol: /^postgres(ql)?$/,
  hostname: /^.+$/,
  error: 'must be a postgresql:// or postgres:// URL',
});

/** A Redis connection URL: `redis://` or `rediss://` with a host. The message never echoes the value (it may hold a password). */
export const redisUrl = z.url({
  protocol: /^rediss?$/,
  hostname: /^.+$/,
  error: 'must be a redis:// or rediss:// URL',
});

/** `http(s)://` URL without a fragment (the reset token is appended as `#token=`). The message never echoes the value. */
const resetUrl = z
  .url({ protocol: /^https?$/, hostname: /^.+$/, error: 'must be an http:// or https:// URL' })
  .refine((value) => !value.includes('#'), 'must not contain a fragment (#)');

/** Values that look copied from an example file (CRM-048 D8). Case-insensitive; the error messages never echo the secret. */
export const PLACEHOLDER_SECRET = /replace_me|changeme|change_me|example|secret|password/i;
/** A cheap entropy floor for production secrets: `aaaa...` and `abab...` have few distinct characters. */
export const MIN_DISTINCT_SECRET_CHARS = 10;

const UNIT_SECONDS = { s: 1, m: 60, h: 3600, d: 86_400 } as const;

/** "900", "15m", "30d" -> seconds. Units: s, m, h, d; no unit means seconds. */
const toSeconds = (value: string): number => {
  const unit = value.at(-1) as string;
  return unit in UNIT_SECONDS
    ? Number(value.slice(0, -1)) *
        UNIT_SECONDS[unit as keyof typeof UNIT_SECONDS]
    : Number(value);
};

/** A bounded duration; the error messages never echo the value. */
const duration = (min: number, max: number) =>
  z
    .string()
    .regex(/^\d+[smhd]?$/, 'must be a duration like 15m, 12h or 30d')
    .transform(toSeconds)
    .pipe(
      z
        .number()
        .int()
        .min(min, `must be at least ${min} seconds`)
        .max(max, `must be at most ${max} seconds`),
    );

/** An integer env value in [min, max] with a default; the message never echoes the value. */
const intEnv = (min: number, max: number, fallback: number) =>
  z
    .string()
    .regex(/^\d+$/, `must be an integer from ${min} to ${max}`)
    .transform(Number)
    .pipe(z.number().int().min(min, `must be an integer from ${min} to ${max}`).max(max, `must be an integer from ${min} to ${max}`))
    .prefault(String(fallback));

/** A comma-separated list of origins, each exactly `scheme://host[:port]` (no path, no trailing slash). */
const originList = z
  .string()
  .min(1)
  .refine(
    (list) =>
      list.split(',').every((item) => {
        try {
          const origin = item.trim();
          return new URL(origin).origin === origin;
        } catch {
          return false;
        }
      }),
    'must be a comma-separated list of origins like http://localhost:5173',
  );

/**
 * Environment variables the API needs, validated once at startup.
 * If anything is missing or malformed the process exits immediately
 * with a readable message instead of failing later at runtime.
 */
export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    // CRM-048: log line format (default: json in production, text otherwise) and the lowest level that is written.
    LOG_FORMAT: z.enum(['json', 'text']).optional(),
    LOG_LEVEL: z.enum(['error', 'warn', 'log', 'debug']).prefault('log'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    // Comma-separated list of allowed browser origins, e.g. "http://localhost:5173,https://app.example.com"
    CORS_ORIGIN: originList.default('http://localhost:5173'),
    DATABASE_URL: postgresUrl,
    JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters'),
    JWT_REFRESH_SECRET: z.string().min(32, 'must be at least 32 characters'),
    // Durations are parsed to seconds ("15m" -> 900).
    JWT_ACCESS_TTL: duration(60, 3600).prefault('15m'),
    JWT_REFRESH_TTL: duration(3600, 90 * 86_400).prefault('30d'),
    // Number of trusted reverse-proxy hops for req.ip (Express `trust proxy`). 0 = ignore X-Forwarded-For.
    // `true` is not supported: X-Forwarded-For is client-controlled.
    TRUST_PROXY: z
      .string()
      .regex(/^[0-5]$/, 'must be an integer from 0 to 5 (number of trusted proxy hops)')
      .transform(Number)
      .prefault('0'),
    // Max workspaces one user can own (role `owner`), checked on every create. Integer 1..1000.
    MAX_OWNED_WORKSPACES: z
      .string()
      .regex(/^\d+$/, 'must be an integer from 1 to 1000')
      .transform(Number)
      .pipe(z.number().int().min(1, 'must be an integer from 1 to 1000').max(1000, 'must be an integer from 1 to 1000'))
      .prefault('20'),
    // CRM-035: write rate limit per user on /v1/workspaces/** (POST/PUT/PATCH/DELETE): WRITE_RATE_LIMIT per window.
    WRITE_RATE_LIMIT: intEnv(1, 100_000, 120),
    WRITE_RATE_WINDOW_SECONDS: intEnv(1, 3600, 60),
    // CRM-047: where the throttler counters live. `memory` = per instance (tests, a single instance); `redis` = shared by every
    // instance, on REDIS_URL (keys `<QUEUE_PREFIX>:ratelimit:*`). A Redis command slower than RATE_LIMIT_REDIS_TIMEOUT_MS counts
    // as "storage unavailable" (fail-open for writes/refresh/logout, 503 for login, register and password reset).
    RATE_LIMIT_STORAGE: z.enum(['memory', 'redis']).prefault('memory'),
    RATE_LIMIT_REDIS_TIMEOUT_MS: intEnv(50, 5000, 250),
    // CRM-035: most ACTIVE (not deleted) records per workspace.
    QUOTA_COMPANIES: intEnv(1, 1_000_000, 10_000),
    QUOTA_CONTACTS: intEnv(1, 1_000_000, 50_000),
    QUOTA_DEALS: intEnv(1, 1_000_000, 50_000),
    QUOTA_TASKS: intEnv(1, 1_000_000, 50_000),
    // CRM-028: cleanup of old revoked/expired sessions (their refresh tokens go with them).
    SESSION_CLEANUP_ENABLED: z.enum(['true', 'false']).transform((v) => v === 'true').prefault('true'),
    SESSION_CLEANUP_INTERVAL_MINUTES: intEnv(1, 1440, 60),
    SESSION_RETENTION_DAYS: intEnv(1, 3650, 30),
    // CRM-024: Redis + BullMQ (ADR 0011). Keys are `<QUEUE_PREFIX>:<queue>:*`.
    REDIS_URL: redisUrl,
    QUEUE_PREFIX: z
      .string()
      .regex(/^[a-z0-9-]{1,32}$/, 'must be 1-32 characters: a-z, 0-9, -')
      .prefault('crm'),
    // The worker runs in this process unless disabled (D8); the producer always works.
    QUEUE_WORKER_ENABLED: z.enum(['true', 'false']).transform((v) => v === 'true').prefault('true'),
    QUEUE_ENQUEUE_TIMEOUT_MS: intEnv(100, 10_000, 2000),
    EMAIL_JOB_ATTEMPTS: intEnv(1, 20, 5),
    EMAIL_JOB_BACKOFF_MS: intEnv(10, 600_000, 5000),
    // CRM-024: outgoing email over SMTP (Mailpit locally and in CI).
    SMTP_HOST: z.string().min(1, 'must not be empty').max(255).prefault('localhost'),
    SMTP_PORT: intEnv(1, 65_535, 1025),
    SMTP_SECURE: z.enum(['true', 'false']).transform((v) => v === 'true').prefault('false'),
    SMTP_USER: z.string().min(1, 'must not be empty').max(255).optional(),
    SMTP_PASS: z.string().min(1, 'must not be empty').max(255).optional(),
    MAIL_FROM: z.string().min(1, 'must not be empty').max(200, 'must be at most 200 characters').prefault('CRM <no-reply@crm.local>'),
    // The reset link is `${PASSWORD_RESET_URL}#token=<token>` (D11); https only in production.
    PASSWORD_RESET_URL: resetUrl.prefault('http://localhost:5173/reset-password'),
    // Optional dedicated secret for the reset token keys; without it they derive from JWT_REFRESH_SECRET (ADR 0011).
    PASSWORD_RESET_SECRET: z.string().min(32, 'must be at least 32 characters').optional(),
    PASSWORD_RESET_TTL: duration(300, 7200).prefault('30m'),
    // CRM-008: attachment storage (ADR 0012). AWS credentials are NOT here: the AWS SDK default chain reads them.
    STORAGE_DRIVER: z.enum(['local', 's3']).prefault('local'),
    STORAGE_LOCAL_DIR: z.string().min(1, 'must not be empty').max(500).prefault('./storage/attachments'),
    S3_BUCKET: z.string().min(1, 'must not be empty').max(255).optional(),
    S3_REGION: z.string().min(1, 'must not be empty').max(64).optional(),
    S3_ENDPOINT: z.url({ protocol: /^https?$/, hostname: /^.+$/, error: 'must be an http:// or https:// URL' }).optional(),
    S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).transform((v) => v === 'true').prefault('false'),
    ATTACHMENT_MAX_BYTES: intEnv(1, 26_214_400, 10_485_760),
    // Uploads being READ at the same time (they are buffered in memory): per user -> 429, per instance -> 503.
    ATTACHMENT_UPLOADS_PER_USER: intEnv(1, 100, 2),
    ATTACHMENT_UPLOADS_PER_INSTANCE: intEnv(1, 1000, 8),
    QUOTA_ATTACHMENTS: intEnv(1, 1_000_000, 10_000),
    QUOTA_ATTACHMENT_BYTES: intEnv(1_048_576, 1_099_511_627_776, 1_073_741_824),
    // CRM-043: bytes of all attachments (deleted ones included until purged) in the workspaces whose owner account is the same.
    QUOTA_OWNER_ATTACHMENT_BYTES: intEnv(1_048_576, 1_099_511_627_776, 5_368_709_120),
    // CRM-042 (temporary policy, CRM-044): the trash is purged for good after this many days; orphan objects older than the minimum age are swept.
    ATTACHMENT_TRASH_RETENTION_DAYS: intEnv(1, 3650, 30),
    ATTACHMENT_ORPHAN_MIN_AGE_HOURS: intEnv(1, 720, 24),
    // The orphan sweep is a SEPARATE deletion path (the user approved only the trash purge): off by default = dry-run (counts, logs);
    // a run that finds more than MAX_PER_RUN candidates, or more than 10% of the old objects it scanned, deletes nothing.
    ATTACHMENT_ORPHAN_SWEEP_ENABLED: z.enum(['true', 'false']).transform((v) => v === 'true').prefault('false'),
    ATTACHMENT_ORPHAN_SWEEP_MAX_PER_RUN: intEnv(1, 100_000, 100),
    ATTACHMENT_PURGE_BATCH_SIZE: intEnv(1, 1000, 100),
    // CRM-046 (ADR 0014): idempotency keys of the create routes and the audit log.
    IDEMPOTENCY_TTL_HOURS: intEnv(1, 168, 24),
    IDEMPOTENCY_LEASE_SECONDS: intEnv(10, 300, 30),
    IDEMPOTENCY_CLEANUP_INTERVAL_MINUTES: intEnv(1, 1440, 60),
    AUDIT_RETENTION_DAYS: intEnv(30, 3650, 365),
    AUDIT_RETENTION_INTERVAL_MINUTES: intEnv(1, 10_080, 1440),
    // BullMQ job schedulers (ADR 0011); need QUEUE_WORKER_ENABLED too, and never run when NODE_ENV=test.
    ATTACHMENT_PURGE_ENABLED: z.enum(['true', 'false']).transform((v) => v === 'true').prefault('true'),
    ATTACHMENT_PURGE_INTERVAL_MINUTES: intEnv(1, 10_080, 60),
    ATTACHMENT_SWEEP_INTERVAL_MINUTES: intEnv(1, 10_080, 360),
  })
  .superRefine((env, ctx) => {
    if (env.JWT_ACCESS_TTL >= env.JWT_REFRESH_TTL) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_ACCESS_TTL'],
        message: 'must be shorter than JWT_REFRESH_TTL',
      });
    }
    if ((env.SMTP_USER === undefined) !== (env.SMTP_PASS === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: [env.SMTP_USER === undefined ? 'SMTP_USER' : 'SMTP_PASS'],
        message: 'SMTP_USER and SMTP_PASS must be set together',
      });
    }
    if (env.NODE_ENV === 'production' && !env.PASSWORD_RESET_URL.startsWith('https://')) {
      ctx.addIssue({ code: 'custom', path: ['PASSWORD_RESET_URL'], message: 'must be an https:// URL in production' });
    }
    if (env.NODE_ENV === 'production') {
      for (const key of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'PASSWORD_RESET_SECRET', 'SMTP_PASS'] as const) {
        const value = env[key];
        if (value === undefined) continue;
        if (PLACEHOLDER_SECRET.test(value)) {
          ctx.addIssue({ code: 'custom', path: [key], message: 'must not be a placeholder value in production' });
        } else if (key !== 'SMTP_PASS' && new Set(value).size < MIN_DISTINCT_SECRET_CHARS) {
          ctx.addIssue({ code: 'custom', path: [key], message: `must contain at least ${MIN_DISTINCT_SECRET_CHARS} distinct characters in production` });
        }
      }
      if (env.CORS_ORIGIN.split(',').some((origin) => !origin.trim().startsWith('https://'))) {
        ctx.addIssue({ code: 'custom', path: ['CORS_ORIGIN'], message: 'every origin must be an https:// origin in production' });
      }
    }
    if (env.STORAGE_DRIVER === 's3') {
      for (const key of ['S3_BUCKET', 'S3_REGION'] as const) {
        if (env[key] === undefined) ctx.addIssue({ code: 'custom', path: [key], message: 'is required when STORAGE_DRIVER=s3' });
      }
    }
    if (env.NODE_ENV === 'production') {
      if (env.STORAGE_DRIVER === 'local' && !isAbsolute(env.STORAGE_LOCAL_DIR)) {
        ctx.addIssue({ code: 'custom', path: ['STORAGE_LOCAL_DIR'], message: 'must be an absolute path in production' });
      }
      if (env.S3_ENDPOINT !== undefined && !env.S3_ENDPOINT.startsWith('https://')) {
        ctx.addIssue({ code: 'custom', path: ['S3_ENDPOINT'], message: 'must be an https:// URL in production' });
      }
    }
    if (env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_REFRESH_SECRET'],
        message: 'must differ from JWT_ACCESS_SECRET',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  return result.data;
}
