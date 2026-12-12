# CRM-001 — Log

## [CRM-001] [@qa-engineer] [DONE] — 2026-12-12 19:49

**Що зроблено:**
- Відтворено баг на свіжому `pnpm install --frozen-lockfile`: build, typecheck, test, test:e2e падають (8 помилок TS2307/TS7006; обидва test suite не завантажуються — 0 тестів).
- Через grep усіх не-відносних імпортів у `apps/api/src` і `apps/api/test` складено точний перелік відсутніх пакетів:
  - dependencies: `@nestjs/config`, `@nestjs/swagger`, `zod`, `helmet`, `cookie-parser`;
  - devDependencies: `@types/cookie-parser` (helmet/zod/@nestjs/* мають вбудовані типи; `express` імпортується лише як type, покрито `@types/express`).
- Підтверджено, що решта пакетів із `scripts/setup.cmd` (`@nestjs/jwt`, `@nestjs/throttler`, `argon2`, `@prisma/client`, `@prisma/adapter-pg`, `pg`, `prisma`, `@types/pg`, `dotenv`) кодом не імпортуються — додавати не можна.
- Сформульовано AC-1…AC-6 (Given/When/Then): свіжий install, 5/5 перевірок, 4/4 юніт + 3/3 e2e, мінімальний скоуп diff.

**Артефакти:**
- `docs/work/CRM-001-missing-deps/qa-report.md` — відтворення, відсутні пакети, AC, матриця, ризики, вердикт.

**Перевірки (до фіксу):**
| Команда | Результат |
| --- | --- |
| `pnpm install --frozen-lockfile` | ✅ pass |
| `pnpm build` | ❌ fail — 7× TS2307 (`@nestjs/config`, `@nestjs/swagger`, `zod`, `helmet`, `cookie-parser`) + TS7006 |
| `pnpm typecheck` | ❌ fail — ті самі 8 помилок |
| `pnpm lint` | ✅ pass (хибно-зелений: oxlint не ловить нерозв'язані імпорти) |
| `pnpm test` | ❌ fail — `Cannot find package 'zod'`, 0/4 тестів |
| `pnpm test:e2e` | ❌ fail — `Cannot find package '@nestjs/config'`, 0/3 тестів |

**Відкриті питання / ризики:**
- Lint не є воротами для цього класу багів — у CI (CRM-003) build/typecheck обов'язкові.
- E2E потребує `.env` (`DATABASE_URL`, `JWT_*_SECRET`) — локально є, у CI не буде (CRM-003).
- Локальний Node v22.23.5 замість орієнтиру 24 — перевірити `engines` нових пакетів після `pnpm add`.
- Продакшн-код і `package.json` не змінювались.

**Наступний крок:** @backend-developer — `pnpm --filter @crm/api add @nestjs/config @nestjs/swagger zod helmet cookie-parser` і `pnpm --filter @crm/api add -D @types/cookie-parser` (оновити lockfile), без правок `src/`; довести 5/5 зелених за AC-1…AC-6 з `qa-report.md`.

## [CRM-001] [@backend-developer] [DONE] — 2026-12-12 19:50

**Що зроблено:**
- `pnpm --filter @crm/api add @nestjs/config @nestjs/swagger zod helmet cookie-parser` і `pnpm --filter @crm/api add -D @types/cookie-parser`.
- Розв'язані версії: `@nestjs/config@^12.1.1`, `@nestjs/swagger@^12.1.3`, `zod@^4.6.7`, `helmet@^9.0.0`, `cookie-parser@^1.4.7`, `@types/cookie-parser@^1.4.10`.
- Сумісність із NestJS 12: pnpm не видав жодного peer-dependency попередження. Перевірено вручну:
  `@nestjs/config` peer `@nestjs/common ^11 || ^12`, `rxjs ^7.1`; `@nestjs/swagger` peer `@nestjs/common ^12`, `@nestjs/core ^12`, `reflect-metadata ^0.2`, `typescript ^5.5 || ^6`
  (`class-transformer`, `class-validator`, `@fastify/static` — optional peers, не потрібні з Zod). Підбирати інші мажорні версії не довелось.
- `engines` під локальний Node v22.23.5: `helmet@9` — `>=22.0.0`, `@nestjs/swagger` — `^20.19 || >=22.12` → сумісно (і з Node 24).
- Код у `apps/api/src` і `apps/api/test` не змінювався; TS7006 у `env.schema.ts` зник завдяки типам `zod`.
- Коміт `97ca76b` — `fix(api): add missing runtime dependencies [CRM-001]` (лише `apps/api/package.json` + `pnpm-lock.yaml`), не запушено.

**Артефакти:**
- `apps/api/package.json` — +5 dependencies, +1 devDependency
- `pnpm-lock.yaml` — оновлено тим самим комітом

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm install --frozen-lockfile` | ✅ pass (`Lockfile is up to date`; лише попередження `Ignored build scripts: @scarf/scarf, esbuild`) |
| `pnpm build` | ✅ pass (exit 0) |
| `pnpm typecheck` | ✅ pass (exit 0) |
| `pnpm lint` | ✅ pass (exit 0, без попереджень) |
| `pnpm test` | ✅ pass — `Test Files 1 passed (1)`, `Tests 4 passed (4)` |
| `pnpm test:e2e` | ✅ pass — `Test Files 1 passed (1)`, `Tests 3 passed (3)` |

**AC → результат:**
| AC | Перевірка | Результат |
| --- | --- | --- |
| AC-1 | `pnpm install --frozen-lockfile` | ✅ exit 0 |
| AC-2 | `pnpm build`, `pnpm typecheck` | ✅ exit 0, без TS2307/TS7006/TS7016 |
| AC-3 | `pnpm lint` | ✅ exit 0, без нових попереджень |
| AC-4 | `src/config/env.schema.spec.ts` | ✅ 4/4 |
| AC-5 | `test/app.e2e-spec.ts` | ✅ 3/3 |
| AC-6 | `git show --stat 97ca76b` | ✅ лише `apps/api/package.json` + `pnpm-lock.yaml`; рівно 5 deps + 1 devDep; пакетів зі списку «НЕ додавати» немає; `src/` не змінено |

**Відкриті питання / ризики:**
- Нова позиція в `Ignored build scripts`: `@scarf/scarf@1.4.0` (телеметрія-postinstall, транзитивно від `@nestjs/swagger`) — ігнорування бажане, на роботу не впливає.
- `zod` 4 і `helmet` 9 — актуальні мажорні версії; `helmet@9` вимагає Node ≥ 22.
- `docs/team/BACKLOG.md` змінений у робочому дереві не мною (оркестратор) — не комітився. `.env` ігнорується git.

**Наступний крок:** @code-reviewer — рев'ю коміту `97ca76b` (скоуп залежностей, lockfile), далі повторна перевірка AC від @qa-engineer за потреби.

## [CRM-001] [@code-reviewer] [APPROVED] — 2026-12-12 19:52

**Що зроблено:**
- Рев'ю коміту `97ca76b` проти `0aadfee`: змінено лише `apps/api/package.json` і `pnpm-lock.yaml`; `src/` і `test/` не зачеплено.
- `package.json`: +5 dependencies (`@nestjs/config`, `@nestjs/swagger`, `zod`, `helmet`, `cookie-parser`) і +1 devDependency (`@types/cookie-parser`) — кожен має реальний імпорт у коді, секції правильні, пакетів майбутніх майлстоунів немає. Peer-діапазони сумісні з `@nestjs/common`/`core@12.6.3`.
- `pnpm-lock.yaml`: diff суто адитивний (0 видалених рядків) — версії наявних пакетів не змінились; нові лише 6 прямих пакетів і їхні транзитивні залежності.
- Знахідки: 0 blocker, 0 major, 2 minor (`scripts/setup.cmd` досі робить `pnpm add` для 5 вже доданих і 9 майбутніх пакетів — ризик повторення бага; немає `engines` при `helmet@9` → Node ≥ 22), 3 nit (транзитивні дублікати `es-toolkit`/`dotenv`; правило додавання залежностей не описане в README, BACKLOG досі посилається на `setup.cmd`; lint хибно-зелений для цього класу багів).

**Артефакти:**
- `docs/work/CRM-001-missing-deps/code-review.md` — що добре, таблиця знахідок, перевірки, вердикт approve.

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm install --frozen-lockfile` | ✅ pass |
| `pnpm typecheck` | ✅ pass (exit 0) |
| `pnpm lint` | ✅ pass (exit 0) |
| `pnpm audit --prod` | ✅ No known vulnerabilities found (0 high / 0 critical) |
| `pnpm audit` (повний) | ℹ️ 1 low — `minimatch` через `@nestjs/cli` (dev, існувала до фіксу) |
| `pnpm build` / `pnpm test` / `pnpm test:e2e` | ⏭ not run рев'юером — зелені за хендофом @backend-developer (4/4, 3/3) |

**Відкриті питання / ризики:**
- `scripts/setup.cmd` варто переписати на `pnpm install --frozen-lockfile` окремим тікетом (@devops-engineer), інакше на Windows знову з'являться незакомічені зміни залежностей.
- Додати `engines.node` разом із CI (CRM-003); там же `build`/`typecheck` як обов'язкові ворота.

**Наступний крок:** @tech-writer — оновити статус CRM-001 у `BACKLOG.md`/`PROJECT_STATUS.md` (прибрати згадку, що залежності ставить лише `setup.cmd`), за бажанням додати в README правило «залежності лише через `pnpm --filter @crm/api add` + коміт lockfile»; рекомендації #1–#2 — у бекло́г як окремі тікети.

## [CRM-001] [@tech-writer] [DONE] — 2026-12-12 19:53

**Що зроблено:**
- `PROJECT_STATUS.md`: Last updated → December 12, 2026; Current milestone → Milestone 3 (HTTP boundary and configuration). У Completed додано CRM-001 (коміт `97ca76b`) і вже наявні, але не задокументовані факти, кожен звірений з `apps/api/src`: Zod-валідація env (`config/env.schema.ts`, `ConfigModule.forRoot({ validate })`, 4 unit-тести), helmet, cookie-parser, CORS allow-list з `CORS_ORIGIN`, URI versioning `/v1` (`/health` version-neutral), `StandardSchemaValidationPipe`, `AllExceptionsFilter` (`{ statusCode, error, message, path, timestamp }`), Swagger на `/docs`. Verification замінено лише перевірками цього тікета (2026-12-12). З Current limitations прибрано «API does not load or validate .env» і пункт про відсутній Git HEAD; додано обмеження: `setup.cmd` (CRM-010), немає `engines` (CRM-011), e2e потребує `.env`. Next steps синхронізовано з BACKLOG.
- `README.md` (мінімальні правки): Current status — Swagger `/docs` і валідація `.env`; Local services — `/health` + `/docs`; абзац про `.env` виправлено (обов'язкові `DATABASE_URL`, `JWT_*_SECRET`); додано розділ «Adding dependencies» (`pnpm --filter @crm/api add ...` + коміт разом із `pnpm-lock.yaml`). Також виправлено вимогу Node.js 20+ → 22.12+ (за code review minor #2: `helmet@9`, `@nestjs/swagger@12`).
- `docs/team/BACKLOG.md`: CRM-001 → done («Виправлено в `97ca76b`»); CRM-003 — примітки про обов'язкові ворота build/typecheck і env-змінні для e2e у CI; CRM-009 → done («Закрито в межах CRM-001»); нові CRM-010 (setup.cmd → `pnpm install --frozen-lockfile`) і CRM-011 (`engines.node >=22.12`); наступний вільний ID → **CRM-012**.

**Артефакти:**
- `PROJECT_STATUS.md` — оновлений статус проєкту
- `README.md` — виправлені застарілі твердження, розділ «Adding dependencies»
- `docs/team/BACKLOG.md` — статуси CRM-001/CRM-009, примітки CRM-003, нові CRM-010/CRM-011

**Перевірки:**
| Команда | Результат |
| --- | --- |
| Звірка фактів з `apps/api/src` (`setup-app.ts`, `app.module.ts`, `config/env.schema.ts`, `common/all-exceptions.filter.ts`, `health/health.controller.ts`, `test/app.e2e-spec.ts`) | ✅ усі задокументовані пункти підтверджено кодом |
| `pnpm build` / `typecheck` / `lint` / `test` / `test:e2e` / `audit --prod` | ⏭ not run tech-writer'ом — у Verification перенесено результати з хендофів @backend-developer (4/4, 3/3) і @code-reviewer (audit --prod 0 vulnerabilities); змінено лише документацію |

**Відкриті питання / ризики:**
- `HealthController` не має Swagger-декораторів (`@ApiTags`, `@ApiOperation`); нових ендпойнтів у CRM-001 немає, тож не блокує — варто врахувати при наступній фічі (@backend-developer).
- Зміни не закомічені (за інструкцією); `docs/plan` не зачеплено.

**Наступний крок:** @orchestrator — закрити тікет CRM-001 (`handoff.md`), винести на користувача коміт документації і push/PR гілки `fix/CRM-001-missing-deps`.
