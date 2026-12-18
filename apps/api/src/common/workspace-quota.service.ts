import { ConflictException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type QuotaResource = 'companies' | 'contacts' | 'deals' | 'tasks';

const KEYS = {
  companies: 'QUOTA_COMPANIES',
  contacts: 'QUOTA_CONTACTS',
  deals: 'QUOTA_DEALS',
  tasks: 'QUOTA_TASKS',
} as const satisfies Record<QuotaResource, keyof Env>;

/**
 * CRM-035: most ACTIVE records per workspace. Check-then-insert, no lock (hot path): concurrent creates can overshoot
 * by the number of requests in flight, which the per-user write rate limit bounds. It protects storage, not billing.
 * Pipelines have their own race-free limit (MAX_ACTIVE_PIPELINES, ADR 0008).
 */
@Injectable()
export class WorkspaceQuotaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** 409 when the workspace already holds `limit` active records of `resource`. */
  async assertRoom(workspaceId: string, resource: QuotaResource): Promise<void> {
    const limit = this.config.get(KEYS[resource], { infer: true });
    const where = { workspaceId, deletedAt: null };
    const count =
      resource === 'companies'
        ? await this.prisma.company.count({ where })
        : resource === 'contacts'
          ? await this.prisma.contact.count({ where })
          : resource === 'deals'
            ? await this.prisma.deal.count({ where })
            : await this.prisma.task.count({ where });
    if (count >= limit) throw new ConflictException(`Workspace limit reached: at most ${limit} ${resource}`);
  }
}
