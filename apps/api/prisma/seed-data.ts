import { normalizeEmail } from '../src/common/normalize-email.js';
import type { MembershipRole, PrismaClient } from '../src/generated/prisma/client.js';
import { insertDefaultPipelines } from '../src/pipelines/default-pipeline.js';

// Deterministic seed (BR11): fixed primary keys, so tests and manual checks can refer to these records.
// The .test TLD is reserved (RFC 2606). No passwords: passwordHash is always null (BR10).

export const WS_ACME = '10000000-0000-4000-8000-000000000001';
export const WS_GLOBEX = '10000000-0000-4000-8000-000000000002';

export const USER_ALICE = '20000000-0000-4000-8000-000000000001';
export const USER_BOB = '20000000-0000-4000-8000-000000000002';
export const USER_CAROL = '20000000-0000-4000-8000-000000000003';
export const USER_DAVE = '20000000-0000-4000-8000-000000000004';
export const USER_ERIN = '20000000-0000-4000-8000-000000000005';

export const SEED_WORKSPACES = [
  { id: WS_ACME, name: 'Acme Sales' },
  { id: WS_GLOBEX, name: 'Globex Partners' },
] as const;

export const SEED_USERS = [
  { id: USER_ALICE, email: 'alice@acme.test' },
  { id: USER_BOB, email: 'bob@acme.test' },
  { id: USER_CAROL, email: 'carol@acme.test' },
  { id: USER_DAVE, email: 'dave@globex.test' },
  { id: USER_ERIN, email: 'erin@example.test' },
] as const;

export const SEED_MEMBERSHIPS: ReadonlyArray<{
  id: string;
  workspaceId: string;
  userId: string;
  role: MembershipRole;
}> = [
  { id: '30000000-0000-4000-8000-000000000001', workspaceId: WS_ACME, userId: USER_ALICE, role: 'owner' },
  { id: '30000000-0000-4000-8000-000000000002', workspaceId: WS_ACME, userId: USER_BOB, role: 'admin' },
  { id: '30000000-0000-4000-8000-000000000003', workspaceId: WS_ACME, userId: USER_CAROL, role: 'member' },
  { id: '30000000-0000-4000-8000-000000000004', workspaceId: WS_ACME, userId: USER_ERIN, role: 'member' },
  { id: '30000000-0000-4000-8000-000000000005', workspaceId: WS_GLOBEX, userId: USER_DAVE, role: 'owner' },
  { id: '30000000-0000-4000-8000-000000000006', workspaceId: WS_GLOBEX, userId: USER_ERIN, role: 'admin' },
];

const SEED_ENVIRONMENTS: readonly string[] = ['development', 'test'];
const LOCAL_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]'];

function isLocalDatabase(databaseUrl: string | undefined): boolean {
  if (!databaseUrl) return false;
  try {
    const url = new URL(databaseUrl);
    // pg-connection-string lets ?host=/?hostaddr= override the authority host (Cloud SQL / unix-socket
    // URLs), and a socket: scheme takes the host from the path, so only plain postgres URLs count.
    if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') return false;
    for (const key of url.searchParams.keys()) {
      if (['host', 'hostaddr'].includes(key.toLowerCase())) return false;
    }
    return LOCAL_HOSTS.includes(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Seeding is an allowlist. Allowed: an explicit ALLOW_SEED=1 override, or NODE_ENV=development|test
 * together with a DATABASE_URL pointing at localhost/127.0.0.1/::1 (a stray NODE_ENV from `.env` must not
 * let a shell-provided remote DATABASE_URL be seeded). Unset/unknown NODE_ENV and a missing or
 * unparsable DATABASE_URL are refused. The message never includes connection strings.
 */
export function assertSeedAllowed(env: Record<string, string | undefined>): void {
  if (env['ALLOW_SEED'] === '1') return;
  const nodeEnv = env['NODE_ENV'];
  const envAllowed = nodeEnv !== undefined && SEED_ENVIRONMENTS.includes(nodeEnv);
  if (envAllowed && isLocalDatabase(env['DATABASE_URL'])) return;
  const shown = nodeEnv === undefined || nodeEnv === '' ? '(unset)' : JSON.stringify(nodeEnv);
  throw new Error(
    envAllowed
      ? `Refusing to seed: the database host is not local (localhost, 127.0.0.1, ::1); set ALLOW_SEED=1 to override`
      : `Refusing to seed: NODE_ENV=${shown} is not allowed (use development or test, or set ALLOW_SEED=1)`,
  );
}

/**
 * Brings the seed records to their canonical state in one transaction: creates missing ones,
 * restores changed ones, never deletes anything (records outside the seed are left alone).
 */
export async function runSeed(prisma: PrismaClient): Promise<void> {
  await prisma.$transaction(async (tx) => {
    for (const { id, name } of SEED_WORKSPACES) {
      await tx.workspace.upsert({ where: { id }, create: { id, name }, update: { name } });
    }
    for (const { id, email } of SEED_USERS) {
      const normalized = normalizeEmail(email);
      await tx.user.upsert({
        where: { id },
        create: { id, email: normalized, passwordHash: null },
        update: { email: normalized, passwordHash: null },
      });
    }
    for (const { id, workspaceId, userId, role } of SEED_MEMBERSHIPS) {
      await tx.membership.upsert({
        where: { workspaceId_userId: { workspaceId, userId } },
        create: { id, workspaceId, userId, role },
        update: { role },
      });
    }
    // Default "Sales" pipeline for seed workspaces that have none (ADR 0009); idempotent, same SQL shape as the backfill.
    await insertDefaultPipelines(tx, SEED_WORKSPACES.map((w) => w.id));
  });
}
