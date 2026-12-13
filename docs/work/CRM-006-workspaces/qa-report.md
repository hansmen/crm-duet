# CRM-006 — QA report

Branch `feature/CRM-006-workspaces` @ cd2709f (PR #8). QA: @qa-engineer, 2026-12-13.

## Матриця трасування (AC → тест)
Файли: `ws` = `test/workspaces.e2e-spec.ts`, `iso` = `test/workspaces-isolation.e2e-spec.ts`, `routes` = `test/workspace-routes.e2e-spec.ts`, `lim` = `test/integration/workspace-limit.int-spec.ts`, `schemas`/`guard`/`minrole` = unit у `src/workspaces/`.

| AC | Тест | Рівень | Статус |
| --- | --- | --- | --- |
| AC1.1, 1.9, 1.10 | ws › AC1.1 AC1.9 AC1.10 (4 ключі, БД без змін) | e2e | ✅ |
| AC1.2, 7.5 | ws › AC1.2 AC7.5 (ролі, порядок) | e2e | ✅ |
| AC1.3 (T4) | iso › T4 AC1.3 (немає id/name/email/userId B) | e2e | ✅ |
| AC1.4, 2.16 | ws › AC1.4 AC2.16 (= me.workspaces) | e2e | ✅ |
| AC1.5 | ws › AC1.5 | e2e | ✅ |
| AC1.6 | ws › AC1.6 (20 шт., limit/offset/page ігноруються) | e2e | ✅ |
| AC1.7, 2.9, 3.8, 4.13 (T8) | iso › T8 (7 видів поганого токена × 4 маршрути, однакове 401, БД без змін) | e2e | ✅ |
| AC1.8, 5.7 (T9) | iso › T9 (logout → 401 на всіх 4) | e2e | ✅ |
| AC2.1 | ws › AC2.1; lim › AC2.1 | e2e+int | ✅ |
| AC2.2 | ws › AC2.2; schemas | e2e+unit | ✅ |
| AC2.3 | ws › AC2.3 (0/1/100/101, емодзі); schemas (NBSP/em/ideographic) | e2e+unit | ✅ (Unicode-пробіли лише unit) |
| AC2.4 | ws › AC2.4; schemas | e2e+unit | ✅ (зламаний JSON: лише 400, див. відхилення 2) |
| AC2.5 | ws › AC2.5; schemas | e2e+unit | ✅ |
| AC2.6 | ws › AC2.6; lim › SQL treats name as data | e2e+int | ✅ |
| AC2.7 | ws › AC2.7 | e2e | ✅ |
| AC2.8, 4.9, 4.10, 5.4 (T6) | ws › AC2.8; ws › AC4.9 AC4.10; iso › T2 (workspaceId у body) | e2e | ✅ |
| AC2.10 (атомарність) | lim › AC2.10 ×2 (тригер-збій у memberships і workspaces → 0 рядків, потім 201) | int | ✅ |
| AC2.11, 2.13, 2.14 | ws + lim (20-й створено, 21-й 409 з точним message, лічильники без змін) | e2e+int | ✅ |
| AC2.12 | ws › AC2.12 (MAX_OWNED_WORKSPACES=3) | e2e | ✅ |
| AC2.15 (гонка) | ws › AC2.15 (5×POST HTTP: 2×201, 3×409, 0×500, рівно 20); lim › AC2.15 (5 і 10 паралельних) | e2e+int | ✅ |
| AC2.17, 4.15 | ws › 413 | e2e | ✅ |
| AC3.1–3.3, 3.9, 3.10, 5.1 | ws › AC3.1…AC3.3; guard › AC5.1 | e2e+unit | ✅ |
| AC3.4, 3.5, 4.4 (T1, T2, T10) | iso › T1/T10 (чужий, неіснуючий, колишній член, 5 невалідних id → однакові тіла й заголовки), iso › T2 (чужий PATCH, знімок рядків) | e2e | ✅ |
| AC3.6 | guard › non-UUID без звернення до Prisma; iso (верхній регістр → 200; PATCH невалідні → 404); ws › `/v1/workspaces/` | unit+e2e | ✅ |
| AC3.7, 4.11 | iso › membership видалено / роль змінено в БД, той самий токен | e2e | ✅ |
| AC4.1–4.3, 4.5–4.8, 4.12, 4.14 | ws › PATCH-блок; iso › T7 | e2e | ✅ |
| AC4.3, 5.3, 6.4 (T7, порядок) | iso › order of checks (401/404/403/400) | e2e | ✅ |
| AC5.2, 5.5 | routes › сторож + самоперевірка | e2e | ✅ |
| AC5.6 | grep-аудит (нижче) | review | ✅ |
| AC6.1, 6.6 | minrole (матриця 3×3, невідомі ролі, `__proto__`); guard | unit | ✅ |
| AC6.2, 6.3, 6.5 | iso › T6 (`?role`, `x-role`, cookie, body → 403 `Insufficient role`) | e2e | ✅ |
| AC7.1–7.4 | `test/support/tenancy.ts` + iso; скіл `tenant-isolation` оновлено | e2e+docs | ✅ |
| NFR no-store, Swagger, CSRF | ws › Cache-Control, Swagger, CSRF ×2 | e2e | ✅ |

T3 і T5 для воркспейсу не застосовні (немає DELETE і зв'язків; BR16: DELETE → 404, покрито в ws).

## Аудит тестів ізоляції і сторожа
- T1–T10 перевіряють не лише статус, а й тіло (немає даних B), однаковість тіл/заголовків для чужого/неіснуючого/колишнього/невалідного id, незмінність рядків (знімки до/після), формат помилки з 5 ключів.
- 403 відрізняється від 404 і від CSRF-403 (інше message); порядок 401→404→403→400 перевірений.
- Гонка ліміту перевірена і на сервісі, і через HTTP; атомарність — через реальні DB-тригери, що ламають вставку.
- Сторож: `findUnguardedWorkspaceRoutes` бере шляхи з реального OpenAPI й викликає кожен як не-член, вимагаючи рівно 404 `NOT_FOUND`/`Workspace not found`. Тест «self-check» піднімає застосунок із навмисно незахищеним `UnguardedProbeController` (`/v1/workspaces/:workspaceId/probe` без `@WorkspaceScoped()`), вимагає непорожній результат сторожа і `-> 200` у ньому; тест зелений, отже сторож справді впав би на незахищеному маршруті. Додатково перевіряється конвенція префікса та що список маршрутів не порожній.
- Обмеження сторожа (не дефект): не бачить маршрутів, прихованих з OpenAPI (`@ApiExcludeController`); конвенція в скілі забороняє це.

## Прогалини (мінорні, не блокують)
| # | Серйозність | Опис |
| --- | --- | --- |
| G1 | minor | AC2.3: Unicode-пробіли без символів (NBSP, em space) перевірені лише unit-тестом схеми, не через HTTP |
| G2 | minor | AC2.4: зламаний JSON → 400 без слова `name` у message (body-parser, відхилення 2 бекенду; узгоджено з register) — прийнято |
| G3 | minor | AC5.6 перевіряється лише grep-аудитом/рев'ю; винятки пояснені (`memberships` за `userId`, `workspaces` за `ctx.workspaceId`) |

## Додані тести
QA нових тестів не додавав: прогалин, що блокують, немає; продуктовий код і тести не змінювались.

## Знайдені дефекти
Немає.

## Перевірки
| Команда | Результат |
| --- | --- |
| `pnpm build` | ✅ |
| `pnpm typecheck` | ✅ |
| `pnpm lint` | ✅ |
| `pnpm test` | ✅ 20 файлів, 345 тестів |
| `pnpm test:e2e` | ✅ 19 файлів, 251 тест (crm_test) |
| `pnpm db:drift` | ✅ No difference detected |

## Evidence
Зібраний API (:3100, dev-БД `crm`), два тестові користувачі з фейковими паролями; токени замасковані. Після зйомки користувачів, їхні воркспейси й членства видалено з dev-БД, сервер зупинено.

| Файл | Що показує (AC) |
| --- | --- |
| [CRM-006/01-api-calls.png](https://github.com/hansmen/crm-duet/blob/evidence/CRM-006/01-api-calls.png) | AC1.1/1.9 список `{items}`; AC2.1 create 201 (trim); AC1.5 список з новим; AC3.1/3.10 GET one; AC4.1 PATCH rename; AC3.4/4.4 (T1/T2) не-член → 404 `Workspace not found` на GET і PATCH; AC3.5/3.6 (T10) неіснуючий і невалідний id → те саме 404; AC1.3 (T4) список B лише свій; AC3.8 анонім → 401; CSRF 403; AC3.2 member → 200 `role: member`; AC4.3/6.5 (T7) member PATCH → 403 `Insufficient role`; AC5.3 member+невалідне тіло → 403; стан БД |
| [CRM-006/02-swagger-ui.png](https://github.com/hansmen/crm-duet/blob/evidence/CRM-006/02-swagger-ui.png) | Swagger: тег workspaces, 4 операції з `{workspaceId}` і замками |

## Вердикт: pass
Усі AC покриті тестами, що справді асертять поведінку; сторож доведено самоперевіркою; 5 перевірок + drift зелені; evidence опубліковано. Наступний крок: `security-reviewer` ∥ `code-reviewer`.
