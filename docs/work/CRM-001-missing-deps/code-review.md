# CRM-001 — Code review

- **Коміт:** `97ca76b` `fix(api): add missing runtime dependencies [CRM-001]` (база `0aadfee`)
- **Гілка:** `fix/CRM-001-missing-deps`
- **Рев'юер:** @code-reviewer
- **Скоуп diff:** `apps/api/package.json` (+7/−1), `pnpm-lock.yaml` (+183/−0). `apps/api/src` і `apps/api/test` не змінено.

## Що добре

- **Рівно потрібний набір пакетів.** Кожен доданий runtime-пакет має реальний імпорт у коді (звірено grep-ом усіх не-відносних імпортів):
  `@nestjs/config` (`src/app.module.ts`, `src/main.ts`, `src/setup-app.ts`), `@nestjs/swagger`, `helmet`, `cookie-parser` (`src/setup-app.ts`), `zod` (`src/config/env.schema.ts`).
  Жодного пакета зі списку «НЕ додавати» (`@nestjs/jwt`, `@nestjs/throttler`, `argon2`, `@prisma/*`, `pg`, `prisma`, `@types/pg`, `dotenv`) у `package.json` немає — правило CLAUDE.md «залежність додаємо, коли починається її майлстоун» дотримано.
- **Правильні секції.** Runtime-пакети — у `dependencies`, `@types/cookie-parser` — у `devDependencies`. Зайвого `@types/helmet` (deprecated, helmet має вбудовані типи) не додано.
- **Сумісність із NestJS 12.** У lockfile видно peer-діапазони: `@nestjs/config@12.1.1` → `@nestjs/common ^11 || ^12`; `@nestjs/swagger@12.1.3` і `@nestjs/mapped-types@12.0.1` резолвляться проти вже наявного `@nestjs/common@12.6.3` / `@nestjs/core@12.6.3` — без дублювання ядра Nest.
- **Lockfile чисто адитивний.** У diff `pnpm-lock.yaml` немає жодного рядка `-`: версії вже наявних пакетів (`@nestjs/*@12.6.3`, `rxjs@7.8.2`, `reflect-metadata@0.2.2`, `@types/express@5.0.6`, …) не змінились, імпортери інших воркспейсів не зачеплено. Нові записи — лише 6 прямих пакетів і їхні транзитивні залежності (`@microsoft/tsdoc`, `@nestjs/mapped-types`, `@scarf/scarf`, `swagger-ui-dist`, `js-yaml`/`argparse`, `es-toolkit`, `dotenv`/`dotenv-expand`, `cookie-signature`).
- **Додано через `pnpm --filter @crm/api add`** — `package.json` і lockfile в одному коміті, `pnpm install --frozen-lockfile` проходить. Коміт за Conventional Commits з номером тікета.
- Хороша інженерна гігієна в хендофі backend: перевірено `engines` нових пакетів під Node 22/24 і відзначено `@scarf/scarf` (телеметрія-postinstall, коректно ігнорується pnpm 10).

## Знахідки

| # | Рівень | Файл:рядок | Коментар | Пропозиція |
| --- | --- | --- | --- | --- |
| 1 | minor | `scripts/setup.cmd:9-11` | Скрипт досі виконує `pnpm --filter @crm/api add ...` для 5 пакетів, які тепер уже в `package.json` (дублювання), **і** для 9 пакетів майбутніх майлстоунів (`@nestjs/jwt`, `@nestjs/throttler`, `argon2`, `@prisma/client`, `@prisma/adapter-pg`, `pg`, `prisma`, `@types/pg`, `dotenv`). Запуск скрипта на Windows змінює `package.json`/lockfile — саме цей механізм і породив CRM-001; баг може повторитись у дзеркальному вигляді (незакомічені «зайві» залежності). | Окремим тікетом (@devops-engineer): замінити `add` на `pnpm install --frozen-lockfile`, лишити `.env` і `docker compose`. Не блокує CRM-001. |
| 2 | minor | `apps/api/package.json` (поле відсутнє) | `helmet@9` вимагає Node ≥ 22, `@nestjs/swagger@12.1.3` — `^20.19 \|\| >=22.12`, але в проєкті немає `engines`; на Node 20 install мовчки пройде, а runtime може впасти. | Додати `"engines": { "node": ">=22.12" }` (або `>=24` як орієнтир проєкту) — разом із CI у CRM-003. |
| 3 | nit | `pnpm-lock.yaml` (snapshots `@nestjs/config`, `@nestjs/swagger`) | Транзитивні дублікати: `es-toolkit@1.53.1` (від `@nestjs/config`) і `@1.53.2` (від `@nestjs/swagger`); `dotenv@18.0.3` (від `@nestjs/config`) і `@17.4.2` (від `dotenv-expand@13`). Це точні піни апстріму, на коректність не впливають. | Нічого не робити зараз; за бажанням — `pnpm dedupe --check` у CI. |
| 4 | nit | `README.md` (розділ Setup, ~р. 45-60) | README коректно радить лише `pnpm install`, але ніде явно не сказано, що залежності додаються тільки через `pnpm --filter @crm/api add` з комітом lockfile (правило є лише в CLAUDE.md). | @tech-writer: короткий рядок у README/CONTRIBUTING; також оновити статус CRM-001 у `BACKLOG.md` (там досі згадка, що залежності ставить лише `setup.cmd`). |
| 5 | nit | `docs/work/CRM-001-missing-deps/qa-report.md` §6 | `pnpm lint` хибно-зелений для цього класу багів (oxlint не ловить нерозв'язані модулі). | Підтверджую рекомендацію QA: у CI (CRM-003) `build`/`typecheck` — обов'язкові ворота. |

Blocker / major знахідок немає.

### Перевірки рев'юера

| Команда | Результат |
| --- | --- |
| `git diff 0aadfee 97ca76b --stat` | 2 файли: `apps/api/package.json`, `pnpm-lock.yaml` |
| `git diff 0aadfee 97ca76b -- pnpm-lock.yaml \| grep '^-'` | 0 видалених рядків — наявні версії не змінились |
| `pnpm install --frozen-lockfile` | ✅ pass |
| `pnpm typecheck` | ✅ pass (exit 0) |
| `pnpm lint` | ✅ pass (exit 0) |
| `pnpm audit --prod` | ✅ `No known vulnerabilities found` — 0 high / 0 critical |
| `pnpm audit` (повний, довідково) | 1 low: `minimatch` через `@nestjs/cli` (devDependency, існувала до фіксу, GHSA-3924-r96c-gp9w) — не пов'язано з CRM-001 |
| `pnpm build`, `pnpm test`, `pnpm test:e2e` | ⏭ не запускав повторно (поза запитом на рев'ю); зелені за хендофом @backend-developer (4/4, 3/3) |

## Вердикт: approve
