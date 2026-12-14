# CRM-036: QA report

- **QA:** @qa-engineer, 2026-12-14 · гілка `feature/CRM-036-contacts`, head `518bf7b`, PR #12
- **Вердикт: pass** (blocker 0, major 0, minor 0, info 3)

## Матриця AC → тест
Рівні: E1 `test/contacts.e2e-spec.ts` (81), E2 `test/contacts-isolation.e2e-spec.ts`, Q `test/contacts-qa.e2e-spec.ts` (новий, 8), U3/U4 `src/contacts/*.spec.ts`, I1 `test/integration/contacts-concurrency.int-spec.ts`, I2 `schema.int-spec.ts`, H1/H2 `test/support/prisma-fake.spec.ts`, `test/unit/source-hygiene.spec.ts`. Реальні асерти переглянуто (не лише назви тестів): статуси, повні тіла помилок, стан рядка в БД після відмови, відсутність `workspaceId`.

| AC | Тест | Статус |
| --- | --- | --- |
| S0: AC0.1-0.9 (хелпери, `\uXXXX`, борг CRM-007) | H1, H2, U0, U4; гейти з кореня | ✅ |
| S1: AC1.1-1.3, 1.9, 1.11, 1.21, 1.23 create | E1 «AC1.1», «AC1.2 AC1.23», «AC1.3», «AC1.8 AC1.9», «AC1.11», «AC1.21» | ✅ |
| AC1.4-1.8, 1.10, 1.12-1.14, 1.18-1.20, 1.22, 1.25 валідація | E1 + U3 (межі в code points, ZWJ, NUL, `"   "`) | ✅ |
| AC1.15-1.17 409, вільний після delete, інший воркспейс | E1 «AC1.15 AC1.16 AC1.17», E2 AC7.14, U4 (мапінг лише `CONTACT_EMAIL_UNIQUE`) | ✅ |
| AC1.24, 1.26 компанія 404 перед 409 | E1 «AC1.24 AC1.26», Q «cross-workspace companyId» | ✅ |
| AC1.27-1.31 mass assignment, 401, 413 | E1, E2 T6/T8/T9 | ✅ |
| AC1.32-1.33 гонки create | I1 | ✅ |
| S2: AC2.1-2.10 get (в т.ч. живе ім'я компанії) | E1 «AC2.*», E2 T10 | ✅ |
| S3: AC3.1-3.19 PATCH (null, 409, re-link, 404, mass assignment) | E1 «AC3.*», U3, U4 | ✅ |
| AC3.20-3.23 | E2, I1 | ✅ |
| S4: AC4.1-4.5 формат, пагінація | E1 | ✅ |
| AC4.6-4.9 сортування, NULLS LAST, ICU | E1 (30 рівних ключів, обидва напрямки) + Q «sort NULLS LAST» (через API, з фільтром компанії і в корзині) | ✅ |
| AC4.10-4.14 `q` (повне ім'я, екранування) | E1 «q», U4, Q «q over the full name» | ✅ |
| AC4.15-4.18 `companyId`, `email` | E1, U4 | ✅ |
| AC4.19-4.26 комбінації, корзина, 403/400, company у списку | E1, Q «trash and restore roles», «company: null after the company is deleted» | ✅ |
| S5: AC5.1-5.12 delete | E1, E2 T7, I1 (AC5.10) | ✅ |
| S6: AC6.1-6.10, 6.14-6.16 restore | E1, E2, Q «email uniqueness on restore, API only» | ✅ |
| AC6.11-6.13 гонки restore | I1 | ✅ |
| S7: AC7.1-7.15 T1-T10, multi, колишній член | E2 | ✅ |
| AC7.6, AC8.10 FK/SQL-інваріант | I2 (23503), E2 `afterAll` | ✅ |
| AC7.16 Swagger/сторож маршрутів | E1 «S7 contract», `workspace-routes`; evidence `90-swagger-ui.png` | ✅ |
| AC7.17 `expectDeletedInvisible` | E1 | ✅ |
| AC7.18 cascade | I2 | ✅ |
| S8: AC8.1-8.8 життєвий цикл компанії | E1 «S8», Q «company: null after…» | ✅ |
| AC8.9 create vs delete компанії | I1 (×10) | ✅ |

## Прогалини й доданий файл
Наявні набори закривали майже все; додано `apps/api/test/contacts-qa.e2e-spec.ts` (8 тестів, лише публічний API, дані кожен тест готує сам; **не закомічено** - лежить у робочому дереві для оркестратора):
1. restore із зайнятим email через чистий API: блокер у іншому регістрі/з пробілами → 409 (форма помилки, без id блокера у тілі), контакт лишається в корзині; після PATCH блокера restore проходить, зворотний PATCH → 409; такий самий email в іншому воркспейсі не блокує.
2. `company: null` після видалення компанії у get/list/trash/PATCH іншого поля (`companyId` збережено), повернення `company {id,name}` після restore компанії у get, list і `?companyId=`.
3. `companyId` чужого воркспейсу = той самий 404 `Company not found`, що й невідомий, на create і PATCH, також для користувача обох воркспейсів (`multi`); тіла однакові з точністю до path/timestamp.
4. NULLS LAST для `lastName`/`email` в обох напрямках через API разом із фільтром і в корзині; порядок кирилиці.
5. `q` по повному імені: trim, старт із середини імені, `коваль-шев`, lastName-only, зворотний порядок не збігається, ізоляція від B.
6. Ролі: member → 403 на корзині (в т.ч. з `companyId`), delete і restore для будь-якого id, однакове тіло 403; anonymous 401; owner бачить корзину.
7. Однаковий 404 для невідомого/чужого/видаленого/некоректного id на get/patch/delete/restore (тіла ідентичні, БД чужого контакта не змінена).
8. Жодна відповідь не містить `workspaceId`/id воркспейсу (create, get, list, trash, restore, 404).

## Дефекти
Блокерів і major немає.

| # | Серйозність | Опис |
| --- | --- | --- |
| 1 | info | `q` з двома пробілами між іменем і прізвищем (`олена  коваль`) нічого не знаходить: розділювач - один пробіл `firstName + ' ' + lastName` (спека AC4.11 так і формулює, `q` не нормалізує внутрішні пробіли). Зафіксовано в Q; за потреби - рішення BA. |
| 2 | info | Відомі відхилення dev (log.md): AC1.12 приклад `ÉLODIE@…` (ASCII-валідатор, як у реєстрації) - узгоджено з BR2/design. |
| 3 | info | `q` розгортається в 3+N ILIKE-гілок, немає rate limit (security-review minor, carry-over CRM-007) - окремий тікет. |

## Перевірки (з кореня, після додавання Q-файлу)
`pnpm build` ✅ · `typecheck` ✅ · `lint` ✅ (0 warnings) · `test` ✅ 856 passed, 34 файли · `test:e2e` ✅ 615 passed + 1 todo, 30 файлів (607 до Q + 8) · `db:drift` ✅ "No difference detected".

## Evidence
Збірка `pnpm build`, API на :3100 проти dev-БД `crm` (міграція `add_contacts` застосована), Origin на POST/PATCH/DELETE; owner `qa+o.crm036@example.test`, member `qa+m.crm036@example.test` (membership INSERT), токени замасковано. Усі скріншоти переглянуто. Тестові дані (користувачі, воркспейси, компанії, контакти) після зйомки видалено, сервер зупинено. Гілка `evidence`, коміт `5f1c641`: `https://github.com/hansmen/crm-duet/tree/evidence/CRM-036`.

| Файл | AC |
| --- | --- |
| `00-setup.png` | логіни (cookies замасковано), 2 компанії у W, чужа компанія у воркспейсі member |
| `01-create.png` | AC1.1, AC1.2, AC1.9, AC1.14, AC1.23: кирилиця, email нормалізовано, без email/lastName, `company {id,name}`, без `workspaceId` |
| `02-search-filter.png` | AC4.10, AC4.11 (`олена ков`), AC4.15 (`companyId`) |
| `03-sort-nulls-last.png` | AC4.8: `lastName` asc/desc і `email` desc - NULL останні |
| `04-conflict-validation.png` | AC1.15 (409, інший регістр), AC3.10 (409 у PATCH), AC1.24/AC7.5 (чужий `companyId` → 404), AC1.13 (400) |
| `05-company-deleted.png` | AC8.2/AC2.10 (`company: null`, `companyId` збережено), AC8.3 (`?companyId=` порожньо) |
| `06-company-restored.png` | AC8.5: після restore компанії `company` повертається; список за `companyId` |
| `07-delete-trash.png` | AC5.4 (member 403), AC5.1, AC5.2, AC5.3, AC4.20/4.23 (корзина: member 403, owner бачить) |
| `08-restore-conflict.png` | AC1.16 (email вільний після delete), AC6.7 (member 403; restore із зайнятим email → 409, лишається в корзині) |
| `09-restore.png` | AC6.1, AC6.3, AC4.19 (список після restore) |
| `10-db-state.png` | стан БД: рядки лишаються після delete, дубль email лише серед видалених+активного |
| `90-swagger-ui.png` | AC7.16: розділ contacts, 6 операцій |

## Вердикт: pass
Наступний крок: `security-reviewer` ∥ `code-reviewer` вже завершили (APPROVED); далі - orchestrator (мердж). Q-файл потрібно закомітити в гілку.
