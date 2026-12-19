// Deterministic bulk seed for the CRM-045 full-text-search measurements (docs/work/CRM-045-full-text-search/perf.md).
//
//   PERF_SEED=1 pnpm --filter @crm/api exec tsx scripts/seed-search-perf.ts          # seed
//   PERF_SEED=1 pnpm --filter @crm/api exec tsx scripts/seed-search-perf.ts --reset  # remove ONLY the seeded data
//
// A local developer tool, never part of CI or the test suites (the file is neither *.spec.ts nor *.int-spec.ts and
// lives outside src/ and test/). It refuses to run unless the database host is local, CI is unset and PERF_SEED=1.
// All seeded rows hang off workspaces named `perf-*` and the owner `perf-owner@example.test`; --reset deletes only those.
import pg from 'pg';

const OWNER_EMAIL = 'perf-owner@example.test';
const BIG = 'perf-big';
const SMALL_COUNT = 15;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Throws unless it is safe to run: local host, not a *_test database, not CI, explicit opt-in. */
export function assertPerfSeedAllowed(env: NodeJS.ProcessEnv): URL {
  const raw = env['DATABASE_URL'];
  if (!raw) throw new Error('DATABASE_URL is not set');
  const url = new URL(raw);
  if (!LOCAL_HOSTS.has(url.hostname)) throw new Error(`refusing to seed: host "${url.hostname}" is not local`);
  if (env['CI']) throw new Error('refusing to seed: CI is set');
  if (env['PERF_SEED'] !== '1') throw new Error('refusing to seed: set PERF_SEED=1');
  if (url.pathname.replace(/^\//, '').endsWith('_test')) throw new Error('refusing to seed: this is a test database');
  return url;
}

// [Cyrillic or Latin display name, ASCII slug used in emails]
const UK_FIRST: [string, string][] = [
  ['Іван', 'ivan'], ['Петро', 'petro'], ['Олександр', 'oleksandr'], ['Андрій', 'andrii'], ['Богдан', 'bohdan'],
  ['Володимир', 'volodymyr'], ['Дмитро', 'dmytro'], ['Євген', 'yevhen'], ['Ігор', 'ihor'], ['Максим', 'maksym'],
  ['Микола', 'mykola'], ['Олег', 'oleh'], ['Роман', 'roman'], ['Сергій', 'serhii'], ['Тарас', 'taras'],
  ['Юрій', 'yurii'], ['Марія', 'maria'], ['Олена', 'olena'], ['Наталія', 'nataliia'], ['Оксана', 'oksana'],
  ['Тетяна', 'tetiana'], ['Ірина', 'iryna'], ['Світлана', 'svitlana'], ['Юлія', 'yuliia'], ['Анна', 'anna'],
  ['Катерина', 'kateryna'], ['Людмила', 'liudmyla'], ['Ольга', 'olha'], ['Вікторія', 'viktoriia'], ['Дарина', 'daryna'],
  ['Мар’яна', 'mariana'], ['Мирослав', 'myroslav'], ['Ярослав', 'yaroslav'], ['Василь', 'vasyl'], ['Віталій', 'vitalii'],
  ['Георгій', 'heorhii'], ['Денис', 'denys'], ['Захар', 'zakhar'], ['Лариса', 'larysa'], ['Надія', 'nadiia'],
];
const EN_FIRST = [
  'John', 'Mark', 'Michael', 'David', 'James', 'Robert', 'William', 'Thomas', 'Daniel', 'Matthew', 'Andrew', 'Peter',
  'Paul', 'George', 'Henry', 'Edward', 'Oliver', 'Jack', 'Harry', 'Charlie', 'Mary', 'Emma', 'Olivia', 'Sophia',
  'Isabella', 'Mia', 'Charlotte', 'Amelia', 'Harper', 'Evelyn', 'Abigail', 'Emily', 'Ella', 'Madison', 'Scarlett',
  'Victoria', 'Grace', 'Chloe', 'Lily', 'Hannah',
];
const UK_LAST: [string, string][] = [
  ['Петренко', 'petrenko'], ['Коваленко', 'kovalenko'], ['Шевченко', 'shevchenko'], ['Бондаренко', 'bondarenko'],
  ['Мельник', 'melnyk'], ['Ткаченко', 'tkachenko'], ['Кравченко', 'kravchenko'], ['Коваль', 'koval'],
  ['Олійник', 'oliinyk'], ['Мороз', 'moroz'], ['Лисенко', 'lysenko'], ['Ковальчук', 'kovalchuk'],
  ['Петрик', 'petryk'], ['Петренко-Ко', 'petrenko-ko'], ['Гриценко', 'hrytsenko'], ['Савченко', 'savchenko'],
  ['Руденко', 'rudenko'], ['Марченко', 'marchenko'], ['Мазур', 'mazur'], ['Майборода', 'maiboroda'],
  ['Левченко', 'levchenko'], ['Іваненко', 'ivanenko'], ['Тимошенко', 'tymoshenko'], ['Павленко', 'pavlenko'],
  ['Гончаренко', 'honcharenko'], ['Клименко', 'klymenko'], ['Мартинюк', 'martyniuk'], ['Романюк', 'romaniuk'],
  ['Яремчук', 'yaremchuk'], ['Данилюк', 'danyliuk'], ['Козак', 'kozak'], ['Поліщук', 'polishchuk'],
  ['Захарченко', 'zakharchenko'], ['Мирошниченко', 'myroshnychenko'], ['Назаренко', 'nazarenko'],
  ['Власенко', 'vlasenko'], ['Литвин', 'lytvyn'], ['Руденко-Мазур', 'rudenko-mazur'], ['Сидоренко', 'sydorenko'],
  ['Дорошенко', 'doroshenko'],
];
const EN_LAST = [
  'Smith', 'Johnson', 'Williams', 'Brown', 'Jones', 'Miller', 'Davis', 'Garcia', 'Wilson', 'Anderson', 'Taylor',
  'Thomas', 'Moore', 'Martin', 'Jackson', 'Thompson', 'White', 'Lopez', 'Lee', 'Harris', 'Clark', 'Lewis', 'Robinson',
  'Walker', 'Young', 'Allen', 'King', 'Wright', 'Scott', 'Torres', 'Nguyen', 'Hill', 'Flores', 'Green', 'Adams',
  'Nelson', 'Baker', 'Hall', 'Rivera', 'Campbell',
];
const DOMAINS = Array.from({ length: 50 }, (_, k) => `${['acme', 'globex', 'initech', 'umbrella', 'hooli'][k % 5]}${k}.example.com`);
const SYL_LAT = ['ma', 'ko', 'ri', 'ta', 've', 'lo', 'sa', 'ne', 'du', 'pi', 'ba', 'ze', 'fu', 'hi', 'jo'];
const SYL_CYR = ['ма', 'ко', 'ри', 'та', 'ве', 'ло', 'са', 'не', 'ду', 'пі', 'ба', 'зе', 'фу', 'хі', 'йо'];
const ORG = ['Альфа', 'Омега', 'Dnipro', 'Karpaty', 'Zenith', 'Нова', 'Prime', 'Лідер', 'Vertex', 'Супутник', 'Nimbus', 'Delta'];
const ORG_SUFFIX = ['Group', 'Solutions', 'ТОВ', 'LLC', 'Systems', 'Трейд', 'Logistics', 'Технології'];
const ORG_SLUG = ['alfa', 'omega', 'dnipro', 'karpaty', 'zenith', 'nova', 'prime', 'lider', 'vertex', 'sputnik', 'nimbus', 'delta'];
const INDUSTRIES = ['software', 'retail', 'logistics', 'finance', 'healthcare', 'education', 'energy', 'media', 'travel', 'food', 'construction', 'legal'];
const DEAL_VERB = ['Supply', 'Постачання', 'Renewal', 'Продовження', 'Upgrade', 'Пілот', 'Audit', 'Інтеграція'];
const DEAL_NOUN = ['licenses', 'обладнання', 'support', 'сервісу', 'platform', 'проєкту', 'hardware', 'послуг'];

/** 300-word vocabulary built from syllables (half Latin, half Cyrillic); a word never equals a marker word. */
const vocab = (): string[] => {
  const out: string[] = [];
  for (let k = 0; k < 300; k++) {
    const syl = k % 2 === 0 ? SYL_LAT : SYL_CYR;
    out.push(syl[k % 15]! + syl[Math.floor(k / 15) % 15]! + syl[(k * 7 + 3) % 15]!);
  }
  return out;
};

/** One workspace-sized batch of rows for the three tables; `$1..$9` are the dictionaries (see runBatch). */
async function seedWorkspace(
  client: pg.PoolClient,
  wsId: string,
  n: { contacts: number; companies: number; deals: number },
  opts: { kind: 'big' | 'small'; index: number },
): Promise<void> {
  const dict = [
    UK_FIRST.map((x) => x[0]), // $1
    UK_FIRST.map((x) => x[1]), // $2
    EN_FIRST, // $3
    UK_LAST.map((x) => x[0]), // $4
    UK_LAST.map((x) => x[1]), // $5
    EN_LAST, // $6
    DOMAINS, // $7
    vocab(), // $8
  ];
  const big = opts.kind === 'big';
  // notes: ~25 words; markers force notes. Markers: кенгуру 10 contacts of W; quokka 5 of W and 5 000 of the others.
  const kangaroo = `(${big} AND i % 997 = 0 AND i / 997 BETWEEN 1 AND 10)`;
  const quokka = big
    ? `(i % 1009 = 0 AND i / 1009 BETWEEN 1 AND 5)`
    : `(i % 30 = 0 OR (i = 1 AND ${opts.index} <= 5))`;
  const notesWith = (vocabParam: string) =>
    `array_to_string(ARRAY(SELECT (${vocabParam}::text[])[((i * 7 + j * 13) % 300) + 1] FROM generate_series(1, 25) j), ' ')`;
  const notesExpr = notesWith('$8');

  // contacts
  await client.query(
    `INSERT INTO contacts (workspace_id, first_name, last_name, email, job_title, notes, created_at, updated_at, deleted_at)
     SELECT $9::uuid,
       f.first,
       f.last,
       lower(f.first_slug || '.' || f.last_slug || i || '@' || ($7::text[])[(i % 50) + 1]),
       CASE WHEN i % 3 = 0 THEN ($8::text[])[(i % 300) + 1] || ' ' || ($8::text[])[((i * 3) % 300) + 1] END,
       CASE WHEN i % 10 < 3 OR ${kangaroo} OR ${quokka}
            THEN ${notesExpr} || CASE WHEN ${kangaroo} THEN ' кенгуру' WHEN ${quokka} THEN ' quokka' ELSE '' END END,
       now() - make_interval(mins => i % 5000), now() - make_interval(mins => (i * 3) % 5000),
       CASE WHEN i % 20 = 0 AND NOT ${kangaroo} AND NOT ${quokka} THEN now() END
     FROM generate_series(1, $10::int) i
     CROSS JOIN LATERAL (SELECT
       CASE WHEN i % 2 = 0 THEN ($1::text[])[(((i / 2) * 7919) % 40) + 1] ELSE ($3::text[])[(((i / 2) * 7919) % 40) + 1] END AS first,
       CASE WHEN i % 2 = 0 THEN ($2::text[])[(((i / 2) * 7919) % 40) + 1] ELSE ($3::text[])[(((i / 2) * 7919) % 40) + 1] END AS first_slug,
       CASE WHEN i % 2 = 0 THEN ($4::text[])[(((i / 2) * 31 + (i / 80) * 17) % 40) + 1] ELSE ($6::text[])[(((i / 2) * 31 + (i / 80) * 17) % 40) + 1] END AS last,
       CASE WHEN i % 2 = 0 THEN ($5::text[])[(((i / 2) * 31 + (i / 80) * 17) % 40) + 1] ELSE ($6::text[])[(((i / 2) * 31 + (i / 80) * 17) % 40) + 1] END AS last_slug
     ) f`,
    [...dict, wsId, n.contacts],
  );

  // companies
  await client.query(
    `INSERT INTO companies (workspace_id, name, website, industry, notes, created_at, updated_at, deleted_at)
     SELECT $6::uuid,
       ($1::text[])[(i % 12) + 1] || ' ' || ($2::text[])[((i / 12) % 8) + 1] || ' ' || i,
       'https://www.' || ($3::text[])[(i % 12) + 1] || i || '.example.com',
       ($4::text[])[(i % 12) + 1],
       CASE WHEN i % 10 < 3 THEN ${notesWith('$5')} END,
       now() - make_interval(mins => i % 5000), now() - make_interval(mins => (i * 3) % 5000),
       CASE WHEN i % 20 = 0 THEN now() END
     FROM generate_series(1, $7::int) i`,
    [ORG, ORG_SUFFIX, ORG_SLUG, INDUSTRIES, vocab(), wsId, n.companies],
  );

  // pipeline + stages (deals need a stage of the same workspace and pipeline)
  const pipeline = await client.query<{ id: string }>(
    `INSERT INTO pipelines (workspace_id, name) VALUES ($1, 'Sales') RETURNING id`,
    [wsId],
  );
  const pipelineId = pipeline.rows[0]!.id;
  const stages = await client.query<{ id: string }>(
    `INSERT INTO stages (workspace_id, pipeline_id, name, type, position) VALUES ($1, $2, 'Lead', 'open', 0), ($1, $2, 'Won', 'won', 1) RETURNING id`,
    [wsId, pipelineId],
  );
  const stageIds = stages.rows.map((r) => r.id);

  // deals
  await client.query(
    `INSERT INTO deals (workspace_id, pipeline_id, stage_id, title, notes, created_at, updated_at, deleted_at)
     SELECT $5::uuid, $7::uuid, ($8::uuid[])[(i % 2) + 1],
       ($1::text[])[(i % 8) + 1] || ' ' || ($2::text[])[((i / 8) % 8) + 1] || ' ' || ($3::text[])[(i % 40) + 1] || ' ' || i,
       CASE WHEN i % 10 < 3 THEN ${notesWith('$4')} END,
       now() - make_interval(mins => i % 5000), now() - make_interval(mins => (i * 3) % 5000),
       CASE WHEN i % 20 = 0 THEN now() END
     FROM generate_series(1, $6::int) i`,
    [DEAL_VERB, DEAL_NOUN, EN_LAST, vocab(), wsId, n.deals, pipelineId, stageIds],
  );
}

async function reset(pool: pg.Pool): Promise<void> {
  // Only workspaces with the perf name pattern AND a membership of the perf owner: a developer's own workspace that happens
  // to be called `perf-big` is never touched (code review PR #22).
  const found = await pool.query<{ id: string }>(
    `SELECT DISTINCT w.id FROM workspaces w
       JOIN memberships m ON m.workspace_id = w.id
       JOIN users u ON u.id = m.user_id
      WHERE u.email = $1 AND (w.name = $2 OR w.name ~ '^perf-[0-9]{2}$')`,
    [OWNER_EMAIL, BIG],
  );
  const ids = found.rows.map((r) => r.id);
  for (const table of ['deals', 'contacts', 'companies', 'stages', 'pipelines', 'memberships']) {
    const r = await pool.query(`DELETE FROM ${table} WHERE workspace_id = ANY($1::uuid[])`, [ids]);
    console.log(`deleted ${r.rowCount} from ${table}`);
  }
  const w = await pool.query(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [ids]);
  console.log(`deleted ${w.rowCount} workspaces`);
  const u = await pool.query(`DELETE FROM users WHERE email = $1`, [OWNER_EMAIL]);
  console.log(`deleted ${u.rowCount} users`);
}

async function main(): Promise<void> {
  const url = assertPerfSeedAllowed(process.env);
  // No statement timeout: bulk inserts run for a while.
  const pool = new pg.Pool({ connectionString: url.toString(), max: 1, statement_timeout: 0 });
  try {
    if (process.argv.includes('--reset')) {
      await reset(pool);
      return;
    }
    const existing = await pool.query(`SELECT 1 FROM workspaces WHERE name = '${BIG}' OR name ~ '^perf-[0-9]{2}$' LIMIT 1`);
    if (existing.rowCount) throw new Error('perf data already exists: run with --reset first');
    const started = Date.now();
    const owner = await pool.query<{ id: string }>(`INSERT INTO users (email) VALUES ($1) RETURNING id`, [OWNER_EMAIL]);
    const ownerId = owner.rows[0]!.id;
    const plan: { name: string; kind: 'big' | 'small'; index: number; n: { contacts: number; companies: number; deals: number } }[] = [
      { name: BIG, kind: 'big', index: 0, n: { contacts: 50_000, companies: 10_000, deals: 20_000 } },
      ...Array.from({ length: SMALL_COUNT }, (_, k) => ({
        name: `perf-${String(k + 1).padStart(2, '0')}`,
        kind: 'small' as const,
        index: k + 1,
        n: { contacts: 10_000, companies: 2_000, deals: 4_000 },
      })),
    ];
    for (const w of plan) {
      const client = await pool.connect();
      try {
        const ws = await client.query<{ id: string }>(`INSERT INTO workspaces (name) VALUES ($1) RETURNING id`, [w.name]);
        const wsId = ws.rows[0]!.id;
        await client.query(`INSERT INTO memberships (user_id, workspace_id, role) VALUES ($1, $2, 'owner')`, [ownerId, wsId]);
        await seedWorkspace(client, wsId, w.n, { kind: w.kind, index: w.index });
      } finally {
        client.release();
      }
      console.log(`seeded ${w.name} (${Math.round((Date.now() - started) / 1000)} s)`);
    }
    for (const t of ['contacts', 'companies', 'deals']) await pool.query(`VACUUM ANALYZE ${t}`);
    console.log(`done in ${Math.round((Date.now() - started) / 1000)} s`);
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    await main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
