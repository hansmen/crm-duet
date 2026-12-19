# Status log

Журнал статусів команди. **Append-only:** кожен агент дописує рядок у кінець, нічого не редагується і не видаляється.
Формат і правила — `.claude/skills/handoff/SKILL.md`.

```text
YYYY-MM-DD HH:MM | [CRM-NNN] [@виконавець] [СТАТУС] що зроблено → next: @агент | user | —
```

Статуси: `[IN-PROGRESS]` · `[DONE]` · `[APPROVED]` · `[CHANGES-REQUESTED]` · `[BLOCKED]` · `[NEEDS-INPUT]` · `[MERGED]`

Швидкий пошук:

```bash
grep '\[CRM-001\]' docs/team/STATUS.md                     # історія тікета
grep '\[@backend-developer\]' docs/team/STATUS.md          # робота агента
grep -E '\[(BLOCKED|NEEDS-INPUT)\]' docs/team/STATUS.md    # що чекає
```

## Log

2026-12-12 18:58 | [CRM-000] [@orchestrator] [IN-PROGRESS] Старт: підключення репозиторію й аналіз проєкту
2026-12-12 19:06 | [CRM-000] [@orchestrator] [DONE] Аналіз проєкту: знайдено, що main не збирається (відсутні залежності в apps/api) → next: CRM-001
2026-12-12 19:10 | [CRM-000] [@orchestrator] [DONE] Створено 11 агентів, 18 скілів, ORCHESTRATION.md, BACKLOG.md, CLAUDE.md (коміт 9131a9d) → next: —
2026-12-12 19:11 | [CRM-000] [@orchestrator] [BLOCKED] Push гілки claude/dev-team-setup — 403, немає доступу Claude GitHub App до hansmen/crm-duet → next: user
2026-12-12 19:16 | [CRM-000] [@orchestrator] [DONE] Додано систему звітності: скіл handoff, STATUS.md, теги [тікет] [@агент] [СТАТУС] у всіх агентах → next: —
2026-12-12 19:16 | [CRM-000] [@orchestrator] [DONE] Хендоф CRM-000 написано (docs/work/CRM-000-team-setup/handoff.md) → next: user (запуск CRM-001)
2026-12-12 19:17 | [CRM-000] [@orchestrator] [DONE] Гілку claude/dev-team-setup запушено на GitHub (доступ надано) → next: user (запуск CRM-001)
2026-12-12 19:47 | [CRM-001] [@orchestrator] [IN-PROGRESS] Старт: bugfix, маршрут @qa-engineer → @backend-developer → @code-reviewer → @tech-writer
2026-12-12 19:47 | [CRM-001] [@qa-engineer] [IN-PROGRESS] Відтворюю баг: свіжий install + 5 перевірок, складаю перелік відсутніх пакетів → next: @qa-engineer
2026-12-12 19:49 | [CRM-001] [@qa-engineer] [DONE] Баг відтворено (build/typecheck/test/test:e2e fail); бракує 5 runtime-пакетів + @types/cookie-parser; AC у qa-report.md, вердикт fail → next: @backend-developer
2026-12-12 19:49 | [CRM-001] [@backend-developer] [IN-PROGRESS] Додаю відсутні залежності в apps/api/package.json і перевіряю build/test
2026-12-12 19:50 | [CRM-001] [@backend-developer] [DONE] Додано 5 runtime-залежностей і @types/cookie-parser (коміт 97ca76b); 5/5 перевірок зелені, unit 4/4, e2e 3/3 → next: @code-reviewer
2026-12-12 19:50 | [CRM-001] [@code-reviewer] [IN-PROGRESS] Рев'ю коміту 97ca76b (залежності apps/api, lockfile, audit, typecheck/lint)
2026-12-12 19:52 | [CRM-001] [@code-reviewer] [APPROVED] Рев'ю 97ca76b: рівно 5 deps + 1 devDep, lockfile адитивний, typecheck/lint зелені, audit --prod 0 high/critical; 2 minor + 3 nit (setup.cmd, engines) → next: @tech-writer
2026-12-12 19:52 | [CRM-001] [@tech-writer] [IN-PROGRESS] Оновлюю PROJECT_STATUS.md, README.md і BACKLOG.md за результатами CRM-001
2026-12-12 19:53 | [CRM-001] [@tech-writer] [DONE] Оновлено PROJECT_STATUS.md, README.md (правило додавання залежностей), BACKLOG.md (CRM-001/CRM-009 done, нові CRM-010/CRM-011) → next: @orchestrator
2026-12-12 19:53 | [CRM-001] [@orchestrator] [DONE] Тікет закрито: збірка відновлена (97ca76b), 5/5 перевірок зелені, нові CRM-010/011; handoff.md → next: user
2026-12-12 21:53 | [CRM-001] [@orchestrator] [DONE] Створено PR #1 fix/CRM-001-missing-deps → main (включає CRM-000) → next: user (рев'ю й merge)
2026-12-12 22:03 | [CRM-001] [@orchestrator] [DONE] PR #1 злито в main (2f924cb), автопілот увімкнено користувачем → next: CRM-012, CRM-002/003/010/011
2026-12-12 22:03 | [CRM-012] [@orchestrator] [IN-PROGRESS] Старт: docs/process — режим автопілота (auto PR → CI → review → merge)
2026-12-12 22:04 | [CRM-012] [@orchestrator] [DONE] Описано автопілот: ORCHESTRATION §7–8, orchestrate (REST-команди PR/merge), статус [MERGED], CLAUDE.md → next: @devops-engineer (CRM-002/003/010/011)
2026-12-12 22:04 | [CRM-002] [@orchestrator] [IN-PROGRESS] Старт інфраструктурного пакета CRM-002/003/010/011 (tech): @devops-engineer → @code-reviewer → @tech-writer
2026-12-12 22:04 | [CRM-002] [@devops-engineer] [IN-PROGRESS] Беру CRM-002/003/010/011: крос-платформні скрипти, CI workflow, setup.cmd без pnpm add, engines/packageManager
2026-12-12 22:04 | [CRM-003] [@devops-engineer] [IN-PROGRESS] Взято в роботу в спільному PR з CRM-002 (гілка feature/CRM-002-ci-autopilot)
2026-12-12 22:04 | [CRM-010] [@devops-engineer] [IN-PROGRESS] Взято в роботу в спільному PR з CRM-002 (гілка feature/CRM-002-ci-autopilot)
2026-12-12 22:04 | [CRM-011] [@devops-engineer] [IN-PROGRESS] Взято в роботу в спільному PR з CRM-002 (гілка feature/CRM-002-ci-autopilot)
2026-12-12 22:06 | [CRM-011] [@devops-engineer] [DONE] engines.node >=22.12 (root + apps/api) і packageManager pnpm@10.28.0; frozen install зелений → next: @code-reviewer
2026-12-12 22:06 | [CRM-010] [@devops-engineer] [DONE] setup.cmd без pnpm add: обгортка над pnpm run setup (frozen install) + pnpm infra:up → next: @code-reviewer
2026-12-12 22:06 | [CRM-002] [@devops-engineer] [DONE] Кореневі скрипти setup/check/infra:up/infra:down + scripts/ensure-env.mjs, .cmd-обгортки, README; pnpm check 5/5 зелені → next: @code-reviewer
2026-12-12 22:06 | [CRM-003] [@devops-engineer] [DONE] .github/workflows/ci.yml (Node 24, pnpm cache, 5 воріт, тестові env, concurrency, timeout); YAML валідний, e2e без .env з env CI проходить → next: @code-reviewer
2026-12-12 22:07 | [CRM-002] [@code-reviewer] [IN-PROGRESS] Рев'ю PR #2 (CRM-002/003/010/011/012): ci.yml, скрипти, engines, процесні документи
2026-12-12 22:09 | [CRM-002] [@code-reviewer] [CHANGES-REQUESTED] PR #2: 0 blocker, 1 major (умови auto-merge у ORCHESTRATION §7 не вимагають [APPROVED] і закритих major), 4 minor, 4 nit; pnpm check і імітація CI зелені; code-review.md → next: @orchestrator
2026-12-12 22:10 | [CRM-002] [@devops-engineer] [IN-PROGRESS] Доопрацювання за code review PR #2 (ітерація 1): cmd error handling, версії actions, concurrency, .gitattributes, .env.example
2026-12-12 22:11 | [CRM-002] [@devops-engineer] [DONE] Виправлено minor #4–#5 і nit #6–#8 з рев'ю PR #2 (setup.cmd goto :failed, actions checkout@v7/setup-node@v7/pnpm-action-setup@v6, concurrency, .gitattributes, .env.example), коміт 9e33f31, pnpm check зелений → next: @code-reviewer
2026-12-12 22:12 | [CRM-002] [@code-reviewer] [IN-PROGRESS] Повторне рев'ю PR #2 (ітерація 1): diff 8ca5bb5..HEAD
2026-12-12 22:13 | [CRM-002] [@code-reviewer] [APPROVED] Re-review PR #2 (ітерація 1): усі 9 знахідок виправлено, нові лише nit #10–#11; pnpm check зелений, CI на 1240494 зелений → next: @orchestrator
2026-12-12 22:13 | [CRM-002] [@orchestrator] [DONE] Nit #10–#11 закрито; усі рев'юери [APPROVED], CI зелений → next: auto-merge PR #2
2026-12-12 22:14 | [CRM-002] [@orchestrator] [MERGED] PR #2 злито в main (32af853), CI зелений, рев'ю [APPROVED] після 1 ітерації
2026-12-12 22:14 | [CRM-003] [@orchestrator] [MERGED] PR #2 злито в main (32af853), CI зелений, рев'ю [APPROVED] після 1 ітерації
2026-12-12 22:14 | [CRM-010] [@orchestrator] [MERGED] PR #2 злито в main (32af853), CI зелений, рев'ю [APPROVED] після 1 ітерації
2026-12-12 22:14 | [CRM-011] [@orchestrator] [MERGED] PR #2 злито в main (32af853), CI зелений, рев'ю [APPROVED] після 1 ітерації
2026-12-12 22:14 | [CRM-012] [@orchestrator] [MERGED] PR #2 злито в main (32af853), CI зелений, рев'ю [APPROVED] після 1 ітерації
2026-12-12 22:14 | [CRM-004] [@orchestrator] [IN-PROGRESS] Старт: feature, маршрут @product-manager → @business-analyst → @solution-architect → @database-engineer → @backend-developer → @qa-engineer → @security-reviewer ∥ @code-reviewer → @devops-engineer → @tech-writer
2026-12-12 22:20 | [CRM-004] [@product-manager] [IN-PROGRESS] Пишу brief.md: скоуп/out-of-scope для Prisma, міграції users/workspaces/memberships, сиду, /ready і Postgres у CI
2026-12-12 22:22 | [CRM-004] [@product-manager] [DONE] brief.md готовий: скоуп (Prisma, PrismaService, міграція users/workspaces/memberships, детермінований сид із 2 воркспейсами, /ready, інтеграційні тести, Postgres у CI) і out-of-scope (CRUD, auth CRM-005, guard-и CRM-006); один PR, запасне розбиття описано → next: @business-analyst
2026-12-12 22:23 | [CRM-004] [@business-analyst] [IN-PROGRESS] Пишу spec.md: stories розробника/оператора/CI, AC для моделі users/workspaces/memberships, міграції, сиду, /ready, ізоляції тестової БД, env; доменна модель і DoR
2026-12-12 22:26 | [CRM-004] [@business-analyst] [DONE] spec.md готовий: 7 stories (схема/обмеження, міграції, сид 2 ws/5 users/6 memberships, /ready 200/503, ізоляція тестової БД, CI з Postgres, env), BR1–BR15 (email trim+lowercase, CI-унікальність на рівні БД; «≥1 owner» — інваріант CRM-006), erDiagram; DoR виконано → next: @solution-architect
2026-12-12 22:20 | [CRM-004] [@solution-architect] [IN-PROGRESS] Prisma spike + tech design (design.md, ADR 0002)
2026-12-12 22:31 | [CRM-013] [@orchestrator] [DONE] Скіл evidence + capture.cjs (Playwright), гілка evidence з baseline main, крок evidence у @qa-engineer і в описі PR → next: merge разом з PR CRM-004
2026-12-12 22:32 | [CRM-004] [@solution-architect] [DONE] design.md + ADR 0002 (accepted): Prisma 7.10.1 pinned (latest=8.0.0-rc), prisma-client ESM у src/generated, adapter-pg, citext, /ready {status:ok} 503 за 2 с, тестова БД з guard _test, CI postgres:17 + migrate deploy + drift; питання 1–8 закрито → next: @database-engineer
2026-12-12 22:33 | [CRM-004] [@database-engineer] [IN-PROGRESS] Кроки 1–6 design.md §7: залежності Prisma 7.10.1, конфіги/env/guard, схема+міграція init, сид, PrismaService/Module, інтеграційні тести S1–S3
2026-12-12 22:38 | [CRM-014] [@orchestrator] [DONE] Маршрут S/M/L (ORCHESTRATION §2, orchestrate, CLAUDE.md) + обов'язковий model із frontmatter для fallback-агентів → next: merge разом з PR CRM-004
2026-12-12 22:40 | [CRM-004] [@database-engineer] [DONE] Prisma 7.10.1 + adapter-pg, схема/міграція init (citext, enum, cascade FK), ідемпотентний сид 2/5/6, PrismaService/Module, guard тестової БД, інтеграційні тести S1–S3; pnpm check зелений (35 unit + 37 int/e2e), db:drift без різниці → next: @backend-developer
2026-12-12 22:40 | [CRM-004] [@backend-developer] [IN-PROGRESS] Кроки 7–8: PrismaModule в AppModule, GET /ready, Swagger-описи, e2e-тести
2026-12-12 22:42 | [CRM-004] [@backend-developer] [DONE] PrismaModule в AppModule, GET /ready (ReadinessService, 2000 мс), Swagger; e2e AC4.1–4.11/5.1/1.24; pnpm check зелений (40 unit + 50 e2e), ручна перевірка curl ок → next: @devops-engineer
2026-12-12 22:43 | [CRM-004] [@devops-engineer] [IN-PROGRESS] Кроки 9–10: CI з Postgres service, міграції/drift у CI, README, .env.example, PROJECT_STATUS → next: —
2026-12-12 22:45 | [CRM-004] [@devops-engineer] [DONE] CI: Postgres 17 service + db:test:migrate/db:drift; README, .env.example, PROJECT_STATUS; імітація CI у чистому worktree і pnpm check зелені → next: @qa-engineer
2026-12-12 22:46 | [CRM-004] [@qa-engineer] [IN-PROGRESS] QA: матриця AC, ручні перевірки AC2.7/AC3/AC5.5, evidence
2026-12-12 22:49 | [CRM-004] [@qa-engineer] [APPROVED] QA pass: 90 тестів зелені (40+50), AC2.7/AC3/AC5 перевірено вручну, evidence в гілці evidence/CRM-004 → next: @security-reviewer ∥ @code-reviewer
2026-12-12 22:49 | [CRM-004] [@code-reviewer] [IN-PROGRESS] Code review PR #3 (Prisma, міграція, сид, /ready, CI Postgres + CRM-013/014 процесні зміни)
2026-12-13 09:02 | [CRM-004] [@security-reviewer] [IN-PROGRESS] Security review PR #3: /ready, env/секрети, guard тестової БД, сид, схема, CI, supply chain
2026-12-13 09:05 | [CRM-004] [@code-reviewer] [APPROVED] Code review PR #3: 0 blocker/0 major, 4 minor (readiness orphan-запити, S/M/L vs DoR/тип-маршрути, capture.cjs), 7 nit; pnpm check зелений (40+50), drift ok → next: @orchestrator
2026-12-13 09:05 | [CRM-004] [@security-reviewer] [APPROVED] Security review PR #3: блокерів/major немає; 2 minor у follow-up (effect high лише в Prisma CLI, allow-list для сиду) → next: @code-reviewer / @orchestrator
2026-12-13 09:06 | [CRM-004] [@orchestrator] [DONE] Усі рев'юери [APPROVED], QA pass, CI PG17 зелений; follow-ups CRM-015…019; handoff.md → next: auto-merge PR #3
2026-12-13 09:07 | [CRM-004] [@orchestrator] [MERGED] PR #3 злито в main (5c3b105), CI PG17 зелений, рев'ю security+code [APPROVED]
2026-12-13 09:07 | [CRM-013] [@orchestrator] [MERGED] PR #3 злито в main (5c3b105), CI PG17 зелений, рев'ю security+code [APPROVED]
2026-12-13 09:07 | [CRM-014] [@orchestrator] [MERGED] PR #3 злито в main (5c3b105), CI PG17 зелений, рев'ю security+code [APPROVED]
2026-12-13 09:07 | [CRM-015] [@orchestrator] [IN-PROGRESS] size: S — пакет CRM-015…019 в одному PR: @backend-developer (015, 019) ∥ @devops-engineer (017, 018), @orchestrator (016) → @code-reviewer
2026-12-13 09:08 | [CRM-017] [@devops-engineer] [IN-PROGRESS] Маскування паролів у URL підключення в evidence/capture.cjs + документація playwright
2026-12-13 09:08 | [CRM-018] [@devops-engineer] [IN-PROGRESS] override вразливого effect (GHSA-7589-6fvf-x4pw) через Prisma CLI
2026-12-13 09:08 | [CRM-016] [@orchestrator] [DONE] ORCHESTRATION §2: розмір визначає склад етапів, тип — порядок; S-пакети; DoR для S/M; власник BACKLOG; orchestrate без tech-writer для S/M → next: @code-reviewer
2026-12-13 09:08 | [CRM-015] [@backend-developer] [IN-PROGRESS] Дедуплікація in-flight readiness-перевірки
2026-12-13 09:08 | [CRM-019] [@backend-developer] [IN-PROGRESS] Allowlist середовищ для сиду (NODE_ENV ∈ development/test або ALLOW_SEED=1)
2026-12-13 09:09 | [CRM-017] [@devops-engineer] [DONE] Маскування паролів у URL підключення (підпис, тіло, заголовок) в capture.cjs; playwright-передумова в SKILL.md → next: @code-reviewer
2026-12-13 09:09 | [CRM-018] [@devops-engineer] [DONE] pnpm overrides effect=3.22.1 (pnpm-workspace.yaml); audit --prod чистий, prisma/drift/check зелені → next: @code-reviewer
2026-12-13 09:10 | [CRM-015] [@backend-developer] [DONE] Дедуплікація in-flight /ready; unit-тести з fake timers; pnpm check зелений → next: @code-reviewer
2026-12-13 09:10 | [CRM-019] [@backend-developer] [DONE] Allowlist NODE_ENV (development/test) або ALLOW_SEED=1 для сиду; тести й README оновлено → next: @code-reviewer
2026-12-13 09:10 | [CRM-015] [@code-reviewer] [IN-PROGRESS] Code review PR #4 (S-пакет CRM-015..019) → next: @code-reviewer
2026-12-13 09:12 | [CRM-015] [@code-reviewer] [APPROVED] Рев'ю PR #4 (S-пакет CRM-015..019): 0 blocker/major, 4 minor (follow-up), 3 nit; check/audit зелені → next: @orchestrator
2026-12-13 09:13 | [CRM-015] [@orchestrator] [DONE] S-пакет CRM-015…019: code review [APPROVED], CI зелений; follow-ups CRM-020…022 (після CRM-005) → next: auto-merge PR #4
2026-12-13 09:14 | [CRM-015] [@orchestrator] [MERGED] PR #4 злито в main (66bb650), CI зелений, code review [APPROVED]
2026-12-13 09:14 | [CRM-016] [@orchestrator] [MERGED] PR #4 злито в main (66bb650), CI зелений, code review [APPROVED]
2026-12-13 09:14 | [CRM-017] [@orchestrator] [MERGED] PR #4 злито в main (66bb650), CI зелений, code review [APPROVED]
2026-12-13 09:14 | [CRM-018] [@orchestrator] [MERGED] PR #4 злито в main (66bb650), CI зелений, code review [APPROVED]
2026-12-13 09:14 | [CRM-019] [@orchestrator] [MERGED] PR #4 злито в main (66bb650), CI зелений, code review [APPROVED]
2026-12-13 09:14 | [CRM-005] [@orchestrator] [IN-PROGRESS] size: L — повний маршрут; старт паралельно @product-manager (brief) ∥ @solution-architect (ADR дизайну сесій)
2026-12-13 09:15 | [CRM-005] [@product-manager] [IN-PROGRESS] Пишу brief.md: скоуп auth, рішення щодо воркспейсу при реєстрації, розбиття L-тікета
2026-12-13 09:15 | [CRM-005] [@solution-architect] [IN-PROGRESS] Пишу ADR 0003 про дизайн автентифікаційних сесій (cookie-JWT/refresh/CSRF/argon2/throttler) → next: —
2026-12-13 09:16 | [CRM-005] [@product-manager] [DONE] brief готовий; L розбито на CRM-005 (register/login/me) + CRM-023 (refresh/logout/rate limit); відкладено CRM-024 reset, CRM-025 email confirm, CRM-026 2FA → next: @business-analyst
2026-12-13 09:18 | [CRM-005] [@business-analyst] [IN-PROGRESS] Пишу spec.md: stories/AC для register, login, me; політика пароля, нормалізація email, non-enumerating login, атомарність
2026-12-13 09:18 | [CRM-005] [@business-analyst] [DONE] spec.md готовий: 4 stories, AC1.1–AC4.4, BR1–BR13; автологін так, пароль 10–128 без композиції, воркспейс «Personal workspace»; блокуючих питань немає → next: @solution-architect
2026-12-13 09:18 | [CRM-005] [@solution-architect] [NEEDS-INPUT] ADR 0003 (proposed): користувач обирає A (JWT access cookie + хешований refresh з ротацією/reuse, рекомендую) чи B (серверні сесії через @nestjs/authentication) → next: user
2026-12-13 09:19 | [CRM-005] [@orchestrator] [NEEDS-INPUT] ADR 0003: питання користувачу A (JWT+refresh rotation) чи B (серверні сесії); паралельно S-батч CRM-020–022 у гілці feature/CRM-020-022-hardening
2026-12-13 09:20 | [CRM-022] [@tech-writer] [IN-PROGRESS] Старт, size: S (docs): правки code-review PR #4 (minor #3, #4, nit #5) → next: @code-reviewer
2026-12-13 09:20 | [CRM-020] [@backend-developer] [IN-PROGRESS] Таймаути пулу БД (query/statement/keepAlive) і обмеження віку in-flight /ready
2026-12-13 09:20 | [CRM-021] [@backend-developer] [IN-PROGRESS] assertSeedAllowed: без ALLOW_SEED=1 лише локальний хост DATABASE_URL
2026-12-13 09:20 | [CRM-022] [@tech-writer] [DONE] Правки code-review PR #4: GATE 1 за розміром (minor #3), tech-writer/project-status не ставлять done (minor #4), маска capture.cjs (nit #5); node --check pass, mask перевірено, build/test not run (docs-only) → next: @code-reviewer
2026-12-13 09:21 | [CRM-020] [@backend-developer] [DONE] POOL_OPTIONS (statement 10s/query 15s/keepAlive) + max-age in-flight /ready; 5/5 перевірок зелені → next: @code-reviewer
2026-12-13 09:21 | [CRM-021] [@backend-developer] [DONE] assertSeedAllowed вимагає локальний хост без ALLOW_SEED=1; тести й README; 5/5 зелені → next: @code-reviewer
2026-12-13 09:21 | [CRM-020][CRM-021][CRM-022] [@code-reviewer] [IN-PROGRESS] Рев'ю PR #5 (hardening: pool timeouts, readiness in-flight, seed guard, capture mask)
2026-12-13 09:24 | [CRM-020][CRM-021][CRM-022] [@code-reviewer] [CHANGES-REQUESTED] PR #5: major #1 — seed guard обходиться через ?host= у DATABASE_URL (Cloud SQL-формат); 3 nit; 5/5 перевірок зелені → next: @backend-developer
2026-12-13 09:25 | [CRM-021] [@backend-developer] [DONE] Виправлено review PR #5: guard відхиляє ?host/?hostaddr і не-postgres схеми; performance.now(); маска capture.cjs; 5/5 зелені → next: @code-reviewer
2026-12-13 09:25 | [CRM-020][CRM-021][CRM-022] [@code-reviewer] [IN-PROGRESS] Повторне рев'ю PR #5 після виправлення major #1
2026-12-13 09:26 | [CRM-020][CRM-021][CRM-022] [@code-reviewer] [APPROVED] Re-review PR #5: major #1 (?host=/hostaddr/socket: обхід seed guard) закрито з тестами; nit R1 (кома в паролі capture.cjs); 5/5 зелені (77+51) → next: @orchestrator
2026-12-13 09:26 | [CRM-022] [@orchestrator] [DONE] R1 nit (capture.cjs mask: дозволено , і ' у паролі URL) виправлено; GATE 4 пройдено → next: CI + merge PR #5
2026-12-13 09:28 | [CRM-020] [@orchestrator] [MERGED] PR #5 → main c0dd42e; CI green; code review APPROVED
2026-12-13 09:28 | [CRM-021] [@orchestrator] [MERGED] PR #5 → main c0dd42e
2026-12-13 09:28 | [CRM-022] [@orchestrator] [MERGED] PR #5 → main c0dd42e
2026-12-13 09:58 | [CRM-005] [@orchestrator] [IN-PROGRESS] Користувач обрав варіант A (JWT access + опаковий refresh з ротацією) → next: @solution-architect (ADR accepted + design.md)
2026-12-13 09:59 | [CRM-005] [@solution-architect] [IN-PROGRESS] ADR 0003 → accepted (варіант A); пишу design.md для зрізу register/login/me → next: —
2026-12-13 10:05 | [CRM-005] [@solution-architect] [DONE] ADR 0003 accepted (A); design.md: sessions+refresh_tokens уже в CRM-005, register одним вкладеним create, CSRF, argon2id, мапінг AC→тести → next: @database-engineer
2026-12-13 10:06 | [CRM-005] [@database-engineer] [IN-PROGRESS] Крок 1: моделі Session/RefreshToken, міграція add_auth_sessions, resetDatabase, int-тести → next: —
2026-12-13 10:07 | [CRM-005] [@database-engineer] [DONE] Крок 1: Session/RefreshToken, міграція add_auth_sessions, resetDatabase, int-тести FK/каскад/unique; db:drift чистий → next: @backend-developer
2026-12-13 10:08 | [CRM-005] [@backend-developer] [IN-PROGRESS] кроки 2-11: конфіг, хешер, токени, guard, модуль auth, тести
2026-12-13 10:15 | [CRM-005] [@backend-developer] [DONE] Кроки 2-11: auth (register/login/me), guard, CSRF, env/pool, тести; build/typecheck/lint/test/test:e2e/db:drift зелені → next: @qa-engineer
2026-12-13 10:16 | [CRM-005] [@code-reviewer] [IN-PROGRESS] Рев'ю PR #6 (auth register/login/me) на відповідність design.md і конвенціям → next: @code-reviewer
2026-12-13 10:16 | [CRM-005] [@security-reviewer] [IN-PROGRESS] Security-рев'ю PR #6 (auth: JWT cookie, argon2, guard, CSRF, sessions/refresh_tokens)
2026-12-13 10:16 | [CRM-005] [@qa-engineer] [IN-PROGRESS] Матриця AC, 6 перевірок, evidence, qa-report
2026-12-13 10:18 | [CRM-005] [@code-reviewer] [APPROVED] Рев'ю PR #6: blocker/major немає, 3 minor (тригери AC1.23 без ідемпотентного прибирання, Prisma validation-помилки в логах, 413/500 у Swagger) + 7 nit; code-review.md → next: @orchestrator
2026-12-13 10:19 | [CRM-005] [@qa-engineer] [APPROVED] QA pass: 55 AC/правил з тестами, build/typecheck/lint/test(186)/e2e(141)/db:drift зелені, evidence у гілці evidence (CRM-005/); дефектів немає, 4 minor-прогалини в qa-report → next: @security-reviewer, @code-reviewer
2026-12-13 10:19 | [CRM-005] [@security-reviewer] [APPROVED] Security-рев'ю PR #6: блокерів немає; major #1 (немає rate limit) прийнято до CRM-023, публічний деплой заборонений до CRM-023; 3 minor, 3 nit → next: @orchestrator
2026-12-13 10:20 | [CRM-005] [@backend-developer] [IN-PROGRESS] раунд виправлень PR #6 (security #3/#5, code M1/M3/nits, QA G4)
2026-12-13 10:22 | [CRM-005] [@backend-developer] [DONE] Раунд виправлень PR #6 (security #3/#5, code M1/M3/nits, QA G4); усі 6 перевірок зелені → next: @orchestrator
2026-12-13 10:22 | [CRM-005] [@security-reviewer] [APPROVED] Re-review 4ff1955: #3 (exp/iat) і #5 (@Public на методах) виправлено, #1/#4 → CRM-023, #2/#6 → CRM-029; блокерів немає → next: @orchestrator
2026-12-13 10:23 | [CRM-005] [@code-reviewer] [APPROVED] Re-review PR #6 (dc5dbe5..4ff1955): M1, M3, N6, N7 виправлено, M2 → CRM-030; security #3/#5 і QA G4 ок; 5/5 перевірок зелені локально (e2e 142/142) → next: @orchestrator
2026-12-13 10:25 | [CRM-005] [@tech-writer] [IN-PROGRESS] Синхронізація PROJECT_STATUS.md і перевірка README Authentication з кодом після PR #6 → next: @tech-writer
2026-12-13 10:26 | [CRM-005] [@tech-writer] [DONE] PROJECT_STATUS.md оновлено за логами на 4ff1955; README Authentication звірено з кодом (додано /docs-json); BACKLOG не чіпав → next: @orchestrator
2026-12-13 10:27 | [CRM-005] [@orchestrator] [MERGED] PR #6 → main 8de4c6e; CI green; QA PASS; security + code review APPROVED
2026-12-13 10:27 | [CRM-023] [@orchestrator] [IN-PROGRESS] size: M (+security: auth) — architect (design з brief/AC) → backend → QA ∥ security ∥ code review
2026-12-13 10:28 | [CRM-023] [@solution-architect] [IN-PROGRESS] Дизайн refresh/logout/rate limit/session check (design.md з Brief+AC, size M)
2026-12-13 10:34 | [CRM-023] [@solution-architect] [DONE] design.md (brief+AC R/L/S/C/T, без міграції, guard звіряє sid, без grace window, throttler 6.8.0, TRUST_PROXY) + amendment ADR 0003 → next: @backend-developer
2026-12-13 10:34 | [CRM-023] [@backend-developer] [IN-PROGRESS] Старт реалізації refresh/logout/session check/rate limit за design.md §7 (кроки 1-8) → next: @qa-engineer
2026-12-13 19:47 | [CRM-023] [@backend-developer] [DONE] refresh/logout/session check/ліміт сесій/rate limit реалізовано за design.md; build, typecheck, lint, test (246), test:e2e (182), db:drift зелені → next: @qa-engineer
2026-12-13 19:48 | [CRM-023] [@code-reviewer] [IN-PROGRESS] Code review PR #7 (refresh/logout/session check/rate limit)
2026-12-13 19:48 | [CRM-023] [@security-reviewer] [IN-PROGRESS] Security-рев'ю PR #7 (refresh-ротація, logout, sid-guard, rate limit)
2026-12-13 19:48 | [CRM-023] [@qa-engineer] [IN-PROGRESS] Матриця AC, 6 перевірок, evidence, qa-report
2026-12-13 19:50 | [CRM-023] [@qa-engineer] [APPROVED] QA pass: усі AC-R/L/S/C/T і exit check M5 покриті тестами, 6/6 перевірок зелені, evidence опубліковано (гілка evidence, CRM-023/), дефектів немає → next: @security-reviewer ∥ @code-reviewer
2026-12-13 19:51 | [CRM-023] [@code-reviewer] [APPROVED] PR #7: blocker/major немає, 5 minor + 4 nit (test env leak, флейк int AC-C1, Retry-After-email, OpenAPI-тест, PROJECT_STATUS); build/typecheck/lint/test зелені → next: @orchestrator
2026-12-13 19:51 | [CRM-023] [@security-reviewer] [CHANGES-REQUESTED] PR #7: 1 major (обхід per-email ліміту login через пробіли >320 символів), 2 minor (безстроковий лок-аут жертви; X-RateLimit-*-email як оракул активності), 2 nit; ротація/reuse/logout/guard/CSRF/TRUST_PROXY ок; audit чистий → next: @backend-developer
2026-12-13 19:52 | [CRM-023] [@backend-developer] [IN-PROGRESS] Правки за security/code review PR #7 (emailTracker, setHeaders, doc, тести) → next: @qa-engineer
2026-12-13 19:54 | [CRM-023] [@backend-developer] [DONE] Правки за security (#1 major emailTracker/схема, #3 setHeaders+Retry-After) і code review (minor #1-#5); build/typecheck/lint/test 250/e2e 187/db:drift зелені → next: @security-reviewer
2026-12-13 19:55 | [CRM-023] [@code-reviewer] [APPROVED] Re-review 2a62a22: minor #1-#5 закрито, security #1/#3 і AuthThrottlerGuard коректні; build/typecheck/lint/test (250) зелені, нових зауважень вище nit немає → next: @orchestrator
2026-12-13 19:56 | [CRM-023] [@security-reviewer] [APPROVED] Re-review PR #7 (6692779): #1 major закрито (normalize→length + max(320)), #3 закрито (без *-email заголовків), #2 задокументовано (CRM-031), AuthThrottlerGuard ок; test 250, e2e 187, typecheck/lint/audit зелені → next: @orchestrator
2026-12-13 19:58 | [CRM-023] [@orchestrator] [MERGED] PR #7 → main d06dfc5; CI green; QA PASS; security + code review APPROVED (після раунду виправлень)
2026-12-13 19:58 | [CRM-006] [@orchestrator] [IN-PROGRESS] size: L — повний маршрут; CRM-024–026 (P1/P2, потребують пошти) свідомо після M6 за roadmap → next: @product-manager
2026-12-13 20:05 | [CRM-006] [@product-manager] [IN-PROGRESS] Brief CRM-006: скоуп, розбиття L на зрізи, out of scope, оновлення BACKLOG
2026-12-13 20:12 | [CRM-006] [@product-manager] [DONE] brief.md; L розбито на CRM-006 (воркспейси, guard членства/ролей, шаблон ізоляції) і CRM-032 (керування членами); CRM-033 (інвайти, після M8) і CRM-034 (ownership/видалення, потребує рішення) у BACKLOG; 3 некритичні питання зі значеннями за замовчуванням → next: @business-analyst
2026-12-13 20:01 | [CRM-006] [@business-analyst] [IN-PROGRESS] Пишу spec.md зрізу 1: воркспейси (список/створення/перегляд/перейменування), guard членства і ролей, шаблон тестів ізоляції
2026-12-13 20:03 | [CRM-006] [@business-analyst] [DONE] spec.md: 7 stories, AC1.x-AC7.x, BR1-BR16, матриця ролей, 404-правила, ліміт 20 (409), шаблон ізоляції T1-T10; питання до архітектора винесено, до користувача не блокують → next: @solution-architect
2026-12-13 20:04 | [CRM-006] [@solution-architect] [IN-PROGRESS] Дизайн зрізу 1 воркспейсів: ADR 0004 (селектор воркспейсу), design.md, guard-и, ліміт, шаблон ізоляції
2026-12-13 20:12 | [CRM-006] [@solution-architect] [DONE] ADR 0004 accepted (селектор у шляху /v1/workspaces/:workspaceId); design.md: guard 404/403, ліміт через advisory lock + gated CTE (spike), без міграції, фікстура і шаблон T1-T10 → next: @backend-developer
2026-12-13 21:00 | [CRM-006] [@backend-developer] [IN-PROGRESS] Реалізація зрізу 1 за design.md §8 (кроки 1-12): guard членства/ролей, воркспейси, ліміт, фікстура, сторож, скіли
2026-12-13 20:21 | [CRM-006] [@backend-developer] [DONE] Зріз 1 воркспейсів: GET/POST/GET one/PATCH, guard членства/ролей, ліміт через advisory lock (batch), фікстура tenancy, сторож OpenAPI, скіли; build/typecheck/lint/test(345)/test:e2e(251)/db:drift зелені → next: @qa-engineer
2026-12-13 20:22 | [CRM-006] [@code-reviewer] [IN-PROGRESS] Рев'ю PR #8: воркспейси, guard-и, фікстура ізоляції, сторож OpenAPI, скіли
2026-12-13 20:22 | [CRM-006] [@security-reviewer] [IN-PROGRESS] Security-рев'ю PR #8 (воркспейси, guard членства, ліміт, raw SQL) → next: @security-reviewer
2026-12-13 20:22 | [CRM-006] [@qa-engineer] [IN-PROGRESS] Матриця AC→тест, 5 перевірок + db:drift, evidence (:3100, dev-БД), qa-report → next: @qa-engineer
2026-12-13 20:24 | [CRM-006] [@security-reviewer] [APPROVED] Security-рев'ю PR #8: blocker/major немає; 5 minor (XSS-контракт назви, сліпі зони сторожа, bidi, throttling, лок ліміту для майбутніх owner-шляхів) + 2 nit; audit чистий, unit 345/345 → next: @orchestrator
2026-12-13 20:25 | [CRM-006] [@code-reviewer] [APPROVED] Code review PR #8: 0 blocker, 0 major, 4 minor (сторож поза {workspaceId}, createdAt фікстури, шаблон nestjs-module, ручні URL в еталоні), 8 nit; build/typecheck/lint/test зелені → next: @orchestrator
2026-12-13 20:25 | [CRM-006] [@qa-engineer] [APPROVED] 0 дефектів, AC покриті, сторож OpenAPI доведено; build/typecheck/lint/test(345)/test:e2e(251)/db:drift зелені; evidence в гілці evidence → next: @security-reviewer, @code-reviewer
2026-12-13 20:29 | [CRM-006] [@backend-developer] [DONE] Раунд виправлень PR #8: сторож з роутера Express + конвенція :workspaceId + self-check, фікстура в минулому, bidi/zero-width у назві, MinRole = найсуворіший, plain-text контракт, скіли; 6/6 перевірок зелені → next: @orchestrator
2026-12-13 20:30 | [CRM-006] [@code-reviewer] [APPROVED] Re-review PR #8 (d4537e9..697f18d): M1-M4 закрито; новий minor R1 (ZWJ/ZWNJ відкидаються, LRM/RLM ні) + 3 nit; build/typecheck/lint/unit 364 зелені → next: @orchestrator
2026-12-13 20:30 | [CRM-006] [@security-reviewer] [APPROVED] Re-review 697f18d: #1 #2 #3 #6 #7 закрито, #4/#5 у backlog (CRM-035, CRM-032/034); 2 nit (решта Cf-символів, префікс /v1 у сторожі); unit 364, e2e 256, audit чистий → next: @orchestrator
2026-12-13 20:32 | [CRM-006] [@backend-developer] [DONE] Виправлено регресію R1/N1: заборона Unicode Cf крім ZWJ/ZWNJ (емодзі-послідовності, перська), коментар max(400); build/typecheck/lint/test(372)/test:e2e(257) зелені → next: @orchestrator
2026-12-13 20:32 | [CRM-006] [@orchestrator] [DONE] Правку R1/N1 (Cf крім ZWJ/ZWNJ) перевірено вручну; handoff.md → next: CI + merge PR #8
2026-12-13 20:34 | [CRM-006] [@orchestrator] [MERGED] PR #8 → main a3ea63a; CI green; QA PASS; security + code review APPROVED
2026-12-13 20:34 | [CRM-032] [@orchestrator] [IN-PROGRESS] size: M (+security: ролі/доступ) — architect (design з Brief/AC) → backend → QA ∥ security ∥ code review
2026-12-13 20:34 | [CRM-032] [@solution-architect] [IN-PROGRESS] Дизайн керування членами воркспейсу (design.md з Brief/AC) → next: —
2026-12-13 20:41 | [CRM-032] [@solution-architect] [DONE] design.md (Brief+AC, контракт members, матриця прав, інваріант ≥1 owner через advisory lock + CTE, lock ліміту owned при підвищенні; спайки S1–S5) + ADR 0005 пагінація; міграції немає; Q1–Q3 не блокують → next: @backend-developer
2026-12-13 20:41 | [CRM-032] [@backend-developer] [IN-PROGRESS] Реалізація design.md §8 (members: list/PATCH/DELETE, locks, CTE) → next: —
2026-12-13 20:52 | [CRM-032] [@backend-developer] [DONE] Реалізовано members (list/PATCH/DELETE/me, locks+CTE, UuidOrNotFoundPipe, пагінація ADR 0005); AC1.1–AC5.3 і T1–T10 покрито тестами; build/typecheck/lint/test/test:e2e/db:drift зелені → next: @qa-engineer
2026-12-13 20:53 | [CRM-032] [@security-reviewer] [IN-PROGRESS] Security review PR #9 (members: list/PATCH role/DELETE, advisory locks + CTE)
2026-12-13 20:53 | [CRM-032] [@code-reviewer] [IN-PROGRESS] Code review PR #9 (члени воркспейсу)
2026-12-13 20:56 | [CRM-032] [@security-reviewer] [APPROVED] Security review PR #9: ескалація/TOCTOU/гонки/ліміт owned/IDOR/enumeration/SQL/пагінація — blocker/major/minor немає, 5 nit; audit --prod чистий; рев'ю опубліковано → next: @orchestrator
2026-12-13 20:57 | [CRM-032] [@code-reviewer] [APPROVED] Code review PR #9: 0 blocker / 0 major / 7 minor / 7 nit (code-review.md; рев'ю опубліковано в PR) → next: @orchestrator
2026-12-14 01:47 | [CRM-032] [@qa-engineer] [IN-PROGRESS] QA PR #9: матриця AC, 5 перевірок + db:drift, evidence → next: —
2026-12-14 01:47 | [CRM-032] [@qa-engineer] [APPROVED] AC1.1–AC5.3 і T1–T10 покрито; build/typecheck/lint/test(448)/test:e2e(389, 3 прогони)/db:drift зелені; гонки стабільні (8×int); evidence у гілці evidence/CRM-032; дефектів немає (3 minor-прогалини) → next: @security-reviewer ∥ @code-reviewer
2026-12-14 01:50 | [CRM-032] [@backend-developer] [DONE] Раунд виправлень M1–M7 + N1–N4,N7 за code-review (verdict-CTE, pageOf, тести M2/M7, cleanup); 6/6 перевірок зелені, не комічено → next: @orchestrator
2026-12-14 01:52 | [CRM-032] [@code-reviewer] [APPROVED] Re-review PR #9 (63bb9c1..ecd6581): M1–M7 і N1–N4, N7 закрито; 3 нові nit; typecheck/lint/test(436)/build зелені, test:e2e — за security → next: @orchestrator
2026-12-14 01:52 | [CRM-032] [@security-reviewer] [APPROVED] Re-review ecd6581 (єдиний SQL-вердикт): матриця прав, caller під lock-ом, порядок lock-ів, інваріант ≥1 owner і ліміт owned не послаблені; test 436 + test:e2e 390 зелені; новий nit #6 → next: @orchestrator
2026-12-14 01:53 | [CRM-032] [@orchestrator] [DONE] Усі гейти пройдено (QA PASS, security + code re-review APPROVED); handoff.md → next: CI + merge PR #9
2026-12-14 01:54 | [CRM-032] [@orchestrator] [MERGED] PR #9 → main 314a18a; CI green; QA PASS; security + code review APPROVED; milestone 6 закрито
2026-12-14 01:54 | [CRM-007] [@orchestrator] [IN-PROGRESS] size: L — повний маршрут (milestone 7) → next: @product-manager
2026-12-14 02:05 | [CRM-007] [@product-manager] [IN-PROGRESS] Brief першого CRM-зрізу: скоуп, ролі, soft delete, розбиття L на зрізи, оновлення BACKLOG → next: —
2026-12-14 02:15 | [CRM-007] [@product-manager] [DONE] brief.md: L розбито на CRM-007 (компанії) і CRM-036 (контакти); BACKLOG: CRM-036..039 todo, наступний ID CRM-040; дефолти ролей і soft delete без блокерів → next: @business-analyst
2026-12-14 02:30 | [CRM-007] [@business-analyst] [IN-PROGRESS] Spec компаній: stories, AC, BR, доменна модель, відкриті питання → next: @solution-architect
2026-12-14 03:10 | [CRM-007] [@business-analyst] [DONE] spec.md: 7 stories, ~110 AC, BR1-BR21, T1-T10 для компаній, erDiagram; блокуючих питань для користувача немає → next: @solution-architect
2026-12-14 02:00 | [CRM-007] [@solution-architect] [IN-PROGRESS] Дизайн компаній (CRUD, список, soft delete/restore/корзина) + ADR 0006 soft delete
2026-12-14 02:08 | [CRM-007] [@solution-architect] [DONE] design.md (контракт 6 ендпойнтів, Zod, модель companies з ICU-колацією name і citext industry, індекси (workspace_id, sort, id), умовні updateMany без транзакцій, AC→тести) + ADR 0006 soft delete accepted; spike-и S1-S9; Q1-Q6 закрито → next: @database-engineer
2026-12-14 02:08 | [CRM-007] [@database-engineer] [IN-PROGRESS] Крок 1: модель Company, міграція add_companies (ICU-колація, citext, 3 індекси), resetDatabase, I2 → next: @backend-developer
2026-12-14 02:11 | [CRM-007] [@database-engineer] [DONE] Модель Company + міграція add_companies (ICU-колація name, citext industry, 3 індекси, FK cascade), resetDatabase, I2; db:drift порожній, 5/5 перевірок зелені → next: @backend-developer
2026-12-14 02:12 | [CRM-007] [@backend-developer] [IN-PROGRESS] Кроки 2-10: common/text, escape-like, soft-delete, схеми, сервіс, контролер, тести (unit/int/e2e), README → next: @qa-engineer
2026-12-14 02:20 | [CRM-007] [@backend-developer] [DONE] Кроки 2-10: companies (text/escape-like/soft-delete, схеми, сервіс, контролер, README, unit/e2e T1-T10/int-гонки); build/typecheck/lint/test/test:e2e/db:drift зелені → next: @qa-engineer
2026-12-14 02:21 | [CRM-007] [@security-reviewer] [IN-PROGRESS] Security review PR #11 (companies CRUD, soft delete ADR 0006, пошук/сортування, website)
2026-12-14 02:21 | [CRM-007] [@qa-engineer] [IN-PROGRESS] QA компаній: матриця AC, 5 перевірок, evidence
2026-12-14 02:21 | [CRM-007] [@code-reviewer] [IN-PROGRESS] Рев'ю PR #11 (компанії, еталон бізнес-ресурсу)
2026-12-14 02:23 | [CRM-007] [@security-reviewer] [APPROVED] Security review PR #11: blocker 0, major 0, minor 2 (website з \ в authority, нема квоти/rate limit), nit 4; audit чистий, unit 601/601 → next: @code-reviewer
2026-12-14 02:24 | [CRM-007] [@code-reviewer] [APPROVED] Рев'ю PR #11: 0 blocker/major, 3 minor (escape ZWNJ/ZWJ у text.ts, асерт гонки AC3.13, винести recording fake до CRM-036), 4 nit; build/typecheck/lint/test зелені → next: @orchestrator
2026-12-14 02:25 | [CRM-007] [@qa-engineer] [APPROVED] QA pass: матриця AC повна, +7 тестів (companies-qa), 5/5+drift зелені, evidence у гілці evidence/CRM-007 → next: @orchestrator
2026-12-14 02:30 | [CRM-007] [@backend-developer] [IN-PROGRESS] Раунд виправлень за рев'ю (website: заборона \ " < > тощо, escape ZWNJ/ZWJ, асерт гонки, коментар body:, AC3.10) → next: @code-reviewer
2026-12-14 02:35 | [CRM-007] [@backend-developer] [DONE] Раунд виправлень за рев'ю: website без \ " < > ` { } | ^ (+unit/e2e), escape ZWNJ/ZWJ у text.ts/spec, строгий асерт AC3.13, коментар body:, уточнено AC3.10/BR14; build/typecheck/lint зелені, unit 653/653, e2e 479 passed (+2 todo) → next: @code-reviewer
2026-12-14 02:30 | [CRM-007] [@security-reviewer] [APPROVED] Re-review fix round 6f9e6fb..078c7be: minor #1 (website \ " < > тощо) закрито, легітимні %-encoded/query/fragment/IDN/IPv6 URL проходять; нові: 2 nit (сирий | { } ^ → 400, ' дозволена); unit 609/609 → next: @orchestrator
2026-12-14 02:30 | [CRM-007] [@code-reviewer] [APPROVED] Re-review fix round 6f9e6fb..078c7be: minor 1 (\uXXXX у text.ts/spec, регексп еквівалентний), minor 2 (асерт AC3.13), nit body: — закрито; нові: 1 minor docs (BR3/design не згадують нові заборонені символи), 2 nit; typecheck/lint/unit зелені → next: @orchestrator
2026-12-14 | [CRM-007] [@orchestrator] [APPROVED] all gates passed (QA pass, security + code re-review APPROVED); handoff.md written → next: merge PR #11, then CRM-036
2026-12-14 | [CRM-007] [@orchestrator] [MERGED] PR #11 → main 090e85a → next: CRM-036 (@business-analyst)
2026-12-14 | [CRM-036] [@business-analyst] [IN-PROGRESS] Пишу spec.md контактів (поля, зв'язок з компанією, унікальність email, фільтри, soft delete/restore, T1–T10 + T5, гонки, AC боргу CRM-007) → next: @solution-architect
2026-12-14 | [CRM-036] [@business-analyst] [DONE] spec.md: S0 (борг CRM-007) + S1–S8, 157 AC, BR1–BR22, T1–T10 з T5, гонки; блокуючих питань немає (D1–D12 дефолти, Q1–Q7 архітектору) → next: @solution-architect
2026-12-14 | [CRM-036] [@solution-architect] [IN-PROGRESS] design.md контактів: відповіді на Q1–Q7, модель даних, план для DB/Backend
2026-12-14 | [CRM-036] [@solution-architect] [DONE] design.md (Q1–Q7, spikes S1–S11): partial unique email + P2002→409 by index name, composite FK (workspace_id, company_id) NO ACTION + scoped pre-check without locks/tx, batched scoped company lookup, ICU collations, NULLS LAST, full-name q without generated column, notes kept, S0 as first commits; ADR 0007 accepted + 0006 amendment; NEEDS-INPUT: none → next: @database-engineer
2026-12-14 | [CRM-036] [@backend-developer] [IN-PROGRESS] S0 (борг CRM-007): хелпери prisma-fake, source-hygiene, \uXXXX, UpdateCompanyBody у design CRM-007
2026-12-14 | [CRM-036] [@backend-developer] [DONE] S0: prisma-fake (recordingDelegate/guardedPrisma/expectScopedCalls)+самоперевірка, source-hygiene (5 файлів → \uXXXX), companies.service.spec на хелперах, UpdateCompanyBody у design CRM-007; build/typecheck/lint зелені, unit 692 (було 653), e2e 479+2 todo → next: @database-engineer
2026-12-14 | [CRM-036] [@database-engineer] [IN-PROGRESS] схема Contact, міграція add_contacts, інтеграційні тести схеми (крок 2)
2026-12-14 | [CRM-036] [@database-engineer] [DONE] Contact schema + міграція 20261214025213_add_contacts (partial unique email, складений FK NO ACTION, ICU-колації вручну), I2 у schema/migrations int-spec, TRUNCATE contacts; build/typecheck/lint/test(692)/e2e(493+2)/db:drift зелені → next: @backend-developer
2026-12-14 | [CRM-036] [@backend-developer] [IN-PROGRESS] кроки 3–10: common/email+prisma-errors, src/contacts, unit/e2e/isolation/concurrency тести, README, Swagger
2026-12-14 | [CRM-036] [@backend-developer] [DONE] кроки 3–10: email.ts, prisma-errors, src/contacts, unit 856 (було 692), e2e 607+1 todo (було 493+2), isolation T1–T10+T5, int-гонки (10), README; build/typecheck/lint/db:drift зелені; відхилення: AC1.12 ÉLODIE (BR2 ASCII) → next: @qa-engineer
2026-12-14 09:50 | [CRM-036] [@code-reviewer] [IN-PROGRESS] code review PR #12 (head 518bf7b): contacts module, S0 helpers, migration
2026-12-14 09:51 | [CRM-036] [@security-reviewer] [IN-PROGRESS] security review PR #12 (contacts + S0 + migration add_contacts)
2026-12-14 09:51 | [CRM-036] [@qa-engineer] [IN-PROGRESS] QA contacts: матриця AC→тест, прогалини в contacts-qa.e2e-spec.ts, 5 перевірок, evidence
2026-12-14 09:52 | [CRM-036] [@security-reviewer] [APPROVED] security review PR #12 (518bf7b): blocker 0, major 0, minor 1 (rate limit/квота + розгортання q, carry-over), nit 3; unit 773/typecheck/lint/audit зелені → next: @orchestrator
2026-12-14 09:53 | [CRM-036] [@code-reviewer] [APPROVED] Code review 518bf7b: blocker/major немає; 2 minor (сторож-кейс update error path ковтає помилки guardedPrisma; expectScopedCalls не бачить relation select/include і вкладені фільтри), 7 nit; build/typecheck/lint/unit 856 зелені; review https://github.com/hansmen/crm-duet/pull/12#pullrequestreview-6328171259 → next: @orchestrator
2026-12-14 09:56 | [CRM-036] [@qa-engineer] [APPROVED] QA pass: 8 нових e2e (contacts-qa), 5 перевірок зелені, evidence evidence/CRM-036 (5f1c641) → next: @orchestrator
2026-12-14 | [CRM-036] [@orchestrator] [APPROVED] all gates passed (QA pass, security + code review APPROVED); code review minor 1 fixed (one-line test assertion); handoff.md written → next: merge PR #12, then CRM-037
2026-12-14 | [CRM-036] [@orchestrator] [MERGED] PR #12 → main 1095007 → next: CRM-037 (@product-manager/@business-analyst)
2026-12-14 | [CRM-007] [@tech-writer] [IN-PROGRESS] step 11: update skills tenant-isolation and api-contract to ADR 0004-0007 templates, companies/contacts as reference
2026-12-14 | [CRM-007] [@tech-writer] [DONE] skills updated: tenant-isolation (scoped()/soft-delete writes, ADR 0007 composite FK + batched lookup, shared common helpers, isUniqueViolation 409, T1-T10, prisma-fake guardedPrisma/expectScopedCalls, expectDeletedInvisible, snapshot*, source-hygiene, route guard), api-contract (/v1 workspace path, status codes, pageOf envelope, text schemas, design table, Swagger checklist); docs/adr not changed, no code changed → next: @orchestrator
2026-12-14 | [CRM-037] [@product-manager] [IN-PROGRESS] brief: пайплайни/стадії + угоди, розбиття на PR, дефолти продукту
2026-12-14 | [CRM-037] [@product-manager] [DONE] brief.md: розбиття CRM-037 (пайплайни+стадії, M/L) + новий CRM-040 (угоди, L), CRM-038 тепер залежить від CRM-040; дефолти: пайплайн «Sales» з воркспейсом, тип стадії open/won/lost, сума в мінорних одиницях + ISO 4217, reorder одним оператором, soft delete, без історії переміщень; NEEDS-INPUT: none → next: @business-analyst
2026-12-14 | [CRM-037] [@business-analyst] [IN-PROGRESS] spec.md: S0 борг CRM-036, пайплайни, стадії, reorder, дефолтний Sales + backfill, ізоляція, гонки
2026-12-14 | [CRM-037] [@business-analyst] [DONE] spec.md: S0-S13, AC/BR/D1-D14, Q1-Q12 для архітектора; NEEDS-INPUT: none → next: @solution-architect
2026-12-14 10:09 | [CRM-037] [@solution-architect] [IN-PROGRESS] design.md: відповіді Q1–Q12, spike-и SQL (reorder/advisory lock/CTE/backfill/citext), план S0→DB→backend, матриця AC↔тести
2026-12-14 10:23 | [CRM-037] [@solution-architect] [DONE] design.md (Q1–Q12, spike-и P1–P17, план S0→DB→BE, матриця AC↔тести, ризики) + ADR 0008 (впорядковані колекції: deferrable unique, lock + gated CTE) і ADR 0009 (дефолтні дані воркспейсу); NEEDS-INPUT: none → next: @backend-developer (S0)
2026-12-14 | [CRM-037] [@backend-developer] [IN-PROGRESS] S0 (борг CRM-036): relation-сторож у prisma-fake, парсер schema.prisma, expectDeletedInvisible paginated/getById, nits 4–7, 9
2026-12-14 | [CRM-037] [@backend-developer] [DONE] S0: сторож ловить relation select/include/_count, вкладені relation-фільтри (AND/OR/NOT) і nested data без workspaceId, allowRelations з обґрунтуванням; парсер schema.prisma; nits 4–7, 9; build/typecheck/lint зелені, test 904 (було 856), test:e2e 615 (+1 todo); схема/міграції/код пайплайнів не чіпались → next: @database-engineer
2026-12-14 | [CRM-037] [@database-engineer] [IN-PROGRESS] крок 2: schema.prisma Pipeline/Stage, міграція add_pipelines_and_stages (deferrable, CHECK, ICU, backfill), I2/I3, resetDatabase
2026-12-14 | [CRM-037] [@database-engineer] [DONE] schema Pipeline/Stage + міграція 20261214103000_add_pipelines_and_stages (deferrable unique, CHECK, ICU, backfill Sales), застосовано до dev/test, I2/I3 (+19 тестів), resetDatabase; build/typecheck/lint/test 904/test:e2e 634/db:drift зелені; seed — на кроці 3 (insertDefaultPipelines) → next: @backend-developer
2026-12-14 | [CRM-037] [@backend-developer] [IN-PROGRESS] кроки 3–13: default-pipeline, workspace/register default Sales, pipeline-statements, PipelinesModule, тести T1–T10, гонки, README
2026-12-14 | [CRM-037] [@backend-developer] [DONE] кроки 3–13: default-pipeline (U6), Sales у POST /workspaces (CTE) і реєстрації (nested create) і seed, isUniqueViolation+P2010, locks 6037/6137, pipeline-statements (raw SQL, 6 будівників), PipelinesModule (12 маршрутів), Zod/Swagger, README; unit 1041 (було 904), e2e 758+1 todo (було 634), T1–T10, гонки S12 x10, fault injection; build/typecheck/lint/test/test:e2e/db:drift зелені → next: @qa-engineer
2026-12-14 10:48 | [CRM-037] [@code-reviewer] [IN-PROGRESS] Code review PR #13 (pipelines/stages, raw SQL, S0 guard)
2026-12-14 10:48 | [CRM-037] [@security-reviewer] [IN-PROGRESS] security review of PR #13 (pipelines/stages raw SQL, advisory locks, isolation, registration CTE, backfill)
2026-12-14 10:48 | [CRM-037] [@qa-engineer] [IN-PROGRESS] QA: AC matrix, gap tests (pipelines-qa.e2e-spec.ts), full checks, evidence on :3100
2026-12-14 10:51 | [CRM-037] [@security-reviewer] [CHANGES-REQUESTED] security review PR #13: blocker 0, major 1 (корзини pipelines/stages ?deleted=only без пагінації/take — DoS спільного процесу), minor 1 (ключ pipelineStagesLock з неперевіреного path id, включити ws), nit 1 (CRM-035); raw SQL/ізоляція/T5/reorder/ролі/реєстрація/backfill/P2010 — OK; review https://github.com/hansmen/crm-duet/pull/13#pullrequestreview-6329103209 → next: @backend-developer
2026-12-14 10:52 | [CRM-037] [@code-reviewer] [APPROVED] Code review 3e0b358: blocker/major немає; 3 minor (U5 workspace_id не потаблично — маскує пропущений фільтр; S0-сторож пропускає _count: true і не обходить orderBy; stagesDistinct не в ICU-колації → можливий 500), 7 nit; build/typecheck/lint/unit 1041 зелені; review https://github.com/hansmen/crm-duet/pull/13#pullrequestreview-6329126685 → next: @orchestrator
2026-12-14 10:56 | [CRM-037] [@qa-engineer] [APPROVED] QA pass: 171 AC покрито, +31 тест (pipelines-qa.e2e-spec.ts), build/typecheck/lint/test 1041/test:e2e 789/db:drift зелені, concurrency ×3 17/17, evidence evidence/CRM-037 (71ac8c8); дефектів blocker/major/minor немає → next: @security-reviewer ∥ @code-reviewer
2026-12-14 10:57 | [CRM-037] [@backend-developer] [IN-PROGRESS] fix round за security/code/QA рев'ю (пагінація корзин/списків, ключ pipelineStagesLock, сторожі U5/S0, COLLATE, нітпіки)
2026-12-14 11:03 | [CRM-037] [@backend-developer] [DONE] fix round: корзини/списки пагіновані (ADR 0005), lock-ключ ws+pipeline, U5 потаблично, S0 _count/orderBy, COLLATE und-x-icu, нітпіки; build/typecheck/lint/db:drift зелені, unit 1065 (було 1041), e2e+int 791+1 todo (було 789) → next: @security-reviewer + @code-reviewer
2026-12-14 11:07 | [CRM-037] [@security-reviewer] [APPROVED] re-review fix round 0c3bfba: major #1 закрито (корзини/списки пагіновані, limit ≤ 100, count з тим самим scoped where, порядок deletedAt desc/id desc, withStages лише для сторінки); minor #2 закрито (ключ hashtext(ws||':'||p), lock першим у всіх 5 записах); залишок minor 2a — 32-бітний hashtext з path id можна підібрати офлайн (не блокує, → CRM-040); unit 1065/typecheck/lint зелені → next: @orchestrator
2026-12-14 11:07 | [CRM-037] [@code-reviewer] [APPROVED] re-review fix round 0c3bfba: m1 (U5 по CTE — 16/16 мутацій ловить), m2 (_count/orderBy, без хибних спрацювань на companies/contacts), m3 (COLLATE und-x-icu), nits, QA I2 закрито; пагінація активних списків узгоджена з ADR 0005/D5; нові: 4 nit; unit 1065/typecheck/lint зелені → next: @orchestrator
2026-12-14 | [CRM-037] [@orchestrator] [APPROVED] all gates passed (QA pass, security + code re-review APPROVED); handoff.md written; lean process adopted (ORCHESTRATION §2) → next: merge PR #13, then pause (user request)
2026-12-14 | [CRM-037] [@orchestrator] [MERGED] PR #13 → main 08c29cf → next: CRM-040 (paused by user)
2026-12-17 | [CRM-040] [@solution-architect] [IN-PROGRESS] design.md угод (spec + модель + API + lock-и + план), економний режим
2026-12-17 | [CRM-040] [@solution-architect] [DONE] design.md: spec 30 AC + модель (deals, складені FK, CHECK-и) + API 7 маршрутів + lock-и (shared/exclusive 6137, ключ з рядка свого ws — закриває minor 2a) + план для одного виконавця; NEEDS-INPUT немає → next: @backend-developer
2026-12-17 | [CRM-040] [@backend-developer] [IN-PROGRESS] S0 + міграція add_deals + модуль deals + тести
2026-12-17 | [CRM-040] [@backend-developer] [DONE] S0 (lock-ключ з рядка свого ws, нітпіки, ADR 0008) + міграція add_deals + модуль deals (7 маршрутів, noDeals у DELETE стадії/пайплайна) + README; build/typecheck/lint ✓, unit 1214, e2e+int 887, db:drift чисто → next: @qa-engineer ∥ @code-reviewer
2026-12-17 | [CRM-040] [@code-reviewer] [IN-PROGRESS] Рев'ю PR #14 (diff + security-чекліст, економний режим)
2026-12-17 | [CRM-040] [@qa-engineer] [IN-PROGRESS] матриця 30 AC, прогалини в deals-qa.e2e, deals-concurrency.int
2026-12-17 | [CRM-040] [@qa-engineer] [APPROVED] 30 AC покрито; +7 тестів deals-qa.e2e (прогалини restore/межі/формат помилки/no-store); свої e2e+int 15/15, lint/typecheck ✓; дефектів немає → next: @code-reviewer / оркестратор (коміт нового файлу)
2026-12-17 | [CRM-040] [@code-reviewer] [APPROVED] PR #14 c5b0d8a: blocker 0, major 0, minor 3 (stale 200 у move під гонкою, 500 у withRefs під гонкою, PATCH contact check-then-act), nit 3; security — без знахідок зі сценарієм → next: @orchestrator (merge; minor — на розсуд/борг)
2026-12-17 | [CRM-040] [@orchestrator] [APPROVED] gates passed (QA pass, code+security review APPROVED, 3 minor deferred to CRM-038); handoff.md written → next: merge PR #14
2026-12-17 | [CRM-040] [@orchestrator] [IN-PROGRESS] CI red: flaky id mutation in stages.e2e AC9.5 (id ending in '0' stayed the same, 1/16) — fixed in test → next: CI, merge PR #14
2026-12-17 | [CRM-040] [@orchestrator] [MERGED] PR #14 → main 0440dad → next: CRM-038 (tasks, lean mode)
2026-12-17 | [CRM-038] [@solution-architect] [IN-PROGRESS] brief+spec+design задач (CRUD, прив'язка, виконавець, фільтри) + S0 гонок CRM-040
2026-12-17 | [CRM-038] [@solution-architect] [DONE] design.md (brief+spec 26 AC + design): задачі з 3 складеними FK цілей, assignee FK→memberships ON DELETE SET NULL (assignee_id) (spike: drift зелений, warning Prisma), S0 move/restore/withRefs угод (+ знайдено 500 у restore∥restore); NEEDS-INPUT немає → next: @backend-developer
2026-12-17 | [CRM-038] [@backend-developer] [IN-PROGRESS] S0 (CRM-040 debt) → migration add_tasks → src/tasks → tests
2026-12-17 | [CRM-038] [@backend-developer] [DONE] S0 + міграція add_tasks + src/tasks + тести (unit/e2e/isolation/races) + README; build/typecheck/lint/test(1312)/test:e2e(972)/db:drift зелені → next: @qa-engineer ∥ @code-reviewer
2026-12-17 12:02 | [CRM-038] [@code-reviewer] [IN-PROGRESS] рев'ю PR #15 (код + security, економний режим)
2026-12-17 | [CRM-038] [@qa-engineer] [IN-PROGRESS] матриця 26 AC, прогалини → tasks-qa.e2e-spec, запуск лише свого + int гонок
2026-12-17 | [CRM-038] [@qa-engineer] [APPROVED] 26 AC покрито, +6 тестів tasks-qa.e2e-spec, свій файл + 2 int гонок 20/20 зелені, дефектів немає → next: @security-reviewer ∥ @code-reviewer
2026-12-17 12:04 | [CRM-038] [@code-reviewer] [APPROVED] код+security PR #15 @437e582: blocker/major/minor 0, nit 3 (stages.service.ts:47 довгий JSDoc, голий блок у deals withRefs, зайвий stageFound у moveDealSql); PR review COMMENT опубліковано → next: @orchestrator (коміт/пуш артефактів, мердж після CI)
2026-12-17 | [CRM-038] [@orchestrator] [MERGED] PR #15 → main 2d9f78d → next: CRM-039 (activity history, lean mode)
2026-12-17 | [CRM-039] [@solution-architect] [IN-PROGRESS] brief+spec+design історії активностей, ADR 0010 курсорна пагінація
2026-12-17 | [CRM-039] [@solution-architect] [DONE] design.md (brief+spec 30 AC+design: нотатки + події угод deal_created/deal_stage_changed в тому ж CTE, activities з 3 складеними FK, курсор ADR 0010), spike PG17 FOR UPDATE ок; NEEDS-INPUT немає → next: @backend-developer
2026-12-17 | [CRM-039] [@backend-developer] [IN-PROGRESS] S0 nits, migration add_activities, activities module, deal events, tests
2026-12-17 | [CRM-039] [@backend-developer] [DONE] S0 nits, міграція add_activities (+3 ручні CHECK), activities (5 маршрутів, курсор ADR 0010), події в createDealSql/moveDealSql (CTE, move FOR UPDATE), тести unit/e2e/ізоляція T1–T10/гонки R1–R3; 5 перевірок + db:drift зелені → next: @qa-engineer ∥ @code-reviewer
2026-12-17 12:31 | [CRM-039] [@code-reviewer] [IN-PROGRESS] Рев'ю PR #16 (activity feed, events in deals, cursor, ADR 0010) + security checklist
2026-12-17 12:31 | [CRM-039] [@qa-engineer] [IN-PROGRESS] матриця 30 AC, qa-тести, evidence M7
2026-12-17 12:32 | [CRM-039] [@code-reviewer] [APPROVED] PR #16 @b097cc8: blocker/major немає, minor 1 (індекс кошика), nit 2; [security] чисто; поправка ADR 0010 п.5 обґрунтована → next: @orchestrator (merge після CI ∥ QA)
2026-12-17 12:33 | [CRM-039] [@qa-engineer] [APPROVED] 30 AC покрито, +5 e2e (14/14 з int), дефектів немає, evidence M7 в гілці evidence/CRM-039-M7 → next: @code-reviewer, @security-reviewer
2026-12-17 12:35 | [CRM-039] [@tech-writer] [IN-PROGRESS] PROJECT_STATUS для кінця M7 (економний режим)
2026-12-17 12:35 | [CRM-039] [@tech-writer] [DONE] PROJECT_STATUS updated for M7 → next: @orchestrator
2026-12-17 | [CRM-039] [@orchestrator] [APPROVED] gates passed (QA pass + M7 evidence, code+security review APPROVED); CI red on source-hygiene (literal ZWJ in QA test) → fixed; PROJECT_STATUS updated → next: CI, merge PR #16 (M7 complete)
2026-12-17 | [CRM-039] [@orchestrator] [MERGED] PR #16 → main 9e83feb (M7 complete)
2026-12-17 | [CRM-027,028,030,035] [@orchestrator] [IN-PROGRESS] tech-debt batch, one PR (lean mode; user decision) → next: @backend-developer
2026-12-18 | [M8] [@orchestrator] [DECISION] user: Redis/Mailpit via apt + CI services; first job = password reset (CRM-024); storage = local FS + S3 driver (docs/work/M8-decisions.md)
2026-12-18 09:00 | [CRM-027,028,030,035] [@backend-developer] [IN-PROGRESS] tech-debt batch: filter log, $transaction guard, session cleanup, write rate limit + quota
2026-12-18 | [CRM-027,028,030,035] [@backend-developer] [DONE] filter logs Prisma name/code only; no-interactive-$transaction guard test; session cleanup (batched, timer); write rate limit + workspace quotas + contacts q split cap; build/typecheck/lint/test 1455/e2e 1073+1 todo/db:drift green → next: @code-reviewer
2026-12-18 | [CRM-027,028,030,035] [@code-reviewer] [APPROVED] PR #17: 0 blocker/0 major; minor: restore quota before lookup (409 instead of 404 at the limit), COUNT without partial index, sessions without index on expires_at; nits: Retry-After→timeToBlockExpire, source-scan misses $transaction<T>(, double blank line, cleanup tick at shutdown → next: @orchestrator
2026-12-18 | [CRM-027,028,030,035] [@orchestrator] [APPROVED] review APPROVED; 2 nits fixed by orchestrator, minors deferred to next ticket S0 → next: CI, merge PR #17
2026-12-18 | [CRM-027,028,030,035] [@orchestrator] [MERGED] PR #17 → main 27c4fb9
2026-12-18 | [CRM-024] [@orchestrator] [IN-PROGRESS] M8 slice 1: Redis/BullMQ + Mailpit infra, password reset via queue (docs/work/M8-decisions.md) → next: @architect
2026-12-18 | [CRM-024] [@solution-architect] [DONE] design.md (brief+spec+design, 33 AC) + ADR 0011 (proposed): enqueue-for-every-email, HMAC-derived token, newest-token-wins, confirm as one CTE statement → next: @backend-developer
2026-12-18 | [CRM-024] [@backend-developer] [IN-PROGRESS] size: M/L; implementing queue/mail infra, migration, password reset request/confirm per design.md
2026-12-18 | [CRM-024] [@backend-developer] [DONE] queue/mail infra, migration, password-reset request/confirm + job, ADR 0011 accepted; build/typecheck/lint/test(1517)/e2e(1098)/drift green → next: @qa-engineer ∥ @code-reviewer ∥ @security-reviewer
2026-12-18 17:48 | [CRM-024] [@security-reviewer] [APPROVED] PR #18 security review: 0 blocker/major, 3 minor (requestId in Message-ID + shared secret; SMTP without requireTLS in prod; per-email limit lets an attacker block the victim's reset), 3 nit → next: @orchestrator
2026-12-18 | [CRM-024] [@code-reviewer] [APPROVED] code review PR #18: 0 blocker/major; 3 minor (worker `connected` flag only goes true→false so shutdown is forced; Mail is destroyed before Queue, so the shutdown order is implicit; a late `add` after a 503 delivers the email); 4 nit (1 [security]) → next: @orchestrator
2026-12-18 17:49 | [CRM-024] [@qa-engineer] [DONE] 17 нових e2e (password-reset-qa.e2e-spec.ts): конкурентний confirm, TTL, retry/failure, сесії, Redis down, ізоляція; дефектів нема, verdict PASS → next: @code-reviewer
2026-12-18 | [CRM-024] [@backend-developer] [DONE] fix round PR #18: opaque Message-ID + PASSWORD_RESET_SECRET, SMTP requireTLS in prod, worker/queue/prisma shutdown order, producer fails fast when Redis is down, redis:7.4 pin, nits; build/typecheck/lint/test(1526) green, e2e 1114 pass (+1 flaky R1 outside this ticket) → next: @orchestrator
2026-12-18 | [CRM-024] [@orchestrator] [MERGED] PR #18 → main efedf14 (code+security review APPROVED, QA PASS +17, fix round done, CI green); flaky R1 → CRM-041
2026-12-18 | [CRM-008] [@orchestrator] [IN-PROGRESS] M8 slice 2: attachments, StorageDriver (local FS + S3), user decision in docs/work/M8-decisions.md; S0 = CRM-041 flaky R1 → next: @architect
2026-12-18 | [CRM-008] [@solution-architect] [DONE] design.md (spec+design, 31 AC, S0 CRM-041 hypothesis) + ADR 0012 (proposed); Q1 purge → CRM-042 → next: @backend-developer
2026-12-18 18:13 | [CRM-008] [@backend-developer] [IN-PROGRESS] S0 CRM-041 + migration + StorageDriver + attachments module
2026-12-18 18:34 | [CRM-008] [@backend-developer] [DONE] S0 CRM-041 (H1 confirmed, test fixed) + attachments: migration, StorageDriver (local+S3), module, quotas, 31 AC tested; build/typecheck/lint ✔, test 1628, e2e 1194, db:drift ✔ → next: @qa-engineer ∥ @code-reviewer ∥ @security-reviewer
2026-12-18 18:35 | [CRM-008] [@qa-engineer] [IN-PROGRESS] QA: gap analysis AC + new tests attachments-qa.e2e-spec + M8 evidence
2026-12-18 18:38 | [CRM-008] [@security-reviewer] [CHANGES-REQUESTED] PR #19: major M1 (in-memory uploads have no concurrency limit, OOM by one account); minor: S3 errors with ARN/key in the log, quota per workspace rather than per account, Content-Length from the row; 4 nits → next: @backend-developer
2026-12-18 18:38 | [CRM-008] [@code-reviewer] [APPROVED] PR #19 review: 0 blocker/major, 5 minor (R1 still asserts rows[0]=deal_created under ms ties; stream error handler w/o headersSent branch + no mid-stream test; size vs Content-Length unchecked; views() after insert; AC23 test #3 races nothing), 6 nits → next: @orchestrator (fix round, no re-review)
2026-12-18 18:41 | [CRM-008] [@qa-engineer] [DONE] QA PASS: +65 tests (attachments-qa.e2e-spec), no defects; evidence evidence@b8bb9ef CRM-008-M8/ → next: @code-reviewer
2026-12-18 18:50 | [CRM-008] [@backend-developer] [DONE] fix round PR #19: upload slots (429/503) + Content-Length pre-check, S3 error sanitising, size check, stream-error handling, M1-M5, nits; CRM-043 in BACKLOG; build/typecheck/lint ✔, test 1633, e2e 1267, db:drift ✔ → next: @security-reviewer (re-review fix diff)
2026-12-18 18:51 | [CRM-008] [@security-reviewer] [CHANGES-REQUESTED] PR #19 re-review c943b35..6704233: M1 mostly fixed, but major M1-r2: an upload slot leaks forever if the client drops the connection before UploadSlotsGuard runs (close fired earlier; Node probe confirmed) → permanent 503 on uploads; minor: slowloris occupies the slots (no upload timeout); nits: local fs errors with path in the log, 411 behind a non-buffering proxy → next: @backend-developer
2026-12-18 | [CRM-008] [@orchestrator] [DONE] fix round 2 (slot leak on early close, body timeout) → next: @security-reviewer (re-review fix diff)
2026-12-18 18:53 | [CRM-008] [@security-reviewer] [APPROVED] PR #19 re-review 6704233..ca7b7e0: M1-r2 fixed (no slot leak); minor: req.setTimeout is an idle timeout (slowloris up to 300 s still possible; kills legitimate uploads when S3/DB are slow >60 s) → replace with an absolute deadline until req 'end', without re-review → next: @orchestrator
2026-12-18 | [CRM-008] [@orchestrator] [APPROVED] security re-review APPROVED; minor (idle timeout → absolute body deadline) fixed by orchestrator → next: CI, merge PR #19
2026-12-18 | [CRM-008] [@orchestrator] [MERGED] PR #19 → main d681485 (M8 complete) → next: @tech-writer PROJECT_STATUS
2026-12-18 | [M8] [@tech-writer] [DONE] PROJECT_STATUS for end of M8 (tests: unit 1636, e2e 1267+1 todo, db:drift clean); README local setup: Redis/Mailpit without Docker + env var names → next: @orchestrator
2026-12-19 | [CRM-045] [@solution-architect] [DONE] design (21 AC) + ADR 0013 → next: @backend-developer
2026-12-19 16:52 | [CRM-045] [@backend-developer] [IN-PROGRESS] implementing FTS per design.md
2026-12-19 17:08 | [CRM-045] [@backend-developer] [DONE] FTS: migration (trigger fallback, R1 hit), GET /search, perf.md, ADR 0013 accepted; build/typecheck/lint/test 1666/e2e 1313+1 todo/db:drift ✔ → next: @qa-engineer ∥ @code-reviewer
2026-12-19 | [CRM-042] [@orchestrator] [IN-PROGRESS] user decision: purge attachment trash after 30 days (temporary, revisit = CRM-044); bundle: orphan sweep, CRM-043 per-account quota, .env.example cleanup → next: @backend-developer
2026-12-19 16:31 | [CRM-042] [@backend-developer] [IN-PROGRESS] bundle: attachment trash purge + orphan sweep, CRM-043 owner quota, MINIO cleanup
2026-12-19 16:47 | [CRM-042] [@backend-developer] [DONE] trash purge (30 d, temporary → CRM-044) + orphan sweep (BullMQ schedulers), CRM-043 owner quota, MinIO cleanup; unit 1659, e2e 1277+1 todo, build/typecheck/lint/db:drift clean → next: @qa-engineer ∥ @code-reviewer
2026-12-19 16:48 | [CRM-042] [@code-reviewer] [CHANGES-REQUESTED] PR #21: 1 major [security] (orphan sweep has no brake/flag — bucket wipe on DB-restore/misconfig), 3 minor (restore/purge race via clock skew, owner-account reassignment, shutdown not waiting for job), 3 nit → next: @backend-developer
2026-12-19 16:51 | [CRM-042] [@backend-developer] [DONE] PR #21 fix round: orphan sweep off by default + circuit breaker, DB clock for the retention cutoff, shutdown waits for job, quota limitation documented, README env → next: @code-reviewer re-review fix diff
2026-12-19 16:52 | [CRM-042] [@code-reviewer] [APPROVED] PR #21 fix round 713568d..0c38dd3: major (sweep flag off + breaker) closed, m1 DB clock, m3 shutdown fixed, m2 recorded; 2 new nits (10% breaker on small buckets, cursor after breaker) → next: @orchestrator
2026-12-19 | [CRM-042] [@orchestrator] [APPROVED] re-review APPROVED; 2 nits deferred → next: CI, merge PR #21
2026-12-19 | [CRM-042,043] [@orchestrator] [MERGED] PR #21 → main 64e4d17
2026-12-19 | [CRM-046] [@orchestrator] [IN-PROGRESS] M9: idempotency keys + audit log → next: @solution-architect
2026-12-19 | [CRM-046] [@solution-architect] [DONE] design.md (30 AC) + ADR 0014: idempotency keys in PG committed in the business batch; audit via row triggers → next: @database-engineer (spike: set_config in batch + db:drift)
2026-12-19 | [CRM-046] [@backend-developer] [IN-PROGRESS] implementing design.md: migration + triggers, audit module, idempotency interceptor, tests
2026-12-19 | [CRM-046] [@backend-developer] [DONE] spike a/b PASS; migration 20261219140000 + audit/idempotency modules; unit 1677, e2e 1356 pass, drift clean; not committed → next: @qa-engineer ∥ @code-reviewer
2026-12-19 17:30 | [CRM-045] [@code-reviewer] [APPROVED] PR #22 code+[security]: no blocker/major; 4 minor (seed --reset by workspace name, notes email/URL tokenization, misleading test name, no deal-move search test), 4 nit → next: @orchestrator
2026-12-19 17:11 | [CRM-045] [@qa-engineer] [DONE] +69 e2e in search-qa.e2e-spec.ts (hostile q, Cyrillic, email/website, trash, pagination, types, ranking, trigger scope), all pass, no bugs → next: @code-reviewer
2026-12-19 | [CRM-045] [@orchestrator] [APPROVED] review APPROVED, QA PASS (+69); 2 minors fixed by orchestrator, rest deferred → next: CI, merge PR #22
2026-12-19 17:47 | [CRM-047] [@backend-developer] [IN-PROGRESS] OpenAPI export + Redis throttler storage + external-api.md
2026-12-19 17:57 | [CRM-047] [@backend-developer] [DONE] openapi.json + additive CI check, Redis ThrottlerStorage (login/password-reset fail-closed 503, writes/register/refresh/logout fail-open), external-api.md; build/typecheck/lint/test 1724/e2e 1408/drift green → next: @code-reviewer
2026-12-19 18:00 | [CRM-046] [@qa-engineer] [DONE] +20 e2e (idempotency-qa 11, audit-qa 9) closing AC4/6/8/22-26 gaps, all pass, no bugs → next: @code-reviewer
2026-12-19 18:30 | [CRM-046] [@code-reviewer] [APPROVED] PR #23 code+[security]: no blocker/major; 3 minor (audit DELETE/TRUNCATE not guarded in DB, write-path perf/stage trigger WHEN, replay status hard-coded 201), 4 nit → next: @orchestrator
2026-12-19 | [CRM-046] [@orchestrator] [APPROVED] review APPROVED, QA PASS (+20); minors deferred to next ticket S0 → next: CI, merge PR #23
2026-12-19 | [CRM-046] [@orchestrator] [MERGED] PR #23 → main 02f04e4
2026-12-19 | [CRM-048] [@orchestrator] [IN-PROGRESS] M10 slice 1 → next: @solution-architect
2026-12-19 17:56 | [CRM-048] [@backend-developer] [IN-PROGRESS] S0 + logging/request-id/readiness/env checks
2026-12-19 22:59 | [CRM-048] [@backend-developer] [DONE] S0 + logging/request IDs/readiness/env checks; build/typecheck/lint/test 1749/e2e 1507/drift ok → next: @qa-engineer ∥ @code-reviewer
2026-12-19 18:05 | [CRM-047] [@code-reviewer] [CHANGES-REQUESTED] PR #24 code+[security]: 2 major (register fail-open → enumeration/argon2 CPU while Redis is down; compat gate misses nullable/anyOf/constraints), 4 minor (hung-Redis command replay, Lua/WRONGTYPE → silent fail-open, external-api.md §4 citations, login-503 test without a real user), 4 nit → next: @backend-developer
2026-12-19 22:46 | [CRM-047] [@backend-developer] [DONE] PR #24 fix round: register fail-closed, compat checker (nullable/anyOf/constraints), ReplyError not 'unavailable', timeout reset, citations; typecheck/lint/test 1749 green → next: @code-reviewer re-review fix diff
2026-12-19 22:47 | [CRM-047] [@code-reviewer] [CHANGES-REQUESTED] re-review 0c6e50d..7c0d597: both previous majors closed, minors/nits done; NEW major: every ReplyError → 500 (READONLY/OOM/LOADING after failover = 500 on all writes instead of fail-open, unthrottled error log); 3 nit → next: @backend-developer
2026-12-19 | [CRM-047] [@orchestrator] [DONE] fix round 2 (outage reply errors → unavailable) → next: @code-reviewer re-review
2026-12-19 22:48 | [CRM-047] [@code-reviewer] [APPROVED] re-review 7c0d597..6d7cf8c: ReplyError major closed (outage replies → Unavailable, READONLY reconnect, bug log throttled, int test); 1 nit (stale catch comment) → next: @orchestrator
2026-12-19 | [CRM-047] [@orchestrator] [APPROVED] re-review round 2 APPROVED; comment nit fixed → next: CI, merge PR #24
2026-12-19 23:10 | [CRM-049] [@devops-engineer] [IN-PROGRESS] production Dockerfile, prod compose, CI (audit/dep-review/CodeQL/docker build/backup-restore), backup/restore/smoke scripts, deployment docs
2026-12-19 23:15 | [CRM-049] [@devops-engineer] [DONE] Dockerfile+prod compose, CI (docker build/audit/dep-review/CodeQL/backup-restore), backup/restore/smoke scripts, docs; smoke OK, build/typecheck/lint/test 1749 green; docker build only in CI → next: @code-reviewer
2026-12-19 23:05 | [CRM-048] [@code-reviewer] [CHANGES-REQUESTED] PR #25 review: 1 major [security] (MIN_DISTINCT_SECRET_CHARS=16 = hex alphabet → ~3% of recommended hex secrets / ~26% openssl -hex 32 fail prod boot), 4 minor (placeholder regex vs design, UnrecoverableError final log, double close SIGTERM+fatal, errorStack not masked), 5 nit → next: @backend-developer
2026-12-19 23:10 | [CRM-048] [@qa-engineer] [CHANGES-REQUESTED] observability-qa.e2e-spec.ts +15 tests (14 pass); 1 minor bug: readiness.service.ts:82-83 logs raw Prisma message (CRM-030) → next: @backend-developer
2026-12-19 | [CRM-048] [@orchestrator] [DONE] review major (secret floor 16→10) + QA bug (readiness Prisma log) fixed, QA tests committed → next: @code-reviewer re-review
2026-12-19 | [CRM-048] [@code-reviewer] [APPROVED] fix a9243bd re-reviewed; PR #25 merged → next: @orchestrator
2026-12-19 | [CRM-049] [@orchestrator] [DONE] review fixes: https CORS in smoke, deploy --ignore-scripts, redis password off argv, umask order, single-transaction restore, URL decoding → next: @code-reviewer re-review
2026-12-19 | [M10] [@orchestrator] [DONE] PROJECT_STATUS updated for M9+M10, BACKLOG synced; roadmap M1–M10 complete → next: user decisions (CRM-044, CRM-034)
