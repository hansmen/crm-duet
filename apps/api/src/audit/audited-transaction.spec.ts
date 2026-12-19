import type { PrismaService } from '../prisma/prisma.service.js';
import { auditedTransaction } from './audited-transaction.js';

const tag = (name: string) => ({ name }) as never;

function fakePrisma() {
  const calls: unknown[][] = [];
  const prisma = {
    $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => ({ sql: strings.join('?'), values }),
    $transaction: (batch: unknown[], options?: unknown) => {
      calls.push([batch, options]);
      return Promise.resolve(batch.map((_, i) => `r${i}`));
    },
  } as unknown as PrismaService;
  return { prisma, calls };
}

describe('auditedTransaction (CRM-046)', () => {
  it('puts set_config first and returns only the results of the statements', async () => {
    const { prisma, calls } = fakePrisma();
    const out = await auditedTransaction(prisma, 'user-1', [tag('a'), tag('b')]);
    const [batch, options] = calls[0] as [{ sql?: string; values?: unknown[]; name?: string }[], unknown];
    expect(batch).toHaveLength(3);
    expect(batch[0].sql).toContain('set_config');
    expect(batch[0].values).toEqual(['crm.actor_id', 'user-1']);
    expect(batch.slice(1).map((s) => s.name)).toEqual(['a', 'b']);
    expect(out).toEqual(['r1', 'r2']);
    expect(options).toBeUndefined();
  });

  it('appends the idempotency commit last and strips it from the results', async () => {
    const { prisma, calls } = fakePrisma();
    const out = await auditedTransaction(prisma, 'u', [tag('a')], {
      idempotency: { claim: { id: 'k', token: 't' } as never, entity: 'company' as never, resourceId: 'r' },
    });
    const [batch] = calls[0] as [{ sql?: string }[]];
    expect(batch).toHaveLength(3);
    expect(batch[2].sql).toContain('crm_idempotency_commit');
    expect(out).toEqual(['r1']);
  });

  it('passes READ COMMITTED when asked', async () => {
    const { prisma, calls } = fakePrisma();
    await auditedTransaction(prisma, 'u', [tag('a')], { readCommitted: true });
    expect((calls[0][1] as { isolationLevel: string }).isolationLevel).toBe('ReadCommitted');
  });
});
