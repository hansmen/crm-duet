# CRM-032 — QA report

- **Гілка/PR:** `feature/CRM-032-members` @ `81f59f5`, PR #9. **QA:** @qa-engineer, 2026-12-14.
- Тести не додавались: прогалин, що блокують AC, не знайдено (див. «Прогалини»). Код `apps/api/src` не змінювався.

## Матриця трасування
Скорочення: E = `test/workspace-members.e2e-spec.ts`, I = `test/workspace-members-isolation.e2e-spec.ts`, N = `test/integration/workspace-members.int-spec.ts`, U = unit (`member-rules.spec.ts`, `members.schemas.spec.ts`, `pagination.spec.ts`, `uuid-or-not-found.pipe.spec.ts`), R = `test/workspace-routes.e2e-spec.ts`.

| AC | Тест | Рівень | Статус |
| --- | --- | --- | --- |
| AC1.1 | E › AC1.1 {ownerA,adminA,memberA} gets 200 … ordered by joinedAt (items, total=4, limit=20, offset=0, порядок, монотонні дати) | e2e | ✅ |
| AC1.2 | E › AC1.2 limit and offset window…; offset за межею → `items: []`, `total` повний; `limit=100&offset=3` | e2e | ✅ |
| AC1.3 | E › AC1.3 ?limit=0/101/-1/1.5/abc/''/1&limit=2, offset=-1/1000001/abc → 400 з полем; unknown keys ігноруються; U › PaginationQuery (межі 100 і 1 000 000 валідні) | e2e+unit | ✅ |
| AC1.4 | E › AC1.4 рівно `{userId,email,role,joinedAt}`, ISO, без passwordHash/workspaceId/updatedAt/session | e2e | ✅ |
| AC1.5 | E › AC1.5; I › T4 | e2e | ✅ |
| AC2.1 | E › AC2.1 (роль діє з наступного запиту: PATCH воркспейсу 403 → 200) | e2e | ✅ |
| AC2.2 | E › AC2.2 (3 owner-и) | e2e | ✅ |
| AC2.3 | E › AC2.3; N › AC2.3 | e2e+int | ✅ |
| AC2.4 | E › AC2.4 (`me` і власний uuid; наступний PATCH → 403) | e2e | ✅ |
| AC2.5 | E › AC2.5; N › AC2.5 (admin/member) | e2e+int | ✅ |
| AC2.6 | E › AC2.6 (MAX=3: 409 з повідомленням; limit−1 → 200); N › AC2.6 ×3 | e2e+int | ✅ |
| AC2.7 | E › AC2.7; N › AC2.7 (owner→owner на межі ліміту) | e2e+int | ✅ |
| AC2.8 | E › AC2.8 (admin/member × {target, me, self, ownerA} × {валідне, невалідне, без тіла}); I › T7; N матриця | e2e+int | ✅ |
| AC2.9 | E › AC2.9 ({}, OWNER, guest, null, 1, '', без тіла, `{`, `null`, `[]`; зайві ключі ігноруються); U › schemas | e2e+unit | ✅ |
| AC2.10 | E › AC2.10 (unknown, ownerB, outsider, MALFORMED_IDS, ME, Me → ідентичні тіла); I › T10 | e2e | ✅ |
| AC2.11 | N › AC2.11 (×10, `Promise.all` на пулі pg, рівно одна ok, owner-ів = 1) | int | ✅ |
| AC2.12 | N › AC2.12 (×10: два підвищення в різних W + `create`; рівно 1 ok, 2×409, owned = ліміт, без 40P01) | int | ✅ |
| AC3.1 | E › AC3.1 ×3 (204 без тіла; 404 Workspace not found; `GET /v1/workspaces` і `/auth/me` без A) | e2e | ✅ |
| AC3.2 | E › AC3.2 ×2 | e2e | ✅ |
| AC3.3 | E › AC3.3; I › T7; N матриця 3×3 | e2e+int | ✅ |
| AC3.4 | E › AC3.4 ×3 (повторний DELETE → 404); N | e2e+int | ✅ |
| AC4.1 | E › AC4.1 (`me` і uuid; зникає з `/v1/workspaces` і `me.workspaces`) | e2e | ✅ |
| AC4.2 | E › AC4.2 | e2e | ✅ |
| AC4.3 | E › AC4.3 ×3 (включно з персональним WS); N | e2e+int | ✅ |
| AC4.4 | N › AC4.4 ×3 варіанти (×10 кожен): leave∥leave, leave∥self-demote, remove∥remove | int | ✅ |
| AC4.5 | N › AC4.5 (видалений викликач → 404 Workspace not found; знижена роль → 403; без змін) | int | ✅ |
| AC5.1 | I › T1–T10 (T5 n/a — створення членів через API немає, обґрунтовано) | e2e | ✅ |
| AC5.2 | R › arrayContaining трьох маршрутів + сторож 404 для не-члена | e2e | ✅ |
| AC5.3 | E › AC5.3 (`/docs-json`: коди 200/204, 400, 401, 403, 404, 409); скріншот Swagger | e2e+evidence | ✅ |

