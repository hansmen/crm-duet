import { existsSync } from 'node:fs';

/** Same lookup as ConfigModule and prisma.config.ts; variables already set in the environment win. */
export function loadEnvFiles(): void {
  for (const file of ['.env', '../../.env']) {
    if (existsSync(file)) process.loadEnvFile(file);
  }
}
