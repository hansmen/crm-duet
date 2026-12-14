# CRM-007 — log

2026-12-14 01:54 | [CRM-007] [@orchestrator] [IN-PROGRESS] Старт після merge PR #9 (M6 закрито). Шаблон: ADR 0004/0005, tenancy.ts, сторож маршрутів.

## [CRM-007] [@product-manager] [DONE] — 2026-12-14 02:15

**Що зроблено:**
- Написано brief першого CRM-зрізу; L розбито: CRM-007 (компанії) + CRM-036 (контакти і зв'язок).
- У BACKLOG додано CRM-036 (контакти), CRM-037 (пайплайни/стадії + угоди), CRM-038 (задачі), CRM-039 (історія активностей) зі статусом todo; рядок CRM-007 уточнено; наступний вільний ID: CRM-040.
- Продуктові дефолти: ролі (member створює/редагує, видаляє й відновлює admin+), soft delete з корзиною `deleted=only` і restore, без hard delete, назва компанії не унікальна, email контакта унікальний серед активних.

**Артефакти:**
- `docs/work/CRM-007-contacts-companies/brief.md`
- `docs/team/BACKLOG.md` (оновлено)

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build/typecheck/lint/test/test:e2e` | ⏭ not run (лише документація) |

**Відкриті питання / ризики:**
- Блокуючих питань немає; 4 дефолти в brief §«Питання до користувача». Ризик: патерн soft delete тиражується на всі ресурси.
- Решту рядків PROJECT_STATUS.md (чекліст CRM-007) PM не чіпав: оновлює tech-writer/оркестратор після merge.

**Наступний крок:** @business-analyst — AC для компаній (CRM-007), потім CRM-036.

## [CRM-007] [@business-analyst] [DONE] — 2026-12-14 03:10

**Що зроблено:**
- Написано spec.md лише для компаній (контакти — CRM-036): 7 stories (create, get, PATCH, список/пошук/фільтри/пагінація, soft delete, restore/корзина, ізоляція T1–T10), AC з ID, BR1–BR21, матриця ролей, erDiagram.
- Рішення BA: name 1..200 code points (правила CRM-006: trim, Cc, Cf крім ZWJ/ZWNJ); website лише http(s) ≤2048 без userinfo, зберігається дослівно; industry — вільний текст ≤100, фільтр точний збіг case-insensitive; phone ≤50 без валідації; notes ≤5000 (дозволені \n\r\t); optional очищується лише null, "" → 400; повторний delete і restore активної → 404 (409 немає); q trim, ≤100, % _ \ буквальні, порожній q/industry ігнорується; deleted=exclude|only, інше → 400, member+only → 403 (після 400); sort name/createdAt/updatedAt, order asc/desc, дефолт createdAt desc, хвіст id; відповідь із deletedAt, без workspaceId.

**Артефакти:**
- `docs/work/CRM-007-contacts-companies/spec.md`

**Перевірки:**
| Команда | Результат |
| --- | --- |
| `pnpm build/typecheck/lint/test/test:e2e` | ⏭ not run (лише документація) |

**Відкриті питання / ризики:**
- Блокуючих для користувача немає. Архітектору Q1–Q6: колація/ILIKE, notes у списку (~0.5 МБ при limit=100), 403 vs 404 для deleted=only, спільний Zod-хелпер для Cc/Cf, можливий поділ restore/корзини в окремий PR.
- T5 у цьому зрізі не застосовний (немає зв'язків) — перенесено в CRM-036.

**Наступний крок:** @solution-architect — design.md (ендпойнти, Zod, міграція `companies`, індекси, колація).
