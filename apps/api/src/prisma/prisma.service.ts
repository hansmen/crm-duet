import { Injectable, OnModuleDestroy } from '@nestjs/common';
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
} as const;

/**
 * Data access layer. Connects lazily on the first query (no $connect() at startup),
 * so the API starts without a database and /ready reports it; the pool closes on shutdown.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(config: ConfigService<Env, true>) {
    super({
      adapter: new PrismaPg({
        connectionString: config.get('DATABASE_URL', { infer: true }),
        ...POOL_OPTIONS,
      }),
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
