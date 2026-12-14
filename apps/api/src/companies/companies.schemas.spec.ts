import {
  CompanyList,
  CompanyView,
  CreateCompanyBody,
  ListCompaniesQuery,
  UpdateCompanyBody,
} from './companies.schemas.js';

const fields = (r: { error?: { issues: { path: PropertyKey[] }[] } }) =>
  new Set(r.error?.issues.map((i) => String(i.path[0])));
const create = (body: unknown) => CreateCompanyBody.safeParse(body);
const update = (body: unknown) => UpdateCompanyBody.safeParse(body);
const list = (q: unknown) => ListCompaniesQuery.safeParse(q);

describe('CreateCompanyBody', () => {
  it('AC1.1 accepts the minimum and leaves optionals undefined', () => {
    expect(CreateCompanyBody.parse({ name: 'Acme' })).toEqual({ name: 'Acme' });
  });

  it('AC1.2 accepts all fields verbatim after trim', () => {
    const body = {
      name: 'Acme',
      website: 'https://acme.test/about',
      industry: 'Software',
      phone: '+380 (44) 123-45-67 ext. 2',
      notes: 'Рядок 1\nРядок 2',
    };
    expect(CreateCompanyBody.parse(body)).toEqual(body);
  });

  it('AC1.4 trims every field and keeps inner whitespace', () => {
    expect(
      CreateCompanyBody.parse({
        name: '  Acme Sales \t',
        website: ' https://a.test ',
        industry: ' IT ',
        phone: ' 1 ',
        notes: '\n x  y \n',
      }),
    ).toEqual({ name: 'Acme Sales', website: 'https://a.test', industry: 'IT', phone: '1', notes: 'x  y' });
  });

  it.each([
    ['name', 200, 201],
    ['industry', 100, 101],
    ['phone', 50, 51],
    ['notes', 5000, 5001],
  ])('AC1.5/1.13-1.15 %s: %i code points pass, %i fail (code points, not UTF-16)', (field, ok, bad) => {
    expect(create({ name: 'A', [field]: 'A'.repeat(ok) }).success).toBe(true);
    expect(create({ name: 'A', [field]: 'A'.repeat(bad) }).success).toBe(false);
    expect(create({ name: 'A', [field]: '😀'.repeat(ok) }).success).toBe(true);
    const r = create({ name: 'A', [field]: '😀'.repeat(bad) });
    expect(r.success).toBe(false);
    expect(fields(r)).toEqual(new Set([field]));
  });

  it.each(['', '   ', '\t\n', '\u3000'])('AC1.5 rejects the empty name %j', (name) => {
    expect(fields(create({ name }))).toEqual(new Set(['name']));
  });

  it.each([{}, undefined, { name: null }, { name: 123 }, { name: ['a'] }, { name: {} }])(
    'AC1.6 names `name` for %j',
    (body) => {
      const r = create(body);
      expect(r.success).toBe(false);
      expect(fields(r)).toEqual(new Set(['name']));
    },
  );

  it.each([null, 'text', 42, ['a']])('AC1.6 rejects the non-object body %j', (body) => {
    expect(create(body).success).toBe(false);
  });

  it.each(['a\u0000b', 'a\nb', 'a\rb', 'a\tb', 'Ac\u200Bme', 'a\u202Eb', 'a\u2060b', 'a\uFEFFb', 'a\u00ADb', 'a\u200Eb', 'a\u2066b'])(
    'AC1.7 rejects Cc/Cf inside the name %j',
    (name) => {
      expect(fields(create({ name }))).toEqual(new Set(['name']));
    },
  );

  it('AC1.8 allows ZWJ and ZWNJ', () => {
    expect(create({ name: '👩\u200D💻 Studio' }).success).toBe(true);
    expect(create({ name: 'می\u200Cخواهم' }).success).toBe(true);
  });

  it.each(['Ательє «Київ» — 北京 🚀', '<script>alert(1)</script>', "'; DROP TABLE companies;--"])(
    'AC1.9 keeps %j verbatim',
    (name) => {
      expect(CreateCompanyBody.parse({ name }).name).toBe(name);
    },
  );

  it.each([
    'https://acme.test',
    'http://acme.test/path?q=1#h',
    'HTTPS://Acme.test',
    'http://localhost:3000',
    'https://xn--80ak6aa92e.com',
    'https://acme.test/' + 'a'.repeat(2048 - 'https://acme.test/'.length),
  ])('AC1.11 accepts the website %#', (website) => {
    expect(CreateCompanyBody.parse({ name: 'A', website }).website).toBe(website);
  });

  it.each([
    '',
    '   ',
    'acme.test',
    'www.acme.test',
    'ftp://acme.test',
    'javascript:alert(1)',
    'data:text/html,x',
    'mailto:a@acme.test',
    '//acme.test',
    'http:acme.test',
    'https://',
    'https://user:pass@acme.test',
    'https://user@acme.test',
    'https://acme .test',
    'https://acme.test/\u0000',
    'https://evil.test\\@good.test',
    'https://good.test/\\x',
    'https://a.test/"><script>',
    'https://a.test/<b>',
    'https://a.test/`x`',
    'https://a.test/{x}',
    'https://a.test/a|b',
    'https://a.test/a^b',
    'https://acme.test/\u200B',
    'https://acme.test/' + 'a'.repeat(2049),
    '😀'.repeat(2049),
    123,
    ['x'],
    {},
  ])('AC1.12 rejects the website %j', (website) => {
    const r = create({ name: 'A', website });
    expect(r.success).toBe(false);
    expect(fields(r)).toEqual(new Set(['website']));
  });

  it.each(['industry', 'phone', 'notes'])('AC1.13-1.15 %s rejects empty, Cc, Cf and non-strings', (field) => {
    for (const v of ['', '   ', 'a\u0000b', 'a\u200Bb', 123, []]) {
      const r = create({ name: 'A', [field]: v });
      expect(r.success).toBe(false);
      expect(fields(r)).toEqual(new Set([field]));
    }
  });

  it('AC1.14 phone has no format check', () => {
    for (const phone of ['+380441234567', '(044) 123-45-67', 'ext. 5 / ddi 12', 'abc']) {
      expect(create({ name: 'A', phone }).success).toBe(true);
    }
  });

  it('AC1.15 notes allow \\n \\r\\n \\t inside, but not other Cc; HTML stays verbatim', () => {
    expect(CreateCompanyBody.parse({ name: 'A', notes: 'a\nb\r\nc\td <b>x</b>' }).notes).toBe('a\nb\r\nc\td <b>x</b>');
    expect(create({ name: 'A', notes: 'a\u0000b' }).success).toBe(false);
    expect(create({ name: 'A', notes: 'a\u0007b' }).success).toBe(false);
  });

  it('AC1.16 null in optionals is accepted', () => {
    expect(
      CreateCompanyBody.parse({ name: 'A', website: null, industry: null, phone: null, notes: null }),
    ).toEqual({ name: 'A', website: null, industry: null, phone: null, notes: null });
  });

  it('AC1.17 reports every invalid field at once', () => {
    expect(fields(create({ name: '', website: 'x' }))).toEqual(new Set(['name', 'website']));
  });

  it('AC1.18 strips id, workspaceId, timestamps, role and unknown keys', () => {
    const body = {
      name: 'X',
      id: 'x',
      workspaceId: 'w',
      deletedAt: '2000-01-01T00:00:00Z',
      createdAt: '2000-01-01T00:00:00Z',
      updatedAt: '2000-01-01T00:00:00Z',
      role: 'owner',
      foo: 1,
    };
    expect(CreateCompanyBody.parse(body)).toEqual({ name: 'X' });
  });
});

