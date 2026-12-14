import { scoped } from './soft-delete.js';

describe('scoped (ADR 0006)', () => {
  it('defaults to active records of the workspace', () => {
    expect(scoped('w1')).toEqual({ workspaceId: 'w1', deletedAt: null });
    expect(scoped('w1', 'active')).toEqual({ workspaceId: 'w1', deletedAt: null });
  });
  it('selects the trash with "deleted"', () => {
    expect(scoped('w1', 'deleted')).toEqual({ workspaceId: 'w1', deletedAt: { not: null } });
  });
});