## Перевірка якості ключових тестів
- **Матриця прав** (N): повний декартів добуток caller(3) × target(3) × {інший, self} × {remove, update(3 нові ролі)}, при denied — `snapshot` не змінився. Покриває design §4.1 повністю.
- **Інваріант ≥ 1 owner:** окремі тести для PATCH-самопониження, leave (`me` і uuid), персонального WS, plus під гонками; перевірка кількістю owner-ів у БД, а не лише статусом.
- **Гонки AC2.11/2.12/4.4:** справді конкурентні (`Promise.all` над сервісом, окремі з'єднання пулу pg, без sleep, ×10 ітерацій, свіжий WS на кожну). Стабільність: 8 додаткових послідовних прогонів int-файлу (70 тестів) — 8/8 зелені, плюс 3 повні прогони e2e — 3/3 зелені. Мутаційна перевірка (без lock-ів тести падають) зафіксована розробником у log.md; я її не повторював (заборонено змінювати `src`).
- **Однаковість 404 `Member not found`:** тіла порівнюються після відкидання `path`/`timestamp` (E AC2.10, I T10) для PATCH і DELETE, для unknown/чужого/outsider/malformed/`ME`/`Me`.
- **Пагінація:** межі `limit` 0/1/100/101/-1/1.5/abc/порожній/дубль, `offset` -1/0/1000000/1000001/abc, сторінка за межею, невідомі ключі.

## Прогалини (не блокують, minor)
| # | Серйозність | Опис | Рекомендація |
| --- | --- | --- | --- |
| G1 | minor | Гонки перевіряються лише на рівні сервісу (int), немає HTTP-рівня паралельних запитів | прийнятно: lock/CTE — у сервісі; можна додати при CRM-033 |
| G2 | minor | Граничні валідні значення `limit=1`, `offset=1000000` покриті лише unit-ом, не e2e | прийнятно |
| G3 | minor | AC4.5 відтворено детерміновано (видалення викликача до виклику зі «застарілим» ctx), а не справжнім переплетенням | прийнятно, це суть AC |
| G4 | info | Порядок у списку A: adminA, memberA, multi, ownerA (за joinedAt ↑) — відхилення від порядку переліку в design, не від вимоги; зафіксовано в log.md | — |

Дефектів не знайдено.

## Перевірки (з кореня, 2026-12-14)
```
pnpm build       ✅ (prisma generate + nest build)
pnpm typecheck   ✅
pnpm lint        ✅ (oxlint)
pnpm test        ✅ 24 files, 448 tests
pnpm test:e2e    ✅ 22 files, 389 tests (3 прогони поспіль; включає int-spec, 70 тестів)
pnpm db:drift    ✅ No difference detected.
```

## Evidence
Зібраний API (`node dist/main.js`, :3100) проти dev-БД `crm`; користувачі `qa+o.crm032@example.test` (owner) і `qa+m.crm032@example.test` (членство role=member у воркспейс owner-а — прямий INSERT, API додавання ще нема); фейкові паролі, токени замасковано. Після зйомки тестових користувачів, їхні воркспейси/членства/сесії видалено, сервер зупинено.

| Файл | AC |
| --- | --- |
| [`CRM-032/01-api-calls.png`](https://github.com/hansmen/crm-duet/blob/evidence/CRM-032/01-api-calls.png) | AC1.1 (список з пагінацією, member теж бачить), AC1.2 (друга сторінка, offset за межею), AC1.3 (limit=101 → 400), AC2.8 (member PATCH → 403), AC2.1 (owner → admin 200), AC4.3 і AC2.5 (останній owner: `DELETE …/me` і самопониження → 409), AC2.10/AC3.4 (невідомий userId → 404 Member not found), AC3.1 (DELETE → 204; видалений → 404 Workspace not found; його `GET /v1/workspaces` 200 без W), AC3.4 (повторний DELETE → 404), стан БД |
| [`CRM-032/02-swagger-ui.png`](https://github.com/hansmen/crm-duet/blob/evidence/CRM-032/02-swagger-ui.png) | AC5.3 (секція «workspace members»: GET list, PATCH, DELETE) |

Скріншоти переглянуто: статуси й тіла відповідають AC; повних токенів немає (`access_token=eyJhbG…[masked]`).

## Вердикт: **pass**
Наступний крок: `security-reviewer` ∥ `code-reviewer` (вже в роботі за STATUS.md).