describe('UpdateCompanyBody (BR14)', () => {
  it('AC3.1 a single present key', () => {
    expect(UpdateCompanyBody.parse({ name: '  New  ' })).toEqual({ name: 'New' });
  });

  it('AC3.3 null clears the optionals', () => {
    expect(UpdateCompanyBody.parse({ website: null, industry: null, phone: null, notes: null })).toEqual({
      website: null,
      industry: null,
      phone: null,
      notes: null,
    });
  });

  it('AC3.4 an absent key stays absent (no change)', () => {
    const parsed = UpdateCompanyBody.parse({ notes: 'x' });
    expect(Object.keys(parsed)).toEqual(['notes']);
  });

  it.each([{ name: null }, { name: '' }, { name: '   ' }])('AC3.5 rejects %j for name', (body) => {
    expect(fields(update(body))).toContain('name');
    expect(update(body).success).toBe(false);
  });

  it.each([{}, undefined, null, 'text', 42, [], { workspaceId: 'x' }, { id: 'x' }, { deletedAt: null }, { foo: 1 }])(
    'AC3.6 rejects the empty body %j',
    (body) => {
      expect(update(body).success).toBe(false);
    },
  );

  it('AC3.6 the empty body error is "body: must contain at least one of: ..." on path `body`', () => {
    const r = update({});
    expect(r.error?.issues).toEqual([
      expect.objectContaining({
        message: 'must contain at least one of: name, website, industry, phone, notes',
        path: ['body'],
      }),
    ]);
  });

  it('AC3.7 names every invalid field and accepts nothing partially', () => {
    const r = update({
      name: 'A'.repeat(201),
      website: 'acme.test',
      industry: 'A'.repeat(101),
      phone: 'A'.repeat(51),
      notes: 'A'.repeat(5001),
    });
    expect(fields(r)).toEqual(new Set(['name', 'website', 'industry', 'phone', 'notes']));
    expect(fields(update({ name: 'Ok', website: 'x' }))).toEqual(new Set(['website']));
    for (const f of ['website', 'industry', 'phone', 'notes']) {
      expect(update({ [f]: '' }).success).toBe(false);
      expect(update({ [f]: 5 }).success).toBe(false);
    }
  });

  it('AC3.9 strips service keys but keeps real ones', () => {
    expect(
      UpdateCompanyBody.parse({ name: 'N', id: 'i', workspaceId: 'w', deletedAt: null, createdAt: 'c', updatedAt: 'u' }),
    ).toEqual({ name: 'N' });
  });
});

