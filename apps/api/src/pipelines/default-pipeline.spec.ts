import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PIPELINE, defaultPipelineNestedCreate, insertDefaultPipelines, stageArrays } from './default-pipeline.js';

const MIGRATION = join(import.meta.dirname, '..', '..', 'prisma', 'migrations', '20261214103000_add_pipelines_and_stages', 'migration.sql');

/** The backfill block between the markers, and its template VALUES parsed as (name, type, position). */
function backfillTemplate(): { name: string; type: string; position: number }[] {
  const sql = readFileSync(MIGRATION, 'utf8');
  const begin = sql.indexOf('-- crm:backfill-default-pipeline:begin');
  const end = sql.indexOf('-- crm:backfill-default-pipeline:end');
  expect(begin).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(begin);
  const block = sql.slice(begin, end);
  const values = /VALUES\s*([\s\S]*?)\)\s*,\s*p AS/.exec(block)?.[1];
  expect(values).toBeDefined();
  const rows = [...values!.matchAll(/\(\s*'([^']+)'\s*,\s*'([^']+)'(?:::"?stage_type"?)?\s*,\s*(\d+)\s*\)/g)];
  return rows.map((m) => ({ name: m[1]!, type: m[2]!, position: Number(m[3]) }));
}

describe('DEFAULT_PIPELINE (U6, BR14, AC10.13)', () => {
  it('is Sales with the six stages in order', () => {
    expect(DEFAULT_PIPELINE.name).toBe('Sales');
    expect(DEFAULT_PIPELINE.stages.map((s) => `${s.name}:${s.type}`)).toEqual([
      'Lead:open',
      'Qualified:open',
      'Proposal:open',
      'Negotiation:open',
      'Won:won',
      'Lost:lost',
    ]);
  });

  it('equals the VALUES of the migration backfill between the markers', () => {
    expect(backfillTemplate()).toEqual(DEFAULT_PIPELINE.stages.map((s, position) => ({ ...s, position })));
  });

  it('names the pipeline Sales in the backfill', () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain(`'${DEFAULT_PIPELINE.name}'`);
  });

  it('stageArrays gives parallel arrays', () => {
    expect(stageArrays(DEFAULT_PIPELINE.stages)).toEqual({
      names: ['Lead', 'Qualified', 'Proposal', 'Negotiation', 'Won', 'Lost'],
      types: ['open', 'open', 'open', 'open', 'won', 'lost'],
    });
  });

  it('defaultPipelineNestedCreate has the name and stages with positions 0..5 and no workspace id', () => {
    const data = defaultPipelineNestedCreate();
    expect(data.name).toBe('Sales');
    const stages = (data.stages as { create: { name: string; type: string; position: number }[] }).create;
    expect(stages.map((s) => s.position)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(stages.map((s) => s.name)).toEqual(DEFAULT_PIPELINE.stages.map((s) => s.name));
    expect(JSON.stringify(data)).not.toContain('workspaceId');
  });

  it('insertDefaultPipelines is one statement with the ids and the template as parameters', () => {
    const executeRaw = vi.fn().mockReturnValue('promise');
    const result = insertDefaultPipelines({ $executeRaw: executeRaw } as never, ['a', 'b']);
    expect(result).toBe('promise');
    expect(executeRaw).toHaveBeenCalledOnce();
    const [strings, ...values] = executeRaw.mock.calls[0] as [string[], ...unknown[]];
    expect(strings.join('?')).toContain('NOT EXISTS');
    expect(values).toContainEqual(['a', 'b']);
    expect(values).toContainEqual(stageArrays(DEFAULT_PIPELINE.stages).names);
    expect(values).toContain('Sales');
  });
});
