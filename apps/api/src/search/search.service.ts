import { Injectable } from '@nestjs/common';
import type { Page } from '../common/pagination.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { WorkspaceContext } from '../workspaces/workspace-context.js';
import { buildTsQuery } from './search-query.js';
import type { SearchItem, SearchQuery, SearchType } from './search.schemas.js';

interface HitRow {
  type: SearchType;
  id: string;
  title: string;
  subtitle: string | null;
  total: bigint;
}

/**
 * One branch of the `hits` union per enabled type. Every branch filters by `workspace_id` and `deleted_at IS NULL`, so
 * tenant isolation and the trash are decided in the same statement as the match (`search_vector` is maintained by a
 * trigger, so a write is searchable at once). Constant fragments only; the values are bound parameters.
 */
function branch(type: SearchType, ws: string): Prisma.Sql {
  switch (type) {
    case 'contact':
      return Prisma.sql`SELECT 'contact' AS type, c.id, c.updated_at, ts_rank(c.search_vector, q.query) AS rank,
          trim(c.first_name || ' ' || coalesce(c.last_name, '')) AS title, c.email::text AS subtitle
        FROM contacts c, q WHERE c.workspace_id = ${ws}::uuid AND c.deleted_at IS NULL AND c.search_vector @@ q.query`;
    case 'company':
      return Prisma.sql`SELECT 'company' AS type, co.id, co.updated_at, ts_rank(co.search_vector, q.query) AS rank,
          co.name AS title, co.website AS subtitle
        FROM companies co, q WHERE co.workspace_id = ${ws}::uuid AND co.deleted_at IS NULL AND co.search_vector @@ q.query`;
    case 'deal':
      return Prisma.sql`SELECT 'deal' AS type, d.id, d.updated_at, ts_rank(d.search_vector, q.query) AS rank,
          d.title AS title, NULL::text AS subtitle
        FROM deals d, q WHERE d.workspace_id = ${ws}::uuid AND d.deleted_at IS NULL AND d.search_vector @@ q.query`;
  }
}

/**
 * Full-text search over contacts, companies and deals of a workspace (CRM-045, ADR 0013): one `UNION ALL` statement, ranked by
 * `ts_rank`, offset-paginated (ADR 0005). No interactive transaction, no lock; read-only.
 */
@Injectable()
export class SearchService {
  constructor(private readonly prisma: PrismaService) {}

  async search(ctx: WorkspaceContext, q: SearchQuery): Promise<Page<SearchItem>> {
    // The schema already rejected a `q` without a usable term; this is the same pure function on the same text.
    const tsquery = buildTsQuery(q.q);
    if (tsquery === null) throw new Error('unreachable: q was validated');
    const types = q.types ?? ['contact', 'company', 'deal'];
    const hits = Prisma.sql`WITH q AS (SELECT to_tsquery('simple', ${tsquery}) AS query),
      hits AS (${Prisma.join(
        types.map((t) => branch(t, ctx.workspaceId)),
        ' UNION ALL ',
      )})`;
    const rows = await this.prisma.$queryRaw<HitRow[]>`${hits}
      SELECT type, id, title, subtitle, count(*) OVER () AS total FROM hits
      ORDER BY rank DESC, updated_at DESC, type, id LIMIT ${q.limit} OFFSET ${q.offset}`;
    let total = rows[0] === undefined ? 0 : Number(rows[0].total);
    if (rows.length === 0 && q.offset > 0) {
      // A page past the end carries no window total; ask for the real one.
      const [row] = await this.prisma.$queryRaw<{ total: bigint }[]>`${hits} SELECT count(*) AS total FROM hits`;
      total = Number(row?.total ?? 0);
    }
    return {
      items: rows.map(({ type, id, title, subtitle }) => ({ type, id, title, subtitle })),
      total,
      limit: q.limit,
      offset: q.offset,
    };
  }
}