describe('ListCompaniesQuery', () => {
  it('AC4.1 defaults', () => {
    expect(ListCompaniesQuery.parse({})).toEqual({
      limit: 20,
      offset: 0,
      sort: 'createdAt',
      order: 'desc',
      deleted: 'exclude',
    });
  });

  it('AC4.3 reuses the pagination bounds', () => {
    for (const limit of ['0', '101', 'abc', '1.5', '']) expect(list({ limit }).success).toBe(false);
    for (const offset of ['-1', '1000001', 'abc', '1.5']) expect(list({ offset }).success).toBe(false);
    expect(list({ limit: '100', offset: '1000000' }).success).toBe(true);
  });

  it.each(['name', 'createdAt', 'updatedAt'])('AC4.7 accepts sort=%s', (sort) => {
    expect(ListCompaniesQuery.parse({ sort }).sort).toBe(sort);
  });
  it.each(['asc', 'desc'])('AC4.7 accepts order=%s', (order) => {
    expect(ListCompaniesQuery.parse({ order }).order).toBe(order);
  });

  it.each(['notes', 'deletedAt', 'id', 'CreatedAt', 'created_at', '', 'name,asc', ['name', 'createdAt']])(
    'AC4.8 rejects sort=%j',
    (sort) => {
      expect(fields(list({ sort }))).toEqual(new Set(['sort']));
    },
  );
  it.each(['ASC', 'up', '', ['asc', 'desc']])('AC4.8 rejects order=%j', (order) => {
    expect(fields(list({ order }))).toEqual(new Set(['order']));
  });

  it('AC4.12 q is trimmed; empty or blank means no filter', () => {
    expect(ListCompaniesQuery.parse({ q: ' acme ' }).q).toBe('acme');
    expect(ListCompaniesQuery.parse({ q: '' }).q).toBeUndefined();
    expect(ListCompaniesQuery.parse({ q: '  ' }).q).toBeUndefined();
  });

  it('AC4.13 q: 100 code points pass, 101 fail, Cc and repeats fail', () => {
    expect(list({ q: 'a'.repeat(100) }).success).toBe(true);
    expect(list({ q: '😀'.repeat(100) }).success).toBe(true);
    expect(fields(list({ q: 'a'.repeat(101) }))).toEqual(new Set(['q']));
    expect(fields(list({ q: 'a\u0000b' }))).toEqual(new Set(['q']));
    expect(fields(list({ q: ['a', 'b'] }))).toEqual(new Set(['q']));
  });

  it('AC4.14-4.15 industry: trim, empty ignored, 100 / 101 code points, Cc', () => {
    expect(ListCompaniesQuery.parse({ industry: ' Software ' }).industry).toBe('Software');
    expect(ListCompaniesQuery.parse({ industry: '  ' }).industry).toBeUndefined();
    expect(list({ industry: 'a'.repeat(100) }).success).toBe(true);
    expect(fields(list({ industry: 'a'.repeat(101) }))).toEqual(new Set(['industry']));
    expect(fields(list({ industry: 'a\u0000' }))).toEqual(new Set(['industry']));
    expect(ListCompaniesQuery.parse({ industry: '%' }).industry).toBe('%');
  });

  it.each(['all', 'true', 'ONLY', '', '1', ['only', 'exclude']])('AC4.20 rejects deleted=%j', (deleted) => {
    expect(fields(list({ deleted }))).toEqual(new Set(['deleted']));
  });
  it.each(['exclude', 'only'])('AC4.18 accepts deleted=%s', (deleted) => {
    expect(ListCompaniesQuery.parse({ deleted }).deleted).toBe(deleted);
  });

  it('AC4.21 ignores unknown keys', () => {
    expect(ListCompaniesQuery.parse({ foo: '1', workspaceId: 'x' })).not.toHaveProperty('workspaceId');
  });
});

describe('CompanyView / CompanyList', () => {
  const view = {
    id: '7d0c1b0e-0000-4000-8000-000000000001',
    name: 'Acme',
    website: null,
    industry: null,
    phone: null,
    notes: null,
    createdAt: '2026-12-14T10:00:00.000Z',
    updatedAt: '2026-12-14T10:00:00.000Z',
    deletedAt: null,
  };
  it('BR13 has exactly the documented keys', () => {
    expect(Object.keys(CompanyView.shape).sort()).toEqual(Object.keys(view).sort());
    expect(CompanyView.parse(view)).toEqual(view);
  });
  it('wraps views in the page envelope', () => {
    expect(CompanyList.parse({ items: [view], total: 1, limit: 20, offset: 0 }).items).toHaveLength(1);
  });
});
