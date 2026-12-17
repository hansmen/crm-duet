import { randomUUID } from 'node:crypto';
import { feedSql, type FeedTarget } from './activity-statements.js';

const WS = randomUUID();
const ID = randomUUID();
const text = (target: FeedTarget, state: 'active' | 'deleted' = 'active') => feedSql(WS, target, ID, state, undefined, 21).strings.join('?').replace(/\s+/g, ' ');

describe.each<[FeedTarget, string]>([['contact', 'contacts'], ['company', 'companies'], ['deal', 'deals']])('feedSql(%s)', (target, table) => {
  it('filters BOTH tables by workspace_id and names the soft-delete state of both (the target is ACTIVE)', () => {
    const t = text(target);
    expect(t).toMatch(/FROM activities a WHERE a\.workspace_id = \?::uuid AND a\.deleted_at IS NULL/);
    expect(t).toContain(`FROM ${table} t WHERE t.workspace_id = ?::uuid AND t.id = ?::uuid AND t.deleted_at IS NULL`);
    expect(text(target, 'deleted')).toContain('a.deleted_at IS NOT NULL');
  });

  it('binds every value: no id or workspace in the text, no semicolon', () => {
    const sql = feedSql(WS, target, ID, 'active', { t: new Date('2026-12-17T10:00:00.123Z'), i: ID }, 21);
    const t = sql.strings.join('?');
    expect(t).not.toMatch(new RegExp(`${WS}|${ID}|2026-|;`));
    expect(sql.values).toEqual([WS, ID, WS, ID, new Date('2026-12-17T10:00:00.123Z'), ID, 21]);
  });
});
