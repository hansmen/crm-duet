import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export interface CliResult {
  status: number;
  stdout: string;
  stderr: string;
}

/** Runs a Node CLI entry point with the current Node binary (cross-platform, no shell). */
function runNode(entry: string, args: string[], env: NodeJS.ProcessEnv): CliResult {
  try {
    const stdout = execFileSync(process.execPath, [entry, ...args], { env, encoding: 'utf8', stdio: 'pipe' });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    const e = err as { status?: number | null; stdout?: string; stderr?: string };
    return { status: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

/** `prisma <args>` from apps/api (the working directory of the test run). */
export function runPrismaCli(args: string[], env: NodeJS.ProcessEnv = process.env): CliResult {
  return runNode(require.resolve('prisma/build/index.js'), args, env);
}

/** `tsx <script>` — how `prisma db seed` runs prisma/seed.ts. */
export function runTsx(script: string, env: NodeJS.ProcessEnv = process.env): CliResult {
  return runNode(require.resolve('tsx/cli'), [script], env);
}

/** Applies all migrations to the guarded test database; idempotent. */
export function migrateTestDatabase(env: NodeJS.ProcessEnv = process.env): CliResult {
  return runPrismaCli(['migrate', 'deploy', '--config', 'prisma.test.config.ts'], env);
}
