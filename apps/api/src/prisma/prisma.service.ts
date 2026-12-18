import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Env } from '../config/env.schema.js';
import { PrismaClient } from '../generated/prisma/client.js';

/**
 * Pool limits. Without them a connection that is already open but silently dead (network black hole,
 * failover) can hold a query for minutes (TCP retransmit timeouts). Constants, not env: they are
 * safety bounds, not deployment configuration.
 */
export const POOL_OPTIONS = {
  // Without it pg waits for a connection forever when the host does not answer.
  connectionTimeoutMillis: 5_000,
  // Server-side limit: PostgreSQL cancels a statement running longer than this.
  statement_timeout: 10_000,
  // Client-side limit (covers a dead socket where the server never answers); above statement_timeout.
  query_timeout: 15_000,
  // TCP keep-alive probes detect dead peers on idle pooled connections.
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
  // Server-side: PostgreSQL ends a session that sits "idle in transaction" this long (a client that died
  // mid-transaction), releasing its locks; above query_timeout so it never preempts a slow-but-live query.
  idle_in_transaction_session_timeout: 20_000,
} as const;

/**
 * Data access layer.
 *
 * NO INTERACTIVE TRANSACTIONS (CRM-027): an interactive transaction (a callback passed to `$transaction`) is forbidden; use the batch form
 * `$transaction([stmt, stmt], opts)`, which runs on one connection in one round trip. An interactive transaction holds
 * a pooled connection across awaits, and when `query_timeout` fires the client side gives up while the connection can
 * stay checked out / in a half-open transaction. Guarded by test/unit/no-interactive-transaction.spec.ts.
 * Need read-then-write? Take an advisory lock inside the batch (ADR 0008).
 * Connects lazily on the first query (no $connect() at startup),
 * so the API starts without a database and /ready reports it; the pool closes on shutdown.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnApplicationShutdown {
  constructor(config: ConfigService<Env, true>) {
    super({
      adapter: new PrismaPg({
        connectionString: config.get('DATABASE_URL', { infer: true }),
        ...POOL_OPTIONS,
      }),
      // Error messages without the code frame, so query arguments (e.g. password hashes) never reach the logs.
      errorFormat: 'minimal',
    });
  }

  /**
   * `onApplicationShutdown`, not `onModuleDestroy`: it runs after every module's destroy hook, so the queue worker
   * (which finishes its active job through Prisma) is closed before the pool (CRM-024).
   */
  async onApplicationShutdown(): Promise<void> {
    await this.$disconnect();
  }
}
