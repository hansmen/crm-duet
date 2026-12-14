import { ContactList, ContactView, CreateContactBody, ListContactsQuery, UpdateContactBody } from './contacts.schemas.js';
import { UuidField } from '../common/uuid.js';

const fields = (r: { error?: { issues: { path: PropertyKey[] }[] } }) =>
  new Set(r.error?.issues.map((i) => String(i.path[0])));
const create = (body: unknown) => CreateContactBody.safeParse(body);
const update = (body: unknown) => UpdateContactBody.safeParse(body);
const list = (q: unknown) => ListContactsQuery.safeParse(q);
const COMPANY = '9B1E5C2A-0D3F-4A6B-8C7D-1E2F3A4B5C6D';

describe('CreateContactBody', () => {
  it('AC1.1 accepts the minimum and leaves optionals undefined', () => {
    expect(CreateContactBody.parse({ firstName: 'Zed' })).toEqual({ firstName: 'Zed' });
  });

  it('AC1.2 accepts all fields; email is normalized, companyId is lower-cased, the rest is verbatim after trim', () => {
    expect(
      CreateContactBody.parse({
        firstName: ' Олена ',
        lastName: 'Коваль',
        email: ' Olena.Koval+crm@Acme.TEST ',
        phone: '+380 (44) 123',
        jobTitle: 'CTO',
        notes: 'Рядок 1\nРядок 2',
        companyId: COMPANY,
      }),
    ).toEqual({
      firstName: 'Олена',
      lastName: 'Коваль',
      email: 'olena.koval+crm@acme.test',
      phone: '+380 (44) 123',
      jobTitle: 'CTO',
      notes: 'Рядок 1\nРядок 2',
      companyId: COMPANY.toLowerCase(),
    });
  });

  it('AC1.3 null is accepted for every optional field', () => {
    const body = { firstName: 'A', lastName: null, email: null, phone: null, jobTitle: null, notes: null, companyId: null };
    expect(CreateContactBody.parse(body)).toEqual(body);
  });

  it.each([
    ['firstName', 100, 101],
    ['lastName', 100, 101],
    ['jobTitle', 100, 101],
    ['phone', 50, 51],
    ['notes', 5000, 5001],
  ])('BR1/4/5/6 %s: %i code points pass, %i fail (code points, not UTF-16)', (field, ok, bad) => {
    expect(create({ firstName: 'A', [field]: 'A'.repeat(ok) }).success).toBe(true);
    expect(create({ firstName: 'A', [field]: 'A'.repeat(bad) }).success).toBe(false);
    expect(create({ firstName: 'A', [field]: '\u{1F600}'.repeat(ok) }).success).toBe(true);
    const r = create({ firstName: 'A', [field]: '\u{1F600}'.repeat(bad) });
    expect(fields(r)).toEqual(new Set([field]));
  });

  it.each(['', '   ', '\t\n', '\u3000'])('rejects the empty firstName %j', (firstName) => {
    expect(fields(create({ firstName }))).toEqual(new Set(['firstName']));
  });

  it.each(['lastName', 'email', 'phone', 'jobTitle', 'notes', 'companyId'])('rejects an empty string for optional %s (clear with null)', (f) => {
    expect(fields(create({ firstName: 'A', [f]: '  ' }))).toEqual(new Set([f]));
  });

  it.each([{}, undefined, { firstName: null }, { firstName: 1 }, { firstName: ['a'] }])('names firstName for %j', (body) => {
    expect(fields(create(body))).toEqual(new Set(['firstName']));
  });

  it.each([null, 'text', 42, ['a']])('rejects the non-object body %j', (body) => {
    expect(create(body).success).toBe(false);
  });

  it.each(['a\u0000b', 'a\nb', 'a\tb', 'a\u200Bb', 'a\u202Eb', 'a\uFEFFb', 'a\u00ADb'])('rejects Cc/Cf in firstName %j', (firstName) => {
    expect(fields(create({ firstName }))).toEqual(new Set(['firstName']));
  });

  it('allows ZWJ/ZWNJ and (only in notes) line breaks', () => {
    expect(create({ firstName: '\u{1F468}\u200D\u{1F469}', lastName: 'a\u200Cb', notes: 'a\r\n\tb' }).success).toBe(true);
    expect(create({ firstName: 'a', jobTitle: 'a\nb' }).success).toBe(false);
  });

  it('BR15 strips service fields and unknown keys', () => {
    expect(
      CreateContactBody.parse({
        firstName: 'A', id: 'x', workspaceId: 'w', createdAt: 'x', updatedAt: 'x', deletedAt: 'x', company: { id: 'x' }, foo: 1,
      }),
    ).toEqual({ firstName: 'A' });
  });

  it('collects the errors of all fields at once', () => {
    expect(fields(create({ firstName: '', email: 'nope', companyId: 'x', phone: 5 }))).toEqual(
      new Set(['firstName', 'email', 'companyId', 'phone']),
    );
  });

  describe('email (BR2)', () => {
    it.each([
      ['A@B.TEST', 'a@b.test'],
      ['  a+tag@b.test  ', 'a+tag@b.test'],
      ['a.b@Sub.Example.Com', 'a.b@sub.example.com'],
    ])('normalizes %j to %j', (input, out) => {
      expect(CreateContactBody.parse({ firstName: 'A', email: input }).email).toBe(out);
    });

    it.each(['', '   ', 'plain', 'a@', '@b.test', 'a b@c.test', 'a@b', `${'a'.repeat(250)}@b.test`, 'a'.repeat(321)])(
      'rejects %j',
      (email) => {
        expect(fields(create({ firstName: 'A', email }))).toEqual(new Set(['email']));
      },
    );

    it('accepts the longest valid address (254)', () => {
      const email = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(56)}.test`;
      expect(email.length).toBe(254);
      expect(create({ firstName: 'A', email }).success).toBe(true);
    });
  });

  describe('companyId (BR8, D6)', () => {
    it.each([COMPANY, COMPANY.toLowerCase(), '11111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-000000000000'])(
      'accepts the UUID-shaped %j',
      (companyId) => {
        expect(create({ firstName: 'A', companyId }).success).toBe(true);
      },
    );

    it.each(['abc', '123', 'null', COMPANY.replaceAll('-', ''), `${COMPANY}x`, 5, true, {}, []])(
      'is a 400 for %j',
      (companyId) => {
        expect(fields(create({ firstName: 'A', companyId }))).toEqual(new Set(['companyId']));
      },
    );
  });
});

describe('UpdateContactBody', () => {
  it('accepts a single field and keeps absent keys absent', () => {
    expect(UpdateContactBody.parse({ phone: '1' })).toEqual({ phone: '1' });
  });

  it('null clears every optional field, including companyId', () => {
    const body = { lastName: null, email: null, phone: null, jobTitle: null, notes: null, companyId: null };
    expect(UpdateContactBody.parse(body)).toEqual(body);
  });

  it.each([{ firstName: null }, { firstName: '' }, { firstName: '  ' }])('rejects %j (firstName cannot be cleared)', (body) => {
    expect(fields(update(body))).toEqual(new Set(['firstName']));
  });

  it.each([{}, undefined, { id: 'x' }, { company: null }, { deletedAt: null }, { foo: 1 }])('AC3.6 rejects the empty-after-stripping body %j', (body) => {
    const r = update(body);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toMatch(/^must contain at least one of: firstName, lastName, email/);
  });

  it('strips service fields next to a valid one', () => {
    expect(UpdateContactBody.parse({ firstName: 'B', id: 'x', workspaceId: 'w', deletedAt: 'x', company: {} })).toEqual({ firstName: 'B' });
  });

  it('normalizes email and company id like create', () => {
    expect(UpdateContactBody.parse({ email: 'A@B.TEST', companyId: COMPANY })).toEqual({ email: 'a@b.test', companyId: COMPANY.toLowerCase() });
  });

  it.each(['email', 'companyId', 'phone', 'jobTitle', 'notes', 'lastName'])('rejects an empty string for %s', (f) => {
    expect(fields(update({ [f]: '' }))).toEqual(new Set([f]));
  });
});

describe('UuidField', () => {
  it('lower-cases a UUID-shaped string of any version', () => {
    expect(UuidField.parse(COMPANY)).toBe(COMPANY.toLowerCase());
  });
});

describe('ListContactsQuery', () => {
  it('AC4.1 defaults', () => {
    expect(ListContactsQuery.parse({})).toEqual({ limit: 20, offset: 0, sort: 'createdAt', order: 'desc', deleted: 'exclude' });
  });

  it('accepts all parameters and normalizes them', () => {
    expect(
      ListContactsQuery.parse({ q: '  Ол  ', companyId: COMPANY, email: ' A@B.TEST ', sort: 'lastName', order: 'asc', deleted: 'only', limit: '5', offset: '10' }),
    ).toEqual({ q: 'Ол', companyId: COMPANY.toLowerCase(), email: 'a@b.test', sort: 'lastName', order: 'asc', deleted: 'only', limit: 5, offset: 10 });
  });

  it.each(['firstName', 'lastName', 'email', 'createdAt', 'updatedAt'])('accepts sort=%s', (sort) => {
    expect(list({ sort }).success).toBe(true);
  });

  it.each(['name', 'FirstName', 'phone', 'id', ''])('rejects sort=%j', (sort) => {
    expect(fields(list({ sort }))).toEqual(new Set(['sort']));
  });

  it.each(['ASC', 'up', ''])('rejects order=%j', (order) => {
    expect(fields(list({ order }))).toEqual(new Set(['order']));
  });

  it.each(['all', 'ONLY', ''])('rejects deleted=%j', (deleted) => {
    expect(fields(list({ deleted }))).toEqual(new Set(['deleted']));
  });

  it.each([['0'], ['101'], ['x'], ['1.5']])('rejects limit=%j', (limit) => {
    expect(fields(list({ limit }))).toEqual(new Set(['limit']));
  });

  it('AC4.16 an empty companyId is a 400, empty q and email are no filter', () => {
    expect(fields(list({ companyId: '' }))).toEqual(new Set(['companyId']));
    expect(list({ q: ' ', email: '' }).data).toMatchObject({ q: undefined, email: undefined });
  });

  it.each(['abc', COMPANY + 'x'])('rejects companyId=%j', (companyId) => {
    expect(fields(list({ companyId }))).toEqual(new Set(['companyId']));
  });

  it.each(['q', 'email', 'companyId', 'sort', 'order', 'deleted'])('rejects a repeated %s', (name) => {
    expect(fields(list({ [name]: ['a', 'b'] }))).toEqual(new Set([name]));
  });

  it('bounds q (100) and email (320) in code points and rejects control characters', () => {
    expect(list({ q: 'a'.repeat(100) }).success).toBe(true);
    expect(fields(list({ q: 'a'.repeat(101) }))).toEqual(new Set(['q']));
    expect(fields(list({ q: 'a\u0000b' }))).toEqual(new Set(['q']));
    expect(list({ email: 'a'.repeat(320) }).success).toBe(true);
    expect(fields(list({ email: 'a'.repeat(321) }))).toEqual(new Set(['email']));
    expect(fields(list({ email: 'a\nb' }))).toEqual(new Set(['email']));
  });

  it('does not check the email format and ignores unknown keys', () => {
    expect(list({ email: 'not-an-email', workspaceId: 'x' }).data).toEqual(expect.objectContaining({ email: 'not-an-email' }));
    expect(list({ workspaceId: 'x' }).data).not.toHaveProperty('workspaceId');
  });
});

describe('ContactView / ContactList', () => {
  const view = {
    id: '11111111-1111-4111-8111-111111111111', firstName: 'A', lastName: null, email: null, phone: null, jobTitle: null, notes: null,
    companyId: null, company: null, createdAt: '2026-12-14T10:00:00.000Z', updatedAt: '2026-12-14T10:00:00.000Z', deletedAt: null,
  };
  it('has exactly the BR13 keys', () => {
    expect(Object.keys(ContactView.shape).sort()).toEqual(Object.keys(view).sort());
    expect(ContactView.safeParse(view).success).toBe(true);
    expect(ContactList.safeParse({ items: [view], total: 1, limit: 20, offset: 0 }).success).toBe(true);
  });
});
