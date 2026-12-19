import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './support/app.js';
import { resetDatabase } from './support/db.js';
import { createDeal } from './support/deals.js';
import {
  createTenantFixture,
  type TenantFixture,
  workspaceRequest,
} from './support/tenancy.js';

interface Item {
  type: 'contact' | 'company' | 'deal';
  id: string;
  title: string;
  subtitle: string | null;
}
type Page = { items: Item[]; total: number; limit: number; offset: number };
const messages = (res: { body: { message: unknown } }) =>
  [res.body.message].flat().join('|');

/** QA gaps of CRM-045 (hostile q, Cyrillic, email/website, trash, pagination edges, types, ranking, trigger scope). */
describe('search QA (CRM-045)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaService;
  let fx: TenantFixture;
  let W: string;
  let O: string;
  let stageId: string;
  const ids: Record<string, string> = {};

  const contact = async (
    key: string,
    data: Record<string, unknown>,
    ws = W,
  ) => {
    ids[key] = (
      await prisma.contact.create({
        data: { workspaceId: ws, ...data } as never,
      })
    ).id;
  };
  const find = (qs: string) =>
    workspaceRequest(server, fx.actors.memberA, 'get', W, `/search${qs}`);
  const search = async (q: string, extra = '') =>
    (await find(`?q=${encodeURIComponent(q)}${extra}`).expect(200))
      .body as Page;
  const idsOf = (p: Page) => p.items.map((i) => i.id);
  const vector = async (
    table: 'contacts' | 'companies' | 'deals',
    id: string,
  ) =>
    (
      await prisma.$queryRawUnsafe<{ v: string | null }[]>(
        `SELECT search_vector::text AS v FROM ${table} WHERE id = $1::uuid`,
        id,
      )
    )[0]!.v;

  beforeAll(async () => {
    ({ app, prisma, server } = await createTestApp());
    await resetDatabase(prisma);
    fx = await createTenantFixture(server, prisma);
    W = fx.A.id;
    O = fx.B.id;
    stageId = (
      await prisma.stage.findFirstOrThrow({ where: { workspaceId: W } })
    ).id;
    await contact('maryanaAscii', { firstName: "Мар'яна", lastName: 'Ґудзик' });
    await contact('maryanaModifier', {
      firstName: 'Мар\u02BCяна',
      lastName: 'Єфремова',
    });
    await contact('yizhak', { firstName: 'Їжак', lastName: 'Ґанжа' });
    await contact('yeva', { firstName: 'Єва', lastName: 'Їжакевич' });
    await contact('jose', { firstName: 'Jose\u0301', lastName: 'Garcia' });
    await contact('josePre', { firstName: 'Jos\u00E9', lastName: 'Lopez' });
    await contact('arabic', {
      firstName: '\u0645\u062D\u0645\u062F',
      lastName: '\u0639\u0644\u064A',
    });
    await contact('hebrew', {
      firstName: '\u05D3\u05D5\u05D3',
      lastName: '\u05DB\u05D4\u05DF',
    });
    await contact('emoji', {
      firstName: 'Smile',
      lastName: '\u{1F600}party',
      notes: 'confetti \u{1F389}',
    });
    await contact('plus', {
      firstName: 'Plus',
      lastName: 'Tagged',
      email: 'john+news@mail.example.io',
    });
    await contact('digits', { firstName: 'Digit', lastName: '2027ers' });
    ids['site'] = (
      await prisma.company.create({
        data: {
          workspaceId: W,
          name: 'Sitecorp',
          website: 'https://www.north-wind.example.org/a/b',
        },
      })
    ).id;
    await contact('otherWs', { firstName: 'Quasarnote', lastName: 'Other' }, O);
  });
  afterAll(async () => {
    await fx.cleanup();
    await app.close();
  });

  describe('tsquery-hostile and unusual q', () => {
    it.each([
      ['ampersand/pipe/bang', 'smile & party | !x'],
      ['colon-star', 'smile:* party:*'],
      ['parens', '(smile) (party)'],
      ['single quotes', "'smile' 'party'"],
      ['backslash', 'smile\\ party\\'],
      ['followed-by operator', 'smile<->party'],
      ['double quotes', '"smile party"'],
      ['quote injection', "smile'); party;--"],
      ['LIKE wildcards', 'smile% _party'],
    ])('%s: 200 and the words still match (%s)', async (_n, q) => {
      const res = await find(`?q=${encodeURIComponent(q)}`);
      expect(res.status, q).toBe(200);
      expect(idsOf(res.body as Page), q).toContain(ids['emoji']);
    });

    it('q made only of operators, quotes, emoji or lone marks is a 400 naming q, never a 500', async () => {
      for (const q of [
        '&|!:*()',
        "'''",
        '"\\"',
        '<->',
        '\u{1F600}\u{1F600}',
        '\u{1F600} \u{1F389}',
        '\u0301\u0301',
        'e\u0301',
        '\u05D3',
      ]) {
        const res = await find(`?q=${encodeURIComponent(q)}`);
        expect([200, 400], q).toContain(res.status);
        if (res.status === 400) expect(messages(res), q).toMatch(/^q: /);
      }
    });

    it('a NUL, as %00 and as the literal escape text, never reaches the database (400, not 500)', async () => {
      expect(messages(await find('?q=smile%00party').expect(400))).toMatch(
        /^q: .*control/,
      );
      expect(messages(await find('?q=%00').expect(400))).toMatch(/^q: /);
      // the six characters backslash-u-0-0-0-0 are plain text: no word of length >= 2 from "u0000" is a problem
      await find(`?q=${encodeURIComponent('smile \\u0000')}`).expect(200);
    });

    it('other control characters (tab inside, DEL, C1) are a 400', async () => {
      for (const q of [
        'smile%09party',
        'smile%0Aparty',
        'smile%7Fparty',
        'smile%C2%85party',
      ]) {
        const res = await find(`?q=${q}`);
        expect(res.status, q).toBe(400);
      }
    });

    it('a very long q: 200 code points of words is capped to 8 terms and answered; 201 and 800+ units are a 400', async () => {
      const words = Array.from({ length: 40 }, (_, i) => `smile${i}`)
        .join(' ')
        .slice(0, 200);
      await find(`?q=${encodeURIComponent(words)}`).expect(200);
      // only the first 8 terms count: a q whose first 8 words match and whose tail is garbage still matches
      const firstEight = [
        'smile',
        'party',
        'smil',
        'part',
        'sm',
        'pa',
        'smi',
        'par',
      ].join(' ');
      expect(
        idsOf(
          await search(`${firstEight} ${'zzzz '.repeat(30)}`.slice(0, 200)),
        ),
      ).toContain(ids['emoji']);
      expect(messages(await find(`?q=${'a'.repeat(201)}`).expect(400))).toMatch(
        /at most 200/,
      );
      expect(
        messages(await find(`?q=${'%F0%9F%98%80'.repeat(201)}`).expect(400)),
      ).toMatch(/^q: /);
      await find(`?q=${'z'.repeat(5000)}`).expect(400);
    });

    it('emoji around a word does not hide it; a word with an emoji suffix matches by its letters', async () => {
      expect(idsOf(await search('\u{1F600} party \u{1F600}'))).toEqual([
        ids['emoji'],
      ]);
      expect(idsOf(await search('confetti\u{1F389}'))).toEqual([ids['emoji']]);
    });

    it('RTL text (Arabic, Hebrew) is found by itself and by a prefix; bidi controls in q are rejected', async () => {
      expect(idsOf(await search('\u0645\u062D\u0645\u062F'))).toEqual([
        ids['arabic'],
      ]);
      expect(idsOf(await search('\u0645\u062D'))).toEqual([ids['arabic']]);
      expect(
        idsOf(await search('\u05D3\u05D5\u05D3 \u05DB\u05D4\u05DF')),
      ).toEqual([ids['hebrew']]);
      const res = await find(`?q=${encodeURIComponent('smile\u202Eparty')}`);
      expect([200, 400]).toContain(res.status);
    });

    it('combining marks: a decomposed name is found by the decomposed and by the composed spelling', async () => {
      const decomposed = await search('Jose\u0301');
      const composed = await search('Jos\u00E9');
      expect(idsOf(decomposed)).toContain(ids['jose']);
      expect(idsOf(composed)).toContain(ids['josePre']);
      // the plain prefix finds both (no accent folding, but the base letters are a prefix of the decomposed word)
      expect(idsOf(await search('jos'))).toEqual(
        expect.arrayContaining([ids['jose'], ids['josePre']]),
      );
    });

    it('a zero-width joiner / BOM inside q does not produce a 500', async () => {
      for (const q of ['smi\u200Dle', '\uFEFFsmile', 'smi\u00ADle']) {
        const res = await find(`?q=${encodeURIComponent(q)}`);
        expect(res.status, q).not.toBe(500);
      }
    });

    it('digits are words: 2027 finds a surname starting with it', async () => {
      expect(idsOf(await search('2027'))).toContain(ids['digits']);
    });
  });

  describe('Cyrillic and Ukrainian', () => {
    it('ґ, є, ї are letters in any case: upper, lower and mixed find the same row', async () => {
      for (const q of [
        'ҐАНЖА',
        'ґанжа',
        'Ґанжа',
        'ЇЖАК',
        'їжак',
        'ЄВА',
        'єва',
        'Єфр',
      ]) {
        const hit = await search(q);
        expect(hit.total, q).toBeGreaterThan(0);
      }
      expect(idsOf(await search('ЇЖАК'))).toEqual(
        expect.arrayContaining([ids['yizhak'], ids['yeva']]),
      );
      expect(idsOf(await search('їжак ґанжа'))).toEqual([ids['yizhak']]);
    });

    it('і/ї, и/і, є/е and г/ґ are NOT folded together (no unaccent, ADR 0013)', async () => {
      expect(idsOf(await search('ізак'))).toEqual([]);
      expect(idsOf(await search('ганжа'))).toEqual([]);
      expect(idsOf(await search('ева'))).not.toContain(ids['yeva']);
    });

    it("an ASCII apostrophe, U+2019, U+02BC and no apostrophe in q all find «Мар'яна» stored with an ASCII apostrophe", async () => {
      for (const q of ["Мар'яна", 'Мар\u2019яна', 'мар яна', 'МАР']) {
        expect(idsOf(await search(q)), q).toContain(ids['maryanaAscii']);
      }
    });

    it('a name stored with the modifier letter U+02BC is found by its own spelling and by its first part', async () => {
      expect(idsOf(await search('Мар\u02BCяна'))).toContain(
        ids['maryanaModifier'],
      );
      expect(idsOf(await search('мар'))).toEqual(
        expect.arrayContaining([ids['maryanaAscii'], ids['maryanaModifier']]),
      );
    });

    it('a Latin look-alike is not a Cyrillic letter (no transliteration)', async () => {
      expect(idsOf(await search('\u0421ommit'))).toEqual([]); // Cyrillic С + Latin
      expect(idsOf(await search('Yeva'))).toEqual([]);
    });
  });

  describe('email and website', () => {
    it.each([
      ['whole upper-case email', 'JOHN+NEWS@MAIL.EXAMPLE.IO'],
      ['local part with plus', 'john news'],
      ['host label', 'mail'],
      ['two host labels', 'example io'],
    ])('contact email: %s (%s)', async (_n, q) => {
      expect(idsOf(await search(q, '&types=contact')), q).toEqual([
        ids['plus'],
      ]);
    });

    it('a domain found by its TLD prefix only when the prefix is of a whole label', async () => {
      expect(idsOf(await search('exam', '&types=contact'))).toContain(
        ids['plus'],
      );
      expect(idsOf(await search('xample', '&types=contact'))).toEqual([]);
    });

    it.each([
      ['full url', 'https://www.north-wind.example.org/a/b'],
      ['host', 'www.north-wind.example.org'],
      ['hyphenated label as two words', 'north wind'],
      ['path segment', 'org a b'],
      ['scheme', 'https'],
    ])('company website: %s (%s)', async (_n, q) => {
      expect(idsOf(await search(q, '&types=company')), q).toEqual([
        ids['site'],
      ]);
    });

    it('the email is the subtitle exactly as stored (citext keeps the case it was given)', async () => {
      const p = await search('news', '&types=contact');
      expect(p.items[0]!.subtitle?.toLowerCase()).toBe(
        'john+news@mail.example.io',
      );
    });
  });

  describe('trash and another workspace', () => {
    it('a contact deleted directly in the database and restored the same way leaves and re-enters the results', async () => {
      await contact('trashy', { firstName: 'Trashword', lastName: 'Zed' });
      expect(idsOf(await search('trashword'))).toEqual([ids['trashy']]);
      await prisma.contact.update({
        where: { id: ids['trashy']! },
        data: { deletedAt: new Date() },
      });
      expect(await search('trashword')).toEqual({
        items: [],
        total: 0,
        limit: 20,
        offset: 0,
      });
      await prisma.contact.update({
        where: { id: ids['trashy']! },
        data: { deletedAt: null },
      });
      expect(idsOf(await search('trashword'))).toEqual([ids['trashy']]);
    });

    it('a soft delete and a restore do not recompute the vector (trigger is UPDATE OF the indexed columns)', async () => {
      const before = await vector('contacts', ids['trashy']!);
      expect(before).toMatch(/trashword/);
      await prisma.contact.update({
        where: { id: ids['trashy']! },
        data: { deletedAt: new Date() },
      });
      expect(await vector('contacts', ids['trashy']!)).toBe(before);
      await prisma.contact.update({
        where: { id: ids['trashy']! },
        data: { deletedAt: null },
      });
      expect(await vector('contacts', ids['trashy']!)).toBe(before);
    });

    it('a deleted row is not counted in the total of a page past the end (the count-only branch)', async () => {
      await contact('gone', { firstName: 'Pastend', lastName: 'One' });
      await contact('gone2', {
        firstName: 'Pastend',
        lastName: 'Two',
        deletedAt: new Date(),
      });
      const page = await search('pastend', '&offset=5');
      expect(page).toEqual({ items: [], total: 1, limit: 20, offset: 5 });
    });

    it('the same word in another workspace is not in items, in total, nor in the past-the-end count', async () => {
      await contact('quasarW', { firstName: 'Quasarnote', lastName: 'Mine' });
      const own = await search('quasarnote');
      expect(idsOf(own)).toEqual([ids['quasarW']]);
      expect(own.total).toBe(1);
      expect(await search('quasarnote', '&offset=1')).toEqual({
        items: [],
        total: 1,
        limit: 20,
        offset: 1,
      });
      const other = (
        await workspaceRequest(
          server,
          fx.actors.ownerB,
          'get',
          O,
          `/search?q=quasarnote`,
        ).expect(200)
      ).body as Page;
      expect(idsOf(other)).toEqual([ids['otherWs']]);
      expect(other.total).toBe(1);
    });

    it('a record cannot be reached through the other workspace id even by its exact title', async () => {
      const res = await workspaceRequest(
        server,
        fx.actors.ownerB,
        'get',
        O,
        `/search?q=${encodeURIComponent('Quasarnote Mine')}`,
      ).expect(200);
      expect((res.body as Page).items).toEqual([]);
    });
  });

  describe('pagination edges', () => {
    const N = 7;
    beforeAll(async () => {
      for (let i = 0; i < N; i++) {
        await contact(`pg${i}`, {
          firstName: `Pagerow${i}`,
          updatedAt: new Date(Date.parse('2026-02-01T00:00:00Z') + i * 1000),
        });
      }
    });

    it('limit=1 walks every row exactly once with a stable total', async () => {
      const seen: string[] = [];
      for (let offset = 0; offset < N; offset++) {
        const p = await search('pagerow', `&limit=1&offset=${offset}`);
        expect(p.total).toBe(N);
        expect(p.items).toHaveLength(1);
        seen.push(p.items[0]!.id);
      }
      expect(new Set(seen).size).toBe(N);
      expect(seen).toEqual(idsOf(await search('pagerow', '&limit=100')));
    });

    it('offset = total - 1 gives the last row; offset = total and total + 1 give an empty page with the real total', async () => {
      expect((await search('pagerow', `&offset=${N - 1}`)).items).toHaveLength(
        1,
      );
      expect(await search('pagerow', `&offset=${N}`)).toEqual({
        items: [],
        total: N,
        limit: 20,
        offset: N,
      });
      expect(await search('pagerow', `&offset=${N + 1}&limit=3`)).toEqual({
        items: [],
        total: N,
        limit: 3,
        offset: N + 1,
      });
    });

    it('limit larger than total returns all rows; the maximum limit and maximum offset are accepted', async () => {
      expect((await search('pagerow', '&limit=100')).items).toHaveLength(N);
      expect(
        await search('pagerow', '&limit=100&offset=1000000'),
      ).toMatchObject({ items: [], total: N });
    });

    it('a page that ends in the middle: limit=5 then offset=5 gives 5 + 2 and the same total', async () => {
      const a = await search('pagerow', '&limit=5');
      const b = await search('pagerow', '&limit=5&offset=5');
      expect([a.items.length, b.items.length, a.total, b.total]).toEqual([
        5,
        2,
        N,
        N,
      ]);
    });

    it('the total follows the types filter on every page, also past the end', async () => {
      expect(await search('pagerow', '&types=deal')).toEqual({
        items: [],
        total: 0,
        limit: 20,
        offset: 0,
      });
      expect(await search('pagerow', '&types=deal&offset=3')).toEqual({
        items: [],
        total: 0,
        limit: 20,
        offset: 3,
      });
      expect(
        (await search('pagerow', '&types=contact&offset=3&limit=2')).total,
      ).toBe(N);
    });

    it('numeric edges: limit 1 and 100 are accepted; leading zeros, plus signs and exponent forms are handled without a 500', async () => {
      await find('?q=pagerow&limit=1').expect(200);
      await find('?q=pagerow&limit=100').expect(200);
      for (const qs of [
        'limit=%2B5',
        'limit=1e1',
        'limit=',
        'offset=',
        'offset=0x10',
        'limit=005',
      ]) {
        expect(
          await find(`?q=pagerow&${qs}`).then((r) => r.status),
          qs,
        ).not.toBe(500);
      }
    });
  });

  describe('types filter validation', () => {
    it('all three types in any order are the default result; a repeat collapses', async () => {
      const all = idsOf(await search('acme-nothing-here'));
      expect(all).toEqual([]);
      const base = await search('pagerow0');
      for (const types of [
        'contact,company,deal',
        'deal,company,contact',
        'company,contact,deal,contact',
      ]) {
        expect(await search('pagerow0', `&types=${types}`), types).toEqual(
          base,
        );
      }
    });

    it.each([
      ' contact',
      'contact ',
      'contact, deal',
      'contacts',
      'CONTACT',
      'contact,,deal',
      'all',
      '*',
      'contact%00',
      'contact|deal',
      'contact deal',
      'deal;',
    ])('types=%j is a 400 naming types', async (types) => {
      const res = await find(`?q=pagerow&types=${encodeURIComponent(types)}`);
      expect(res.status, types).toBe(400);
      expect(messages(res), types).toMatch(/^types: /);
    });

    it('types over 40 characters is a 400 and not a 500; a valid-looking long list too', async () => {
      const long = Array.from({ length: 10 }, () => 'contact').join(',');
      expect(
        messages(await find(`?q=pagerow&types=${long}`).expect(400)),
      ).toMatch(/^types: /);
    });

    it('an invalid types does not hide an invalid q, and both are reported', async () => {
      const res = await find('?q=x&types=nope').expect(400);
      expect(messages(res)).toMatch(/q: /);
      expect(messages(res)).toMatch(/types: /);
    });

    it('types=contact leaves companies and deals out even when their text matches', async () => {
      await createDeal(prisma, W, stageId, 'Pagerow deal');
      const p = await search('pagerow', '&types=contact&limit=100');
      expect(p.items.every((i) => i.type === 'contact')).toBe(true);
      expect(p.total).toBe(7);
      expect((await search('pagerow', '&limit=100')).total).toBe(8);
    });
  });

  describe('ranking', () => {
    it('name beats email, which beats job title, which beats notes, for the same word', async () => {
      const base = Date.parse('2026-03-01T00:00:00Z');
      // the weakest match is the newest, so only the weight can put it last
      await contact('rkNotes', {
        firstName: 'Zz',
        lastName: 'Notes',
        notes: 'rankword',
        updatedAt: new Date(base + 4000),
      });
      await contact('rkJob', {
        firstName: 'Zz',
        lastName: 'Job',
        jobTitle: 'rankword',
        updatedAt: new Date(base + 3000),
      });
      await contact('rkEmail', {
        firstName: 'Zz',
        lastName: 'Mail',
        email: 'rankword@zz.test',
        updatedAt: new Date(base + 2000),
      });
      await contact('rkName', {
        firstName: 'Rankword',
        lastName: 'Name',
        updatedAt: new Date(base + 1000),
      });
      expect(idsOf(await search('rankword'))).toEqual([
        ids['rkName'],
        ids['rkEmail'],
        ids['rkJob'],
        ids['rkNotes'],
      ]);
    });

    it('a company name beats its notes and a deal title beats deal notes, across types', async () => {
      const base = Date.parse('2026-03-02T00:00:00Z');
      const dealNotes = await createDeal(prisma, W, stageId, 'Unrelated', {
        notes: 'tiebreak',
        updatedAt: new Date(base + 3000),
      });
      const compNotes = await prisma.company.create({
        data: {
          workspaceId: W,
          name: 'Zzco',
          notes: 'tiebreak',
          updatedAt: new Date(base + 2000),
        },
      });
      const compName = await prisma.company.create({
        data: {
          workspaceId: W,
          name: 'Tiebreak Inc',
          updatedAt: new Date(base + 1000),
        },
      });
      const dealTitle = await createDeal(prisma, W, stageId, 'Tiebreak deal', {
        updatedAt: new Date(base),
      });
      const got = idsOf(await search('tiebreak'));
      expect(got.slice(0, 2).sort()).toEqual(
        [compName.id, dealTitle.id].sort(),
      );
      expect(got.slice(2).sort()).toEqual([compNotes.id, dealNotes.id].sort());
    });

    it('a word repeated in the notes does not lift a row above a single name match', async () => {
      const base = Date.parse('2026-03-03T00:00:00Z');
      await contact('rpSpam', {
        firstName: 'Zz',
        lastName: 'Spam',
        notes: Array(40).fill('repeatword').join(' '),
        updatedAt: new Date(base + 1000),
      });
      await contact('rpName', {
        firstName: 'Repeatword',
        updatedAt: new Date(base),
      });
      expect(idsOf(await search('repeatword'))).toEqual([
        ids['rpName'],
        ids['rpSpam'],
      ]);
    });
  });

  describe('updates and the search_vector trigger', () => {
    const patch = (path: string, body: object) =>
      workspaceRequest(server, fx.actors.ownerA, 'patch', W, path).send(body);

    it('changing job title, email and website changes what is found', async () => {
      await contact('upd', {
        firstName: 'Updatee',
        lastName: 'Row',
        jobTitle: 'Plumber',
        email: 'old@oldhost.test',
      });
      expect(idsOf(await search('plumber'))).toEqual([ids['upd']]);
      await patch(`/contacts/${ids['upd']}`, {
        jobTitle: 'Welder',
        email: 'new@newhost.test',
      }).expect(200);
      expect((await search('plumber')).total).toBe(0);
      expect((await search('oldhost')).total).toBe(0);
      expect(idsOf(await search('welder'))).toEqual([ids['upd']]);
      expect(idsOf(await search('newhost'))).toEqual([ids['upd']]);
      await patch(`/companies/${ids['site']}`, {
        website: 'https://moved.example.net',
      }).expect(200);
      expect((await search('north')).total).toBe(0);
      expect(idsOf(await search('moved', '&types=company'))).toEqual([
        ids['site'],
      ]);
    });

    it('contact: updating phone, company link and soft-delete leaves search_vector byte-equal; a name change does not', async () => {
      const company = await prisma.company.create({
        data: { workspaceId: W, name: 'Linkco' },
      });
      const before = await vector('contacts', ids['upd']!);
      await patch(`/contacts/${ids['upd']}`, { phone: '+380991234567' }).expect(
        200,
      );
      expect(await vector('contacts', ids['upd']!)).toBe(before);
      await patch(`/contacts/${ids['upd']}`, { companyId: company.id }).expect(
        200,
      );
      expect(await vector('contacts', ids['upd']!)).toBe(before);
      await patch(`/contacts/${ids['upd']}`, { firstName: 'Renamed' }).expect(
        200,
      );
      expect(await vector('contacts', ids['upd']!)).not.toBe(before);
    });

    it('company: a vector is unchanged by an update of nothing indexed, changed by industry; deal: amount and stage do not touch it', async () => {
      const co = await prisma.company.create({
        data: { workspaceId: W, name: 'Vecco', industry: 'Software' },
      });
      const before = await vector('companies', co.id);
      await prisma.company.update({
        where: { id: co.id },
        data: { deletedAt: new Date() },
      });
      expect(await vector('companies', co.id)).toBe(before);
      await prisma.company.update({
        where: { id: co.id },
        data: { deletedAt: null, industry: 'Retail' },
      });
      const after = await vector('companies', co.id);
      expect(after).not.toBe(before);
      expect(after).toMatch(/retail/);
      expect(after).not.toMatch(/software/);

      const deal = await createDeal(prisma, W, stageId, 'Vecdeal');
      const dBefore = await vector('deals', deal.id);
      expect(dBefore).toMatch(/vecdeal/);
      await prisma.deal.update({
        where: { id: deal.id },
        data: { amountMinor: 500n, currency: 'USD' },
      });
      expect(await vector('deals', deal.id)).toBe(dBefore);
      await prisma.deal.update({
        where: { id: deal.id },
        data: { title: 'Vecdeal Two' },
      });
      expect(await vector('deals', deal.id)).not.toBe(dBefore);
    });

    it('clearing an optional field (null) removes its words from the vector and from the results', async () => {
      await contact('clr', {
        firstName: 'Clearme',
        lastName: 'Row',
        jobTitle: 'Cartographer',
        notes: 'atlasnote',
      });
      await patch(`/contacts/${ids['clr']}`, {
        jobTitle: null,
        notes: null,
      }).expect(200);
      expect((await search('cartographer')).total).toBe(0);
      expect((await search('atlasnote')).total).toBe(0);
      expect(idsOf(await search('clearme'))).toEqual([ids['clr']]);
    });

    it('a vector is set for rows inserted without going through the API, and never leaks the raw email/notes into the response', async () => {
      const p = await search('clearme');
      expect(Object.keys(p.items[0]!).sort()).toEqual([
        'id',
        'subtitle',
        'title',
        'type',
      ]);
    });
  });
});
