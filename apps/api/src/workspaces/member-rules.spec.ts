import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { canRemove, decideRemove, decideUpdate, type RemoveFacts, type UpdateFacts } from './member-rules.js';
import type { WorkspaceRole } from './workspace-context.js';

const ROLES: WorkspaceRole[] = ['owner', 'admin', 'member'];
const rm = (f: Partial<RemoveFacts>): RemoveFacts => ({ callerRole: 'owner', targetRole: 'member', owners: 2, changed: 0, ...f });
const up = (f: Partial<UpdateFacts>): UpdateFacts => ({
  callerRole: 'owner',
  targetRole: 'member',
  owners: 2,
  owned: 0,
  changed: 0,
  userId: null,
  email: null,
  role: null,
  joinedAt: null,
  ...f,
});

describe('canRemove (design 4.1)', () => {
  it.each(ROLES.flatMap((c) => ROLES.map((t) => [c, t] as const)))('caller %s, target %s, someone else', (caller, target) => {
    const expected = caller === 'owner' || (caller === 'admin' && target === 'member');
    expect(canRemove(caller, target, false)).toBe(expected);
  });

  it.each(ROLES)('anyone may remove themselves (%s)', (role) => {
    expect(canRemove(role, role, true)).toBe(true);
  });
});

describe('decideRemove', () => {
  it('AC3.1 changed = 1 is a success', () => {
    expect(decideRemove(rm({ changed: 1 }), false)).toBeUndefined();
  });

  it('AC4.5 a caller who is no longer a member is a 404 Workspace not found', () => {
    expect(() => decideRemove(rm({ callerRole: null, targetRole: null }), false)).toThrow(new NotFoundException('Workspace not found'));
    expect(() => decideRemove(rm({ callerRole: null }), true)).toThrow(new NotFoundException('Workspace not found'));
  });

  it('AC3.4 a missing target is a 404 Member not found (before 403)', () => {
    expect(() => decideRemove(rm({ callerRole: 'member', targetRole: null }), false)).toThrow(new NotFoundException('Member not found'));
  });

  it('AC3.3 insufficient role is a 403', () => {
    expect(() => decideRemove(rm({ callerRole: 'admin', targetRole: 'owner' }), false)).toThrow(new ForbiddenException('Insufficient role'));
    expect(() => decideRemove(rm({ callerRole: 'member', targetRole: 'member' }), false)).toThrow(ForbiddenException);
  });

  it('AC4.3 the last owner cannot leave or be removed: 409', () => {
    const err = () => decideRemove(rm({ callerRole: 'owner', targetRole: 'owner', owners: 1 }), true);
    expect(err).toThrow(new ConflictException('A workspace must have at least one owner'));
  });

  it('a self-removing non-owner is never a role error', () => {
    expect(() => decideRemove(rm({ callerRole: 'member', targetRole: 'member', changed: 1 }), true)).not.toThrow();
  });

  it('an unexplained no-op is a drift error (500), not a silent answer', () => {
    expect(() => decideRemove(rm({ callerRole: 'owner', targetRole: 'member', owners: 2 }), false)).toThrow(/drift/);
    expect(() => decideRemove(rm({ callerRole: 'owner', targetRole: 'owner', owners: 2 }), false)).toThrow(/drift/);
  });
});

describe('decideUpdate', () => {
  const row = { userId: 'u1', email: 'a@b.test', role: 'admin', joinedAt: new Date('2026-12-13T10:00:00.000Z') } as const;

  it('AC2.1 changed = 1 returns the MemberView (joinedAt as ISO string)', () => {
    expect(decideUpdate(up({ changed: 1, ...row }), 3, 'admin')).toEqual({
      userId: 'u1',
      email: 'a@b.test',
      role: 'admin',
      joinedAt: '2026-12-13T10:00:00.000Z',
    });
  });

  it('AC4.5 a vanished caller is a 404 Workspace not found; a missing target a 404 Member not found', () => {
    expect(() => decideUpdate(up({ callerRole: null }), 3, 'admin')).toThrow(new NotFoundException('Workspace not found'));
    expect(() => decideUpdate(up({ targetRole: null }), 3, 'admin')).toThrow(new NotFoundException('Member not found'));
  });

  it('AC2.8 a caller who is not an owner is a 403', () => {
    expect(() => decideUpdate(up({ callerRole: 'admin' }), 3, 'admin')).toThrow(new ForbiddenException('Insufficient role'));
    expect(() => decideUpdate(up({ callerRole: 'member' }), 3, 'admin')).toThrow(ForbiddenException);
  });

  it('AC2.5 demoting the last owner is a 409', () => {
    const facts = up({ targetRole: 'owner', owners: 1 });
    expect(() => decideUpdate(facts, 3, 'admin')).toThrow(new ConflictException('A workspace must have at least one owner'));
  });

  it('AC2.6 promoting past the limit is a 409 naming the limit', () => {
    const facts = up({ targetRole: 'admin', owned: 3 });
    expect(() => decideUpdate(facts, 3, 'owner')).toThrow(
      new ConflictException('The user already owns the maximum number of workspaces (3)'),
    );
  });

  it('an unexplained no-op is a drift error (500)', () => {
    expect(() => decideUpdate(up({ targetRole: 'member', owned: 0 }), 3, 'admin')).toThrow(/drift/);
    expect(() => decideUpdate(up({ targetRole: 'owner', owners: 2 }), 3, 'admin')).toThrow(/drift/);
    expect(() => decideUpdate(up({ targetRole: 'owner', owned: 3 }), 3, 'owner')).toThrow(/drift/);
  });
});
