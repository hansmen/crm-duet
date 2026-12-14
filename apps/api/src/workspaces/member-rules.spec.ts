import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { decideRemove, decideUpdate, type UpdateFacts, type UpdateVerdict } from './member-rules.js';

const up = (verdict: UpdateVerdict, f: Partial<UpdateFacts> = {}): UpdateFacts => ({
  verdict,
  userId: null,
  email: null,
  role: null,
  joinedAt: null,
  ...f,
});

describe('decideRemove (verdict -> answer)', () => {
  it('AC3.1 ok returns', () => {
    expect(decideRemove({ verdict: 'ok' })).toBeUndefined();
  });

  it.each([
    ['no_caller', new NotFoundException('Workspace not found')],
    ['no_target', new NotFoundException('Member not found')],
    ['forbidden', new ForbiddenException('Insufficient role')],
    ['last_owner', new ConflictException('A workspace must have at least one owner')],
  ] as const)('%s throws the matching HTTP exception', (verdict, error) => {
    expect(() => decideRemove({ verdict })).toThrow(error);
  });

  it('an unknown verdict is an error (500), never a silent answer', () => {
    expect(() => decideRemove({ verdict: 'weird' as never })).toThrow();
  });
});

describe('decideUpdate (verdict -> answer)', () => {
  const row = { userId: 'u1', email: 'a@b.test', role: 'admin', joinedAt: new Date('2026-12-13T10:00:00.000Z') } as const;

  it('AC2.1 ok returns the MemberView (joinedAt as an ISO string)', () => {
    expect(decideUpdate(up('ok', row), 3)).toEqual({
      userId: 'u1',
      email: 'a@b.test',
      role: 'admin',
      joinedAt: '2026-12-13T10:00:00.000Z',
    });
  });

  it('ok without a row is an error (500)', () => {
    expect(() => decideUpdate(up('ok'), 3)).toThrow(/without returning the row/);
  });

  it.each([
    ['no_caller', new NotFoundException('Workspace not found')],
    ['no_target', new NotFoundException('Member not found')],
    ['forbidden', new ForbiddenException('Insufficient role')],
    ['last_owner', new ConflictException('A workspace must have at least one owner')],
    ['limit', new ConflictException('The user already owns the maximum number of workspaces (3)')],
  ] as const)('%s throws the matching HTTP exception', (verdict, error) => {
    expect(() => decideUpdate(up(verdict), 3)).toThrow(error);
  });
});
