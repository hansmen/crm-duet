import { hasRole, strictestMinRole } from './min-role.decorator.js';

describe('hasRole', () => {
  const roles = ['owner', 'admin', 'member'] as const;
  const expected = {
    member: { owner: true, admin: true, member: true },
    admin: { owner: true, admin: true, member: false },
    owner: { owner: true, admin: false, member: false },
  };

  it.each(roles.flatMap((min) => roles.map((actual) => [min, actual] as const)))(
    'AC6.1 minimum %s, actual %s',
    (min, actual) => {
      expect(hasRole(actual, min)).toBe(expected[min][actual]);
    },
  );

  it.each([
    ['unknown actual role', 'viewer', 'member'],
    ['unknown minimum', 'owner', 'superuser'],
    ['__proto__ actual', '__proto__', 'member'],
    ['__proto__ minimum', 'owner', '__proto__'],
    ['toString actual', 'toString', 'member'],
    ['constructor minimum', 'owner', 'constructor'],
    ['undefined actual', undefined, 'member'],
    ['null minimum', 'owner', null],
    ['number actual', 1, 'member'],
  ])('AC6.6 fails closed: %s', (_name, actual, min) => {
    expect(hasRole(actual, min)).toBe(false);
  });
});

describe('strictestMinRole', () => {
  it.each([
    [[], 'member'],
    [[undefined, undefined], 'member'],
    [['admin', undefined], 'admin'],
    [[undefined, 'admin'], 'admin'],
    [['member', 'admin'], 'admin'],
    [['owner', 'admin'], 'owner'],
    [['admin', 'admin'], 'admin'],
  ])('AC6.1 %j -> %s (a method never lowers the class)', (values, expected) => {
    expect(strictestMinRole(values)).toBe(expected);
  });

  it('AC6.6 an unknown value wins, so the check fails closed', () => {
    expect(hasRole('owner', strictestMinRole(['admin', 'superuser']))).toBe(false);
    expect(hasRole('owner', strictestMinRole(['superuser', 'member']))).toBe(false);
  });
});
