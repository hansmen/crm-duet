# CRM-007 — QA report (companies)

Перевірено: гілка `feature/CRM-007-contacts-companies`, код @ `2563ef2` (далі лише docs-коміти). Виконавець: `[@qa-engineer]`.

## Матриця трасування

Файли: **E1** `test/companies.e2e-spec.ts`, **E2** `test/companies-isolation.e2e-spec.ts`, **I1** `test/integration/companies-concurrency.int-spec.ts`, **I2** `test/integration/schema.int-spec.ts`, **U3** `src/companies/companies.schemas.spec.ts`, **U4** `companies.service.spec.ts`, **Q** `test/companies-qa.e2e-spec.ts` (додано QA). Усі ✅.

| AC | Тест (файл › назва) | Рівень |
| --- | --- | --- |
| AC1.1–1.3 | E1 › AC1.1 minimum; AC1.2…; AC1.3 %s creates | e2e |
| AC1.4–1.8, 1.13–1.15 | E1 › AC1.5, AC1.6, AC1.7, AC1.8, AC1.13-1.15; U3 (повні матриці) | e2e+unit |
| AC1.9, 1.10 | E1 › AC1.9; AC1.10 | e2e |
| AC1.11, 1.12 | E1 › AC1.11; AC1.12 (усі 18 значень); U3 | e2e+unit |
| AC1.16, 1.17 | E1 › AC1.16/1.17 | e2e |
| AC1.18, 1.19 | E2 › T6 AC1.18 AC1.19 | e2e |
| AC1.20 | E2 › T8 AC7.8 (POST у 6 маршрутах) | e2e |
| AC1.21 | E2 › T1/T10 (валідне тіло); **Q › AC1.21/AC3.12 invalid body** (прогалина, додано) | e2e |
| AC1.22 | E1 › AC1.22 413 | e2e |
| AC2.1–2.6 | E1 › AC2.1…AC2.6; AC2.3 AC2.4 | e2e |
| AC2.7, 2.8 | E2 › T8, T1 | e2e |
| AC3.1–3.4, 3.8 | E1 › AC3.1; AC3.2 AC3.4; AC3.3; AC3.8; **Q › PATCH semantics** (null→delete→restore) | e2e |
| AC3.5–3.7 | E1 › AC3.5 AC3.6 AC3.7 (snapshot рядка, атомарність); U3 | e2e+unit |
| AC3.9, 3.11 | E1 › AC3.9, AC3.11; E2 › T6 | e2e |
| AC3.10 (R7) | E1 › AC3.10 R7 (UUID+невалідне тіло → 400, не-UUID → 404, валідне тіло → 404) | e2e |
| AC3.12 | E2 › T8, T2; Q › invalid body | e2e |
| AC3.13 | I1 › AC3.13 ×10 | int |
| AC4.1–4.8 | E1 › AC4.1…AC4.8 (повний порядок: 30 однакових createdAt/name × 3 sort × 2 order) | e2e |
| AC4.7 ICU-сортування `name` | **Q › sort=name uses ICU** (прогалина, додано); I2 › und-x-icu | e2e+int |
| AC4.9–4.13 (q, `% _ \`, trim, межі) | E1 › AC4.9 AC4.10; AC4.11; AC4.12 AC4.13; U2/U4; **Q › Cyrillic in the trash** | e2e+unit |
| AC4.14, 4.15 | E1 › AC4.14 AC4.15 (кирилиця `пз`/`ПЗ`) | e2e |
| AC4.16 | E1 › AC4.16 | e2e |
| AC4.17, 4.24 | E1 › AC4.17 AC4.24 + `expectDeletedInvisible`; **Q › deleted invisible to every role** | e2e |
| AC4.18–4.20 | E1 › AC4.18 AC4.19 AC4.20 (400 раніше 403) | e2e |
| AC4.21, 4.22 | E1 › AC4.21 AC4.22; E2 › T4 | e2e |
| AC4.23 | E2 › T8/T1 | e2e |
| AC5.1–5.3, 5.8 | E1 › AC5.1 AC5.2 AC5.8 (+`expectDeletedInvisible`: GET/PATCH/DELETE/list/q/sort×order/trash); AC5.3 | e2e |
| AC5.4, 5.5, 5.6, 5.7 | E1 › AC5.4 (403 до id-перевірки); AC5.5; AC5.6; AC5.7 | e2e |
| AC5.9 | I1 › AC5.9 ×5 | int |
| AC5.10, 5.11 | E2 › T8/T1/T3; T7 › AC5.11 (пониження в БД) | e2e |
| AC6.1–6.5, 6.9, 6.10 | E1 › AC6.1 AC6.2 AC6.9; AC6.3 AC6.4 AC6.5; AC6.10 | e2e |
| AC6.6, 6.12 | E1 › AC6.6; AC4.19; E2 › T7 | e2e |
| AC6.7 | E1 › AC6.7 | e2e |
| AC6.8 | I1 › AC6.8 ×5 | int |
| AC6.11 | E2 › T8/T1/T3 | e2e |
| AC7.1–7.4 (T1–T4) | E2 › T1…T4 (обидві осі 404, snapshotCompanies) | e2e |
| AC7.5 (T5) | `it.todo` — N/A, переноситься в CRM-036 (BR19) | — |
| AC7.6–7.10 (T6–T10) | E2 › T6…T10 | e2e |
| AC7.11, 7.12 | E2 › AC7.11 former member; AC7.12 multi | e2e |
| AC7.13 | E3 `workspace-routes.e2e-spec.ts` (авто) + E1 › AC7.13 `/docs-json` | e2e |
| AC7.14 | I2 › AC7.14 cascade | int |
| Формат помилки, `no-store`, відсутність `workspaceId` у відповідях | **Q › standard error shape…; no workspaceId** (прогалина, додано) | e2e |

### Перевірка якості асертів (за запитом)
- **Видалене невидиме на кожному read/write шляху**: `expectDeletedInvisible` (GET/PATCH/DELETE → 404; list без параметрів, з `q`, 3 sort × 2 order, з `q`+sort; `total === items.length`; є в корзині) + AC4.17 (`industry`, `deleted=exclude`) + Q (3 ролі, id в UPPER, `industry`, `q=%`). Для `restore` видаленого — навмисно 200. ✅
- **Однаковий 404**: тіла `Company not found` порівнюються без `path/timestamp` (E1 AC2.3/2.4, E2 T10 по 3 методах × unknown/malformed/foreign/deleted + restore). ✅
- **Ролі**: member 403 на delete/restore/`deleted=only` (включно з неіснуючим/невалідним id — роль перед id), admin/owner 204/200, multi (owner A / member B), пониження в БД. ✅
- **`q` з `%` `_` `\`**: проти реальної БД (`%`, `_`, `e_C`, `\`, `%%`, `%ain`); у evidence — `50%`. ✅
- **Кирилиця**: `q` (регістр ромашка/РОМАШКА), `industry` (пз/ПЗ), корзина (Q). ✅
- **Сортування ICU**: до QA було перевірено лише метадані колонки (I2) і однорідні тестові назви; доданий Q-тест фіксує реальний порядок `apple < Banana < cherry < Аврора < Богдан < вікно` (C-колація дала б інший). ✅
- **PATCH null/відсутній**: AC3.3/3.4 + Q (null переживає delete/restore). ✅
- **Гонки**: I1 (PATCH/DELETE ×10, DELETE ×5, restore ×5, delete vs restore). ✅

## Додані тести
`apps/api/test/companies-qa.e2e-spec.ts` (7 тестів, **не закомічено** — лежить у робочому дереві гілки для оркестратора): ICU-сортування; Cyrillic q/industry у корзині; видалена невидима для всіх ролей через industry/wildcard/UPPER-id; PATCH null→delete→restore; не-член з невалідним тілом → 404 (POST/PATCH); формат помилки + `Cache-Control: no-store` для 401/403/404/400/413; відсутність `workspaceId` у відповідях.

## Знайдені дефекти
Блокерів і major немає. Зауваження (minor, не блокують):

| # | Серйозність | AC | Опис |
| --- | --- | --- | --- |
| 1 | minor (спека) | AC3.10/BR14/AC3.6 | R7: для UUID-id невалідне тіло PATCH → 400 раніше за 404 — свідоме відхилення design від AC3.10; тести й evidence узгоджені з design. Рекомендація: BA оновити AC3.10/BR14. |
| 2 | minor | AC3.6 | Повідомлення порожнього PATCH: `body: must contain at least one of: …` (з префіксом `body:`) замість тексту спеки; статус 400 коректний, тест фіксує фактичний формат (відхилення #1 з log.md). |
| 3 | info | AC7.5 | T5 не застосовний до CRM-007 (`it.todo`); обов'язковий у CRM-036. |
| 4 | info | I2/R2 | `und-x-icu` у `postgres:17-alpine` (CI) локально не перевірено (тут PG 16) — підтвердить CI. |

## Перевірки
pnpm build ✅ · typecheck ✅ · lint ✅ · test ✅ (645, 29 файлів) · test:e2e ✅ (472 passed + 2 todo; після додавання Q-файлу — **479 passed + 2 todo**, 26 файлів) · db:drift ✅ (No difference detected).

## Evidence
Збірка API (:3100) проти dev-БД `crm`, Origin у POST/PATCH/DELETE; owner `qa+o.crm007@example.test`, member `qa+m.crm007@example.test` (INSERT membership). Тестові дані після зйомки видалено, сервер зупинено. Гілка `evidence`, коміт `96b81ec`, `https://github.com/hansmen/crm-duet/blob/evidence/CRM-007/<файл>`.

| Файл | AC |
| --- | --- |
| `01-create.png` | AC1.1, AC1.2, AC1.3, AC1.9 (кирилиця, `50%`), форма `CompanyView` без `workspaceId` |
| `02-search-filter.png` | AC4.1, AC4.9 (q, кирилиця), AC4.11 (`50%`, `%%`), AC4.14 (industry кирилиця) |
| `03-sort-negative.png` | AC4.7 (ICU asc/desc: `50%` < Acme < Ательє), AC4.3, AC4.8 |
| `04-patch-validation.png` | AC3.3 (null), AC3.4, AC3.5, AC1.12 (`javascript:` → 400) |
| `05-soft-delete.png` | AC5.4 (member 403), AC4.19, AC5.1, AC2.5, AC3.10, AC5.3, AC4.17 |
| `06-restore.png` | AC4.18 (корзина), AC6.1, AC6.3, AC6.2, AC4.24, AC4.20 |
| `07-db-state.png` | стан БД після циклу |
| `90-swagger-ui.png` | AC7.13 — розділ companies, 6 операцій |

## Вердикт: pass
