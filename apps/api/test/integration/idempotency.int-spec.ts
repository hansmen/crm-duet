import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { auditedTransaction } from '../../src/audit/audited-transaction.js';
import { isIdempotencyLeaseLost } from '../../src/common/prisma-errors.js';
import type { Env } from '../../src/config/env.schema.js';
import { IdempotencyService, type KeyScope } from '../../src/idempotency/idempotency.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { caught, createTestPrisma, resetDatabase } from '../support/db.js';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

/** CRM-046 AC7, AC9, AC10, AC12, AC15 (service level): the claim, the lease, the commit function and the cleanup against PostgreSQL. */
describe('idempotency keys (CRM-046)', () => {
  let prisma: PrismaService;
  let keys: IdempotencyService;
  let scope: KeyScope;

  beforeAll(() => {
    prisma = createTestPrisma();
    keys = new IdempotencyService(prisma, new ConfigService<Env, true>({ IDEMPOTENCY_TTL_HOURS: 24, IDEMPOTENCY_LEASE_SECONDS: 30 }));
  });
  afterAll(async () => {
    await prisma.onApplicationShutdown();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    const workspaceId = (await prisma.workspace.create({ data: { name: 'W' } })).id;
    const userId = (await prisma.user.create({ data: { email: `u-${randomUUID()}@x.test` } })).id;
    scope = { workspaceId, userId, routeId: 'companies.create', key: 'k-1' };
  });

  const row = async () =>
    (await prisma.$queryRaw<{ id: string; state: string; leaseToken: string; resourceId: string | null; locked: boolean; expired: boolean }[]>`
      SELECT id, state, lease_token AS "leaseToken", resource_id AS "resourceId", locked_until < now() AS locked, expires_at < now() AS expired
      FROM idempotency_keys WHERE workspace_id = ${scope.workspaceId}::uuid`)[0]!;
  const age = (what: 'lease' | 'expiry') =>
    what === 'lease'
      ? prisma.$executeRaw`UPDATE idempotency_keys SET locked_until = now() - interval '1 second'`
      : prisma.$executeRaw`UPDATE idempotency_keys SET expires_at = now() - interval '1 second'`;
  const claimed = async (hash = HASH_A) => {
    const out = await keys.claim(scope, hash);
    if (out.kind !== 'claimed') throw new Error(`not claimed: ${out.kind}`);
    return out.claim;
  };
  /** The business batch of a create with its commit, as the services build it. */
  const create = (claim: { id: string; token: string }, name = 'Acme') => {
    const id = randomUUID();
    return { id, run: () => auditedTransaction(prisma, scope.userId, [prisma.company.create({ data: { id, workspaceId: scope.workspaceId, name } })], { idempotency: { claim, entity: 'company', resourceId: id } }) };
  };

  it('the first claim owns the key; the same body meanwhile is "in progress", another body is a mismatch', async () => {
    await claimed();
    await expect(keys.claim(scope, HASH_A)).resolves.toEqual({ kind: 'in-progress' });
    await expect(keys.claim(scope, HASH_B)).resolves.toEqual({ kind: 'mismatch' });
  });

  it('a commit in the business batch completes the key atomically; the next claim is a replay (with the snapshot when it was stored)', async () => {
    const claim = await claimed();
    const c = create(claim);
    await c.run();
    expect(await row()).toMatchObject({ state: 'completed', resourceId: c.id });
    await expect(keys.claim(scope, HASH_A)).resolves.toEqual({ kind: 'replay', resourceId: c.id, status: null, body: null });
    await keys.snapshot(claim, 201, { id: c.id, name: 'Acme' });
    await expect(keys.claim(scope, HASH_A)).resolves.toEqual({ kind: 'replay', resourceId: c.id, status: 201, body: { id: c.id, name: 'Acme' } });
    await expect(keys.claim(scope, HASH_B)).resolves.toEqual({ kind: 'mismatch' });
  });

  it('AC7 an expired key is a new key (even a completed one, even with another body)', async () => {
    const first = await claimed();
    await create(first).run();
    await age('expiry');
    const second = await claimed(HASH_B);
    expect(second.token).not.toBe(first.token);
    expect(await row()).toMatchObject({ state: 'pending', resourceId: null });
  });

  it('AC9 a pending key whose lease ran out is taken over by the same body; another body is a mismatch', async () => {
    const first = await claimed();
    await age('lease');
    await expect(keys.claim(scope, HASH_B)).resolves.toEqual({ kind: 'mismatch' });
    const second = await claimed();
    expect(second.id).toBe(first.id);
    expect(second.token).not.toBe(first.token);
  });

  it('AC10 the lease was taken over: the late batch raises CR409, rolls back (no company, no event) and the new owner commits once', async () => {
    const first = await claimed();
    await age('lease');
    const second = await claimed();
    const late = create(first);
    const err = await caught(late.run);
    expect(isIdempotencyLeaseLost(err)).toBe(true);
    expect(await prisma.company.count()).toBe(0);
    expect(await prisma.auditEvent.count()).toBe(0);
    const winner = create(second);
    await winner.run();
    expect(await prisma.company.findMany({ select: { id: true } })).toEqual([{ id: winner.id }]);
    expect(await row()).toMatchObject({ state: 'completed', resourceId: winner.id });
  });

  it('AC10 a released key cannot be committed either (no pending row with the token)', async () => {
    const claim = await claimed();
    await keys.release(claim);
    expect(isIdempotencyLeaseLost(await caught(create(claim).run))).toBe(true);
    expect(await prisma.company.count()).toBe(0);
  });

  it('AC12 a gated create that inserted nothing does not complete the key; release frees it', async () => {
    const claim = await claimed();
    await auditedTransaction(prisma, scope.userId, [prisma.$executeRaw`SELECT 1`], { idempotency: { claim, entity: 'company', resourceId: randomUUID() } });
    expect(await row()).toMatchObject({ state: 'pending', resourceId: null });
    await keys.release(claim);
    expect(await prisma.idempotencyKey.count()).toBe(0);
    const again = await claimed();
    expect(again.token).not.toBe(claim.token);
  });

  it('release removes only a pending key of the same lease; a completed key stays', async () => {
    const claim = await claimed();
    await keys.release({ id: claim.id, token: randomUUID() });
    expect(await prisma.idempotencyKey.count()).toBe(1);
    await create(claim).run();
    await keys.release(claim);
    expect(await row()).toMatchObject({ state: 'completed' });
  });

  it('AC4 ten parallel claims of one key: exactly one owns it, the others see it in progress; one row', async () => {
    const outcomes = await Promise.all(Array.from({ length: 10 }, () => keys.claim(scope, HASH_A)));
    expect(outcomes.filter((o) => o.kind === 'claimed')).toHaveLength(1);
    expect(outcomes.filter((o) => o.kind === 'in-progress')).toHaveLength(9);
    expect(await prisma.idempotencyKey.count()).toBe(1);
  });

  it('AC6 the scope is (workspace, user, route, key): another user, workspace or route is independent', async () => {
    await claimed();
    const other = { ...scope, userId: (await prisma.user.create({ data: { email: `o-${randomUUID()}@x.test` } })).id };
    const otherWs = { ...scope, workspaceId: (await prisma.workspace.create({ data: { name: 'W2' } })).id };
    for (const s of [other, otherWs, { ...scope, routeId: 'contacts.create' }]) expect((await keys.claim(s, HASH_B)).kind).toBe('claimed');
    expect(await prisma.idempotencyKey.count()).toBe(4);
  });

  it('AC15 cleanup deletes only expired rows, in batches; live keys stay', async () => {
    for (let i = 0; i < 5; i++) await keys.claim({ ...scope, key: `old-${i}` }, HASH_A);
    await keys.claim({ ...scope, key: 'live' }, HASH_A);
    await prisma.$executeRaw`UPDATE idempotency_keys SET expires_at = now() - interval '1 minute' WHERE key LIKE 'old-%'`;
    await expect(keys.cleanupExpired(2)).resolves.toBe(5);
    expect((await prisma.idempotencyKey.findMany({ select: { key: true } })).map((k) => k.key)).toEqual(['live']);
    await expect(keys.cleanupExpired(2)).resolves.toBe(0);
  });

  it('the CHECK constraints: an unknown state is refused; commit of an unknown entity is refused', async () => {
    const claim = await claimed();
    await expect(prisma.$executeRaw`UPDATE idempotency_keys SET state = 'done'`).rejects.toThrow();
    await expect(prisma.$executeRaw`SELECT crm_idempotency_commit(${claim.id}::uuid, ${claim.token}::uuid, 'unknown', ${randomUUID()}::uuid)`).rejects.toThrow();
  });
});
