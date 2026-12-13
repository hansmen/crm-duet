import { ListMembersQuery, MemberList, MemberView, UpdateMemberBody } from './members.schemas.js';

describe('members schemas', () => {
  describe('UpdateMemberBody (AC2.9)', () => {
    it.each(['owner', 'admin', 'member'])('accepts role %s', (role) => {
      expect(UpdateMemberBody.parse({ role })).toEqual({ role });
    });

    it.each([{}, { role: 'OWNER' }, { role: 'guest' }, { role: null }, { role: 1 }, { role: '' }, { role: ['owner'] }, undefined, null, 'owner', []])(
      'rejects %j',
      (body) => {
        expect(UpdateMemberBody.safeParse(body).success).toBe(false);
      },
    );

    it('the error of an empty body names `role`', () => {
      const result = UpdateMemberBody.safeParse(undefined);
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error?.issues)).toContain('role');
    });

    it('strips unknown keys', () => {
      expect(UpdateMemberBody.parse({ role: 'admin', workspaceId: 'x', userId: 'y' })).toEqual({ role: 'admin' });
    });
  });

  it('ListMembersQuery is the shared pagination query', () => {
    expect(ListMembersQuery.parse({ limit: '3' })).toEqual({ limit: 3, offset: 0 });
  });

  it('MemberView / MemberList describe exactly the public fields', () => {
    const item = { userId: '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e', email: 'a@b.test', role: 'owner', joinedAt: '2026-12-13T10:00:00.000Z' };
    expect(MemberView.parse(item)).toEqual(item);
    expect(MemberList.parse({ items: [item], total: 1, limit: 20, offset: 0 }).items).toHaveLength(1);
  });
});
