# CRM-032 — log

2026-12-13 20:34 | [CRM-032] [@orchestrator] [IN-PROGRESS] Старт після merge PR #8. Зріз 2 з 2 воркспейсів.

## [CRM-032] [@solution-architect] [DONE] — 2026-12-13 20:41

**Що зроблено:**
- design.md з розділами Brief і Acceptance criteria (M): 5 stories, AC1.1–AC5.3, контракт трьох маршрутів (GET list / PATCH role / DELETE member, вихід = DELETE …/members/me через аліас me в одному handler-і), матриця прав, інваріант «≥ 1 owner», ліміт owned при підвищенні до owner (security #5), PII email, enumeration, T1–T10, план з 10 кроків.
- Спайки S1–S5 на PostgreSQL 16.15 (scratch-БД видалена): умовний SQL без lock-а дає 0 owner-ів (S1); batch [advisory lock W → CTE] тримає інваріант (S2); CTE з фактами розрізняє 204/403/404/409 одним запитом (S3, S4); підвищення одного користувача у двох W без lock-а ліміту протікає (3 > 2), з lock-ом — рівно 2 (S5).
- ADR 0005 (accepted): пагінація limit/offset + конверт { items, total, limit, offset } — перша пагінація в проєкті.

**Ключові рішення:**
- PATCH лише owner; admin видаляє лише member-ів; member — список і вихід; owner-и рівні; самопониження owner-а дозволене, якщо є ще owner; останній owner (понизити себе/вийти) → 409.
- Мутації: batch-транзакція ReadCommitted [lock(6032, W) → (lock(6006, target) лише для role=owner) → один CTE], без interactive-транзакцій; порядок lock-ів workspaceMembers → ownedWorkspaces; ключ hashtext(id::uuid::text). Викликач перевіряється повторно під lock-ом.
- Неіснуючий / не-член / невалідний userId → однаковий 404 Member not found (UuidOrNotFoundPipe, перевикористовний для CRM-007). Сесії видаленого не відкликаються — наступний запит → 404 guard-а.
- email у списку бачать усі члени. Міграції немає.

**Артефакти:**
- docs/work/CRM-032-members/design.md — дизайн з Brief/AC
- docs/adr/0005-list-pagination-offset-envelope.md — ADR пагінації

**Перевірки:**
| Команда | Результат |
| --- | --- |
| спайки psql S1–S5 | ✅ очікувані результати (див. design.md) |
| pnpm build/typecheck/lint/test/test:e2e | ⏭ not run — код не змінювався (лише docs) |

**Відкриті питання / ризики:**
- Q1–Q3 користувачу (не блокують, дефолти прийняті): чи можуть admin-и змінювати ролі (ні); email видно всім членам (так); owner може прибрати іншого owner-а (так).
- Правила прав у SQL і в decide* можуть розійтись — drift-гілка → 500 + повна матриця в int-тесті.
- Каскадне видалення користувача-єдиного owner-а (майбутнє видалення акаунтів / CRM-034).
- Індекс (workspace_id, created_at, id) для пагінації — переглянути в CRM-033.

**Наступний крок:** @backend-developer — реалізувати design.md §8 (DB-етап skipped: міграції немає); далі QA ∥ security ∥ code review.

## [CRM-032] [@backend-developer] [DONE] — 2026-12-13 20:52

**Що зроблено (design.md §8, кроки 1–10):**
- 1: `common/advisory-locks.ts` — `workspaceMembers: 6032`, коментар про порядок lock-ів, хелпери `workspaceMembersLock` / `ownedWorkspacesLock` (`hashtext(id::uuid::text)`); `WorkspacesService.create` переведено на хелпер (`workspace-limit.int-spec` зелений).
- 2: `common/uuid-or-not-found.pipe.ts` (+ unit): UUID → lower case, alias `me` як є, інакше 404 із заданим повідомленням.
- 3: `common/pagination.ts` (`PaginationQuery`, `Page<T>`), `workspaces/members.schemas.ts` (+ unit).
- 4: `workspaces/member-rules.ts` (`canRemove`, `decideRemove`, `decideUpdate`, гілка drift → Error) + unit на всі гілки.
- 5: `workspaces/members.service.ts` (`list`, `updateRole`, `remove`: batch ReadCommitted [lock W → (lock owned цілі лише для role=owner) → один CTE], без interactive-транзакцій) + `test/integration/workspace-members.int-spec.ts` (70 тестів: повна матриця §4.1, інваріант, ліміт при MAX=3, AC2.11, AC2.12, AC4.4 ×3 варіанти, AC4.5, upper-case uuid). Мутаційна перевірка: без lock-а W падають 4 гонки, без lock-а owned — AC2.12.
- 6: `workspaces/members.controller.ts` (+ Swagger, `@WorkspaceScoped`, `@MinRole('owner')` на PATCH) і реєстрація в `WorkspacesModule`.
- 7: `test/support/tenancy.ts` — `addMember`, `snapshotMemberships`; cleanup фікстури прибирає лише «своїх» extra-користувачів (за воркспейсом).
- 8: e2e `workspace-members.e2e-spec.ts` (AC1.1–1.5, AC2.1–2.10 + 2.6 з `MAX_OWNED_WORKSPACES=3`, AC3.1–3.4, AC4.1–4.3, AC5.3), `workspace-members-isolation.e2e-spec.ts` (T1–T10; T5 n/a), сторож `workspace-routes.e2e-spec.ts` — розширено `arrayContaining` трьома маршрутами (AC5.2). Перевірено: без `@WorkspaceScoped` на контролері сторож падає (500) на всіх трьох маршрутах.
- 9: README §Workspaces, PROJECT_STATUS.md (M6), скіли `api-contract` (ADR 0005, `PaginationQuery`) і `tenant-isolation` (`UuidOrNotFoundPipe`, порядок lock-ів).
- 10: усі перевірки + db:drift зелені.

**Відхилення / нотатки (мінімальні):**
- AC1.1: порядок у списку A — adminA, memberA, multi, ownerA (за `joinedAt` ↑): фікстура видає членства adminA/memberA/multi годину тому, а власне членство ownerA створене при реєстрації (найновіше). Це відповідає вимозі «за joinedAt ↑»; тест перевіряє саме такий порядок і монотонність дат.
- `addMember`-користувачі прив'язані до воркспейсу, а не до глобального реєстру: інакше cleanup допоміжної фікстури (T9) видаляв воркспейс A основної.
- Порядок параметрів `@Param` перед `@Body` (як у дизайні) працює: malformed id → 404, добре сформований, але невідомий id з поганим тілом → 400 (валідація йде перед бізнес-правилами); тест AC2.10 це фіксує.
- Нових залежностей і міграцій немає; `generated`/`dist` не чіпав; гілку не перемикав, не комітив.

**Артефакти:**
- `apps/api/src/common/{advisory-locks,uuid-or-not-found.pipe,pagination}.ts` (+ specs для pipe і pagination)
- `apps/api/src/workspaces/{member-rules,members.schemas,members.service,members.controller}.ts` (+ specs rules/schemas), `workspaces.module.ts`, `workspaces.service.ts`
- `apps/api/test/integration/workspace-members.int-spec.ts`, `test/workspace-members.e2e-spec.ts`, `test/workspace-members-isolation.e2e-spec.ts`, `test/workspace-routes.e2e-spec.ts`, `test/support/tenancy.ts`
- `README.md`, `PROJECT_STATUS.md`, `.claude/skills/{api-contract,tenant-isolation}/SKILL.md`

**Перевірки (з кореня):**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass |
| `pnpm test` | ✅ 448 тестів (24 файли) |
| `pnpm test:e2e` | ✅ 389 тестів (22 файли, разом з int-spec) |
| `pnpm db:drift` | ✅ pass (міграції немає) |

**Відкриті питання / ризики:**
- Q1–Q3 дизайну лишаються з дефолтами (admin не змінює ролі; email видно всім членам; owner-и рівні).
- Правила прав у SQL і в `member-rules.ts` дубльовані за дизайном; drift → 500, матриця в int-тесті.
- Каскадне видалення користувача-єдиного owner-а (майбутнє) і індекс пагінації (CRM-033) — як у design §9.

**Наступний крок:** @qa-engineer — перевірити AC1.1–AC5.3 і T1–T10 за design §6–7; далі security + code review.

## [CRM-032] [@security-reviewer] [APPROVED] — 2026-12-13 20:56

**Що зроблено:**
- Security review diff `origin/main...HEAD` (members: list/PATCH role/DELETE/me, advisory lock-и + CTE, UuidOrNotFoundPipe, пагінація ADR 0005).
- Ескалація привілеїв закрита подвійно (guard `@MinRole('owner')` + `c.role = 'owner'` у CTE під lock-ом); `me` дає owner-у лише самопониження (409, якщо останній); admin не чіпає owner/admin.
- Матриця SQL vs `member-rules.ts` узгоджена; drift fail-safe (500 без зміни даних).
- TOCTOU: caller/target перечитуються після lock-а; інваріант ≥ 1 owner і ліміт owned серіалізовані в єдиному порядку lock-ів; minor #5 CRM-006 закрито.
- IDOR/enumeration/PII/raw SQL/пагінація/видалений член — без знахідок.
- Опубліковано рев'ю на PR #9: https://github.com/hansmen/crm-duet/pull/9#pullrequestreview-6322149895

**Артефакти:**
- `docs/work/CRM-032-members/security-review.md` — звіт і вердикт APPROVED

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm test` | ✅ pass (448/448) |
| `pnpm audit --prod` | ✅ No known vulnerabilities |
| `pnpm test:e2e` | ⏭ not run (QA паралельно використовує crm_test і :3100) |

**Відкриті питання / ризики:**
- 5 nit: lock owned до перевірки членства цілі; list без lock-а (мс-вікно); каскадне видалення єдиного owner-а (майбутнє); CRM-033 — членство лише після прийняття запрошення; throttling мутацій (CRM-035).

**Наступний крок:** @orchestrator — врахувати вердикт разом із code review і QA, далі злиття.

## [CRM-032] [@code-reviewer] [APPROVED] — 2026-12-13 20:57

**Що зроблено:**
- Рев'ю diff `origin/main...HEAD` (HEAD `81f59f5`) за design.md, ADR 0005, скілами code-review-checklist / tenant-isolation; оцінено відхилення бекенду (AC1.1 порядок, addMember за воркспейсом, @Param перед @Body) — прийнято.
- Вердикт APPROVED: 0 blocker, 0 major, 7 minor, 7 nit. Ключові minor: M1 дублювання правил SQL/TS (пропозиція — колонка-вердикт у CTE + вичерпний switch), M2 немає кейсів «недостатньо прав × єдиний owner» (403, не 409), M3 бракує Zod-фабрики конверта pageOf (ADR 0005), M4 @ApiQuery дублює Zod-схему query, M5 cleanup фікстури лишає сирітські воркспейси, M6 скіл tenant-isolation без addMember/snapshotMemberships, M7 AC2.7 мутує ownerA у спільній фікстурі.
- Гонкові тести ×10 без sleep — детерміновані (assertions не залежать від інтерлівінгу), стабільні для CI.
- Рев'ю опубліковано: https://github.com/hansmen/crm-duet/pull/9#pullrequestreview-6322155543

**Артефакти:**
- `docs/work/CRM-032-members/code-review.md` — знахідки, відповіді на фокусні питання, перевірки

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass |
| `pnpm test` | ✅ 448 тестів (24 файли) |
| `nest build` | ✅ pass (без prisma generate — паралельний прогін QA) |
| `pnpm test:e2e` | ⏭ not run — за вказівкою (QA використовує crm_test і :3100) |

**Відкриті питання / ризики:**
- M1/M2 бажано закрити до CRM-034 (нові правила ownership), M3/M4 — до або на початку CRM-007 (шаблон пагінації).

**Наступний крок:** @orchestrator — злиття після QA і security review; minor M1–M7 — follow-up (окремий тікет або в CRM-007/CRM-034) на розсуд оркестратора.

## [CRM-032] [@qa-engineer] [APPROVED] — 2026-12-14 01:47

**Що зроблено:**
- Матриця AC1.1–AC5.3 → тест у `qa-report.md`; перевірено, що тести асертять AC (матриця прав 3×3×self, інваріант ≥1 owner з перевіркою кількості в БД, гонки AC2.11/2.12/4.4 справді конкурентні, однаковість 404 Member not found, межі пагінації, T1–T10).
- Стабільність гонок: 8 додаткових прогонів int-spec (70 тестів) і 3 повні прогони e2e — усі зелені.
- Evidence: зібраний API :3100 проти dev-БД, сценарій із qa+o/qa+m.crm032 (членство member — прямий INSERT), скріншоти в гілці `evidence` (CRM-032/01-api-calls.png, 02-swagger-ui.png). Тестових користувачів і їхні воркспейси видалено, сервер зупинено. PostgreSQL довелося підняти (pg_ctlcluster 16 main start).
- Нових тестів не додавав; дефектів немає; прогалини G1–G3 minor.

**Артефакти:**
- `docs/work/CRM-032-members/qa-report.md` — звіт з вердиктом pass
- гілка `evidence`, папка `CRM-032/` (коміт e771220)

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass |
| `pnpm test` | ✅ 448 |
| `pnpm test:e2e` | ✅ 389 (3 прогони) |
| `pnpm db:drift` | ✅ No difference detected |

**Відкриті питання / ризики:**
- Мутаційну перевірку lock-ів не повторював (заборонено змінювати src); покладаюсь на log розробника.

**Наступний крок:** @security-reviewer ∥ @code-reviewer

## [CRM-032] [@backend-developer] [DONE] — 2026-12-14 01:50 (раунд виправлень за code-review.md)

**Що зроблено:**
- M1: обидва CTE (`members.service.ts`) рахують одну колонку `verdict` (CASE: no_caller / no_target / forbidden / last_owner / limit / ok; порядок гілок = пріоритет відповідей), і вона ж — умова WHERE для DELETE/UPDATE. `member-rules.ts` лише мапить вердикт на виняток вичерпним `switch` з `never`; `canRemove`, drift-гілка і TS-порівняння self прибрані (self — тільки в SQL, як uuid). N3, N4, N7 закрито попутно (`resolveTarget`, перевірка рядка при `ok`).
- M2: int-тест — admin/member видаляє єдиного owner → 403, і updateRole зі застарілим ctx → 403, рядки без змін. Порядок прав/інваріанта тепер живе лише в SQL, тож unit-тест мапінгу це не може виразити; його доводить int-тест.
- M3: `pageOf(item)` у `common/pagination.ts`; `MemberList = pageOf(MemberView)`.
- M4: `@ApiQuery` прибрано; описи в `PaginationQuery` (`.meta({ description })`); AC5.3 перевіряє integer/minimum/maximum/default для limit і offset і відсутність дублікатів параметра.
- M5: `cleanup()` фікстури видаляє воркспейси без членів, створені після її старту; JSDoc `addMember` уточнено.
- M6: скіл `tenant-isolation` — `addMember`, `snapshotMemberships`.
- M7: AC2.7 не чіпає рядок спільного актора (no-op лише на extra-користувачі; `me → owner` лишився в int-тесті).
- N1 (`it.todo` замість порожнього T5), N2 (`MEMBER_ID` пайп-константа). N5/N6 — не мої (design/PROJECT_STATUS при злитті).

**Перевірки (з кореня):**
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ pass |
| `pnpm typecheck` | ✅ pass |
| `pnpm lint` | ✅ pass |
| `pnpm test` | ✅ 436 тестів |
| `pnpm test:e2e` | ✅ 390 тестів + 1 todo |
| `pnpm db:drift` | ✅ pass |

**Відкриті питання / ризики:** немає нових. Не комічено.

**Наступний крок:** @orchestrator — коміт/пуш раунду, CI, злиття PR #9.
