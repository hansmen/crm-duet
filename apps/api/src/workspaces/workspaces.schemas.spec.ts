import { CreateWorkspaceBody, RenameWorkspaceBody, WorkspaceList, WorkspaceView } from './workspaces.schemas.js';

const fields = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  new Set(result.error?.issues.map((i) => String(i.path[0])));
const name = (value: unknown) => CreateWorkspaceBody.safeParse({ name: value });

describe('CreateWorkspaceBody (BR1)', () => {
  it('AC2.2 trims the edges and keeps inner whitespace', () => {
    expect(CreateWorkspaceBody.parse({ name: '  Acme Sales \t' })).toEqual({ name: 'Acme Sales' });
    expect(CreateWorkspaceBody.parse({ name: 'A  B' })).toEqual({ name: 'A  B' });
    expect(CreateWorkspaceBody.parse({ name: '\n\tX\n' })).toEqual({ name: 'X' });
  });

  it('AC2.3 trims Unicode whitespace (NBSP, em space, ideographic space, BOM)', () => {
    expect(CreateWorkspaceBody.parse({ name: '\u00A0\u2003\u3000\uFEFFAcme\u00A0' })).toEqual({ name: 'Acme' });
  });

  it.each(['', '   ', '  ', '\u00A0\u2003\u3000', '\t\n'])('AC2.3 rejects the empty name %j', (value) => {
    const result = name(value);
    expect(result.success).toBe(false);
    expect(fields(result)).toEqual(new Set(['name']));
  });

  it('AC2.3 length is counted in code points: 1 and 100 pass, 101 fails', () => {
    expect(name('A').success).toBe(true);
    expect(name('A'.repeat(100)).success).toBe(true);
    expect(name('A'.repeat(101)).success).toBe(false);
    expect(name('😀'.repeat(100)).success).toBe(true);
    expect(name('😀'.repeat(101)).success).toBe(false);
  });

  it.each([null, 123, ['a'], {}, true, undefined])('AC2.4 rejects the non-string name %j', (value) => {
    const result = name(value);
    expect(result.success).toBe(false);
    expect(fields(result)).toEqual(new Set(['name']));
  });

  it.each([{}, undefined])('AC2.4 a missing body %j names `name`', (body) => {
    const result = CreateWorkspaceBody.safeParse(body);
    expect(result.success).toBe(false);
    expect(fields(result)).toEqual(new Set(['name']));
  });

  it.each([null, 'text', 42, ['a']])('AC2.4 a non-object body %j is rejected', (body) => {
    expect(CreateWorkspaceBody.safeParse(body).success).toBe(false);
  });

  it.each(['a\nb', 'a\rb', 'a\tb', 'a\u0000b', 'a\u0007b', 'a\u007fb'])('AC2.5 rejects control characters in %j', (value) => {
    const result = name(value);
    expect(result.success).toBe(false);
    expect(fields(result)).toEqual(new Set(['name']));
  });

  it.each([
    ['zero-width space', 'Ac\u200Bme'],
    ['LRM', 'Ac\u200Eme'],
    ['RLM', 'Ac\u200Fme'],
    ['ALM', 'Ac\u061Cme'],
    ['soft hyphen', 'Ac\u00ADme'],
    ['tag character', 'Ac\u{E0041}me'],
    ['word joiner', 'Ac\u2060me'],
    ['BOM inside', 'Ac\uFEFFme'],
    ['RLO', 'Acme\u202Egnp.exe'],
    ['LRE', 'Ac\u202Ame'],
    ['isolate LRI', 'Ac\u2066me'],
    ['pop isolate', 'Ac\u2069me'],
  ])('security #3 rejects %s inside the name', (_label, value) => {
    const result = name(value);
    expect(result.success).toBe(false);
    expect(fields(result)).toEqual(new Set(['name']));
  });

  it.each(['👩\u200D💻', '👨\u200D👩\u200D👧', 'می\u200Cخواهم', 'Ac\u200Dme'])('security #3 keeps ZWJ/ZWNJ (emoji sequences, Persian): %s', (value) => {
    expect(name(value)).toMatchObject({ success: true, data: { name: value } });
  });

  it('security #3 invisible characters at the edges are trimmed (U+FEFF) or still rejected (U+200B, bidi)', () => {
    expect(name('\uFEFFAcme\uFEFF')).toMatchObject({ success: true, data: { name: 'Acme' } });
    expect(name('Acme\u200B').success).toBe(false);
    expect(name('\u202EAcme').success).toBe(false);
  });

  it('security #7 a raw string over 400 UTF-16 units is rejected before trimming', () => {
    expect(name(' '.repeat(300) + 'A' + ' '.repeat(99)).success).toBe(true); // exactly 400 units
    const result = name(' '.repeat(500) + 'A');
    expect(result.success).toBe(false);
    expect(fields(result)).toEqual(new Set(['name']));
  });

  it.each(['Ательє «Київ» — 北京 🚀', '<script>alert(1)</script>', "'; DROP TABLE workspaces;--"])(
    'AC2.6 keeps %j verbatim',
    (value) => {
      expect(CreateWorkspaceBody.parse({ name: value })).toEqual({ name: value });
    },
  );

  it('AC2.8 drops unknown fields (BR8)', () => {
    const parsed = CreateWorkspaceBody.parse({ name: 'X', id: 'a', workspaceId: 'b', role: 'member', createdAt: 'c', userId: 'd' });
    expect(parsed).toEqual({ name: 'X' });
  });

  it('AC4.6 rename uses the same schema', () => {
    expect(RenameWorkspaceBody).toBe(CreateWorkspaceBody);
  });
});

describe('response schemas', () => {
  const view = { id: '8c0e1b9a-1f2d-4c3b-8a4e-5f6a7b8c9d0e', name: 'W', role: 'owner', createdAt: '2026-12-13T20:05:00.000Z' };
  it('accepts the view and the list envelope', () => {
    expect(WorkspaceView.parse(view)).toEqual(view);
    expect(WorkspaceList.parse({ items: [view] })).toEqual({ items: [view] });
  });
  it('rejects an unknown role', () => {
    expect(WorkspaceView.safeParse({ ...view, role: 'viewer' }).success).toBe(false);
  });
});
