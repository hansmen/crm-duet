# CRM-001 — QA Report (етап «відтворення багу»)

- **Тікет:** CRM-001 — Додати відсутні залежності в `apps/api/package.json` і повернути зелені build/test
- **Тип:** bugfix
- **Гілка:** `fix/CRM-001-missing-deps`
- **Автор:** @qa-engineer
- **Середовище:** Linux, Node v22.23.5, pnpm 10.28.0, корінь репозиторію `/home/user/crm-duet`, `.env` присутній у корені

## 1. Відтворення

Кроки (з кореня репозиторію, без змін коду):

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm lint
pnpm test
pnpm test:e2e
```

| Команда | Exit | Результат | Ключові помилки |
| --- | --- | --- | --- |
| `pnpm install --frozen-lockfile` | 0 | ✅ pass | `Lockfile is up to date`; попередження `Ignored build scripts: esbuild@0.28.2` (не блокує) |
| `pnpm build` | 1 | ❌ fail | `Found 8 compilation error(s)` — 7× TS2307 + 1× TS7006 (див. нижче) |
| `pnpm typecheck` | 2→1 | ❌ fail | ті самі 8 помилок, що й у build |
| `pnpm lint` | 0 | ✅ pass (хибно-зелений) | oxlint `--type-aware` не падає на нерозв'язаних модулях, тож баг не ловить |
| `pnpm test` | 1 | ❌ fail | `src/config/env.schema.spec.ts (0 test)` — `Error: Cannot find package 'zod' imported from src/config/env.schema.ts` |
| `pnpm test:e2e` | 1 | ❌ fail | `test/app.e2e-spec.ts (0 test)` — `Error: Cannot find package '@nestjs/config' imported from src/app.module.ts` |

Помилки `build` / `typecheck` (ідентичні):

```text
src/app.module.ts(2,30):    TS2307 Cannot find module '@nestjs/config'
src/config/env.schema.ts(1,19):  TS2307 Cannot find module 'zod'
src/config/env.schema.ts(26,13): TS7006 Parameter 'issue' implicitly has an 'any' type   <- наслідок відсутнього 'zod'
src/main.ts(2,31):          TS2307 Cannot find module '@nestjs/config'
src/setup-app.ts(2,31):     TS2307 Cannot find module '@nestjs/config'
src/setup-app.ts(3,48):     TS2307 Cannot find module '@nestjs/swagger'
src/setup-app.ts(4,26):     TS2307 Cannot find module 'cookie-parser'
src/setup-app.ts(5,20):     TS2307 Cannot find module 'helmet'
```

Стан `apps/api/node_modules` після свіжого install: є лише пакети з `package.json`
(`@nestjs/{cli,common,core,platform-express,schematics,testing}`, `@types`, `rxjs`, `reflect-metadata`, `supertest`, `vitest`, …) —
`@nestjs/config`, `@nestjs/swagger`, `zod`, `helmet`, `cookie-parser` відсутні.

**Причина:** ці пакети встановлює лише Windows-скрипт `scripts/setup.cmd` (`pnpm --filter @crm/api add ...`), а зміни
`package.json`/`pnpm-lock.yaml` після нього не закомічені. Свіжий клон на будь-якій ОС не збирається.
Результат збігається з первинною діагностикою в `docs/work/CRM-000-team-setup/log.md` (8 помилок TS2307/TS7006).

## 2. Відсутні пакети

Метод: `grep -rnE "from ['\"][^.]|import ['\"][^.]" apps/api/src apps/api/test` — усі не-відносні імпорти, звірені з
`apps/api/package.json`. `require(...)` і динамічних `import()` у коді немає.

### Усі зовнішні імпорти коду

| Пакет | Де імпортується | У `package.json`? |
| --- | --- | --- |
| `@nestjs/common` | 6 файлів | ✅ dependencies |
| `@nestjs/core` | `src/main.ts` | ✅ dependencies |
| `@nestjs/testing` | `test/app.e2e-spec.ts` | ✅ devDependencies |
| `express` (лише `import type`) | `src/common/all-exceptions.filter.ts:9` | ✅ типи з `@types/express` (devDependencies); runtime-пакет надає `@nestjs/platform-express` |
| `supertest`, `supertest/types.js` | `test/app.e2e-spec.ts` | ✅ devDependencies (`supertest`, `@types/supertest`) |
| **`@nestjs/config`** | `src/app.module.ts:2`, `src/main.ts:2`, `src/setup-app.ts:2` | ❌ відсутній |
| **`@nestjs/swagger`** | `src/setup-app.ts:3` | ❌ відсутній |
| **`zod`** | `src/config/env.schema.ts:1` | ❌ відсутній |
| **`helmet`** | `src/setup-app.ts:5` | ❌ відсутній |
| **`cookie-parser`** | `src/setup-app.ts:4` | ❌ відсутній |

### Точний перелік до додавання

**dependencies (runtime) — 5 пакетів:**

| Пакет | Обґрунтування |
| --- | --- |
| `@nestjs/config` | `ConfigModule` / `ConfigService` у runtime |
| `@nestjs/swagger` | `DocumentBuilder`, `SwaggerModule` у `setupApp` (e2e перевіряє `/docs-json`) |
| `zod` | `envSchema` / `validateEnv` |
| `helmet` | middleware у `setupApp`; типи вбудовані в пакет |
| `cookie-parser` | middleware у `setupApp`; типів у пакеті немає |

**devDependencies (лише типи) — 1 пакет:**

| Пакет | Обґрунтування |
| --- | --- |
| `@types/cookie-parser` | `cookie-parser` не постачає власних `.d.ts`; без нього `strict` TS дасть TS7016 після додавання runtime-пакета |

`@types/helmet` **не** потрібен (deprecated, helmet має вбудовані типи). Для `zod`, `@nestjs/config`, `@nestjs/swagger` окремі типи не потрібні.

### НЕ додавати в межах CRM-001

Пакети з `scripts/setup.cmd`, які кодом **не імпортуються** (перевірено grep — 0 входжень у `apps/api/src`, `apps/api/test`) і належать
майбутнім майлстоунам: `@nestjs/jwt`, `@nestjs/throttler`, `argon2`, `@prisma/client`, `@prisma/adapter-pg`, `pg`, `prisma`, `@types/pg`, `dotenv`.

Рекомендована команда для @backend-developer (згідно з `CLAUDE.md`):

```bash
pnpm --filter @crm/api add @nestjs/config @nestjs/swagger zod helmet cookie-parser
pnpm --filter @crm/api add -D @types/cookie-parser
```

## 3. Acceptance criteria

**AC-1 — Свіжий install без ручних кроків**
- **Given** чистий клон гілки (без `node_modules`, без запуску `scripts/setup.cmd`)
- **When** з кореня виконати `pnpm install --frozen-lockfile`
- **Then** команда завершується з кодом 0 (тобто `pnpm-lock.yaml` синхронізований з `apps/api/package.json`)

**AC-2 — Збірка й типи**
- **Given** стан після AC-1
- **When** виконати `pnpm build` і `pnpm typecheck`
- **Then** обидві завершуються з кодом 0, без помилок TS2307 / TS7006 / TS7016

**AC-3 — Lint**
- **Given** стан після AC-1
- **When** виконати `pnpm lint`
- **Then** код виходу 0, без нових попереджень

**AC-4 — Юніт-тести**
- **Given** стан після AC-1
- **When** виконати `pnpm test`
- **Then** `src/config/env.schema.spec.ts` проходить: **4/4** тести (`applies defaults and coerces numbers`, `fails with a readable message when a required value is missing`, `rejects short secrets`, `rejects placeholder secrets in production`), 0 failed suites

**AC-5 — E2E-тести**
- **Given** стан після AC-1 і `.env`, створений з `.env.example`
- **When** виконати `pnpm test:e2e`
- **Then** `test/app.e2e-spec.ts` проходить: **3/3** тести (`GET /health is version-neutral`, `unknown routes use the common error shape`, `serves the OpenAPI document`)

**AC-6 — Мінімальний скоуп залежностей**
- **Given** diff фіксу
- **When** порівняти `apps/api/package.json` до й після
- **Then** у `dependencies` додано рівно `@nestjs/config`, `@nestjs/swagger`, `zod`, `helmet`, `cookie-parser`; у `devDependencies` — рівно `@types/cookie-parser`;
  жоден пакет зі списку «НЕ додавати» не з'явився; `pnpm-lock.yaml` оновлено тим самим комітом; продакшн-код у `apps/api/src` не змінено
  (виправлення TS7006 має зникнути саме завдяки типам `zod`, без правок `env.schema.ts`)

## 4. Матриця трасування (поточний стан, до фіксу)

| AC | Перевірка | Статус |
| --- | --- | --- |
| AC-1 | `pnpm install --frozen-lockfile` | ✅ pass (але залежності відсутні — лок узгоджений із «неповним» package.json) |
| AC-2 | `pnpm build`, `pnpm typecheck` | ❌ fail (8 помилок) |
| AC-3 | `pnpm lint` | ✅ pass |
| AC-4 | `src/config/env.schema.spec.ts` (4 тести) | ❌ fail (suite не завантажується, 0 тестів) |
| AC-5 | `test/app.e2e-spec.ts` (3 тести) | ❌ fail (suite не завантажується, 0 тестів) |
| AC-6 | diff `apps/api/package.json` | ⏭ n/a — фіксу ще немає |

Нових тестів не додавалось: баг уже відтворюється наявними тестами (обидва suite падають на імпорті), окремий тест, що падає, не потрібен.

## 5. Дефект

| Поле | Значення |
| --- | --- |
| ID | CRM-001 |
| Серйозність | **Blocker** — `main` не збирається, жоден тест не запускається |
| Кроки | свіжий клон → `pnpm install --frozen-lockfile` → `pnpm build` / `pnpm test` / `pnpm test:e2e` |
| Очікуване | 5/5 перевірок зелені |
| Фактичне | build, typecheck, test, test:e2e — fail (`Cannot find module/package` для 5 пакетів) |

## 6. Ризики / зауваження для наступних етапів

- `pnpm lint` хибно-зелений: oxlint `--type-aware` не сигналізує про нерозв'язані імпорти — на lint як ворота для цього класу багів покладатися не можна (кандидат для CI в CRM-003: build/typecheck обов'язкові).
- E2E залежить від `.env` у корені (`DATABASE_URL`, `JWT_*_SECRET` — обов'язкові в `envSchema`). Локально `.env` є; у CI його не буде — врахувати в CRM-003.
- Локальний Node — v22.23.5 (у проєкті орієнтир Node 24). На відтворення не вплинуло; після фіксу варто перевірити, що версії, які підтягне `pnpm add`, не вимагають Node ≥ 24 через `engines`.
- `Ignored build scripts: esbuild` — не блокує, але поява нових пакетів із postinstall (не очікується для цього списку) теж буде проігнорована pnpm 10.
- `scripts/setup.cmd` після фіксу дублюватиме частину залежностей і далі ставитиме майбутні пакети — питання до @devops-engineer / окремого тікета, поза скоупом CRM-001.

## 7. Вердикт

**`fail` — баг підтверджено.** 4 з 5 перевірок червоні на свіжому install; причина — 5 runtime-пакетів і 1 пакет типів, які імпортує код, але яких немає в `apps/api/package.json`.
Наступний крок — @backend-developer додає рівно ці 6 пакетів через `pnpm --filter @crm/api add` і повертає 5/5 зелених; потім повторна перевірка AC-1…AC-6 від @qa-engineer.
