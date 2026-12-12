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

/**
 * Environment variables the API needs, validated once at startup.
 * If anything is missing or malformed the process exits immediately
 * with a readable message instead of failing later at runtime.
 */
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // Comma-separated list of allowed browser origins, e.g. "http://localhost:5173,https://app.example.com"
  CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),
  DATABASE_URL: postgresUrl,
  JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'must be at least 32 characters'),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('30d'),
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
  if (result.data.NODE_ENV === 'production' && /replace_me/.test(result.data.JWT_ACCESS_SECRET + result.data.JWT_REFRESH_SECRET)) {
    throw new Error('Invalid environment configuration: JWT secrets still contain placeholder values');
  }
  return result.data;
}
