import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { errorLabel } from '../queue/queue.service.js';
import { CLEANUP_BATCH_SIZE, CLEANUP_MAX_BATCHES, type IdempotencyClaim } from './idempotency.constants.js';

export interface KeyScope {
  workspaceId: string;
  userId: string;
  routeId: string;
  key: string;
}

interface ExistingRow {
  id: string;
  requestHash: string;
  state: 'pending' | 'completed';
  resourceId: string | null;
  responseStatus: number | null;
  responseBody: unknown;
}

export type ClaimOutcome =
  | { kind: 'claimed'; claim: IdempotencyClaim }
  | { kind: 'mismatch' }
  | { kind: 'in-progress' }
  | { kind: 'replay'; resourceId: string | null; status: number | null; body: unknown };

/**
 * Idempotency keys of the create routes (CRM-046, ADR 0014). Every statement is one round trip on the database clock.
 * The "completed" mark is NOT written here: it is `crm_idempotency_commit`, appended to the business batch.
 */
@Injectable()
export class IdempotencyService {
  private readonly logger = new Logger(IdempotencyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Claims the key in ONE statement: a fresh row, or the takeover of an expired key / of a pending one whose lease ran
   * out (same body only). A row back = this request owns the key. Otherwise the existing row decides the answer.
   */
  async claim(scope: KeyScope, hash: string): Promise<ClaimOutcome> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const claimed = await this.tryClaim(scope, hash);
      if (claimed) return { kind: 'claimed', claim: claimed };
      const row = await this.find(scope);
      if (!row) continue; // released meanwhile: claim again once
      if (row.requestHash !== hash) return { kind: 'mismatch' };
      if (row.state === 'completed') return { kind: 'replay', resourceId: row.resourceId, status: row.responseStatus, body: row.responseBody };
      return { kind: 'in-progress' };
    }
    return { kind: 'in-progress' };
  }

  private async tryClaim(s: KeyScope, hash: string): Promise<IdempotencyClaim | null> {
    const ttlHours = this.config.get('IDEMPOTENCY_TTL_HOURS', { infer: true });
    const leaseSeconds = this.config.get('IDEMPOTENCY_LEASE_SECONDS', { infer: true });
    const rows = await this.prisma.$queryRaw<{ id: string; token: string }[]>`
      INSERT INTO idempotency_keys (workspace_id, user_id, route_id, key, request_hash, state, lease_token, locked_until, created_at, expires_at)
      VALUES (${s.workspaceId}::uuid, ${s.userId}::uuid, ${s.routeId}::text, ${s.key}::text, ${hash}::text, 'pending', gen_random_uuid(),
              now() + make_interval(secs => ${leaseSeconds}::int), now(), now() + make_interval(hours => ${ttlHours}::int))
      ON CONFLICT (workspace_id, user_id, route_id, key) DO UPDATE SET
        request_hash = EXCLUDED.request_hash, state = 'pending', lease_token = EXCLUDED.lease_token,
        locked_until = EXCLUDED.locked_until, created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at,
        resource_id = NULL, response_status = NULL, response_body = NULL
      WHERE idempotency_keys.expires_at < now()
         OR (idempotency_keys.state = 'pending' AND idempotency_keys.locked_until < now() AND idempotency_keys.request_hash = EXCLUDED.request_hash)
      RETURNING id, lease_token AS token`;
    return rows[0] ?? null;
  }

  private async find(s: KeyScope): Promise<ExistingRow | null> {
    const rows = await this.prisma.$queryRaw<ExistingRow[]>`
      SELECT id, request_hash AS "requestHash", state, resource_id AS "resourceId", response_status AS "responseStatus",
             response_body AS "responseBody"
      FROM idempotency_keys
      WHERE workspace_id = ${s.workspaceId}::uuid AND user_id = ${s.userId}::uuid AND route_id = ${s.routeId}::text AND key = ${s.key}::text`;
    return rows[0] ?? null;
  }

  /** Stores the answer of a completed key. Best effort: without it a replay answers with the current view of the resource. */
  async snapshot(claim: IdempotencyClaim, status: number, body: unknown): Promise<void> {
    try {
      await this.prisma.$executeRaw`
        UPDATE idempotency_keys SET response_status = ${status}::int, response_body = ${JSON.stringify(body ?? null)}::jsonb
        WHERE id = ${claim.id}::uuid AND lease_token = ${claim.token}::uuid AND state = 'completed'`;
    } catch (err) {
      this.logger.warn(`Could not store the response of an idempotency key: ${errorLabel(err)}`);
    }
  }

  /** The request failed: the key is free again (only while it is still ours and pending). Best effort: the lease expires anyway. */
  async release(claim: IdempotencyClaim): Promise<void> {
    try {
      await this.prisma.$executeRaw`
        DELETE FROM idempotency_keys WHERE id = ${claim.id}::uuid AND lease_token = ${claim.token}::uuid AND state = 'pending'`;
    } catch (err) {
      this.logger.warn(`Could not release an idempotency key: ${errorLabel(err)}`);
    }
  }

  /** Deletes expired keys in batches (at most CLEANUP_MAX_BATCHES per run); returns how many. */
  async cleanupExpired(batchSize: number = CLEANUP_BATCH_SIZE): Promise<number> {
    let total = 0;
    for (let i = 0; i < CLEANUP_MAX_BATCHES; i++) {
      const n = await this.prisma.$executeRaw`
        DELETE FROM idempotency_keys WHERE id IN (SELECT id FROM idempotency_keys WHERE expires_at < now() LIMIT ${batchSize}::int)`;
      total += n;
      if (n < batchSize) break;
    }
    if (total > 0) this.logger.log(`Idempotency cleanup: ${total} expired keys removed`);
    return total;
  }
}
