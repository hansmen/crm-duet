# CRM-005 — Log

## [CRM-005] [@product-manager] [DONE] — 2026-12-13 09:16

**Що зроблено:**
- Написано brief: register створює користувача + персональний воркспейс + membership owner (атомарно), без guard-ів/CRUD воркспейсів (це CRM-006).
- L розбито на 2 зрізи: CRM-005 (register+login+me) і CRM-023 (refresh-ротація+reuse, logout, rate limit).
- Відкладено з roadmap §5: CRM-024 password reset, CRM-025 email confirmation, CRM-026 2FA. OAuth — лише в out of scope.
- Технічний дизайн сесій/токенів не вирішувався (ADR @solution-architect).

**Артефакти:**
- `docs/work/CRM-005-auth/brief.md` — brief
- `docs/team/BACKLOG.md` — оновлено CRM-005, додано CRM-023…026, наступний вільний ID CRM-027

**Перевірки:**
| Команда | Результат |
| --- | --- |
| тести/збірка | ⏭ not run (лише документація) |

**Відкриті питання / ризики:**
- Не блокують: (1) персональний воркспейс при реєстрації; (2) розбиття і винесення password reset; (3) register розкриває існування email (409) до CRM-025.
- Між CRM-005 і CRM-023 login без rate limit.

**Наступний крок:** @business-analyst — spec.md для зрізу CRM-005 (AC, політика пароля, формат me, поведінка register щодо автологіну); CRM-023 — окремим spec пізніше.

## [CRM-005] [@business-analyst] [DONE] — 2026-12-13

**Що зроблено:**
- Написано `spec.md` для зрізу 1: 4 stories (register, login, me, захист акаунтів без пароля), AC1.1–AC4.4 у Given/When/Then, BR1–BR13, доменна модель (User/Workspace/Membership).
- Рішення BA: автологін після register — так (cookie `HttpOnly` на 201; на 400/401/409 cookie немає); воркспейс `Personal workspace` (slug у схемі немає, назва неунікальна); пароль 10…128 code points, без правил композиції, NFKC, без trim/обрізання; логін перевіряє лише непорожній ≤128; невідомі поля ігноруються; єдина форма `AuthResult` `{ user{id,email,createdAt}, workspaces[{id,name,role}] }` для register/login/me.
- Non-enumerating login: 401 з однаковим тілом для неіснуючого email / невірного пароля / `passwordHash=null`; перевіряється однаковою кількістю argon2-верифікацій (фіктивний хеш), а не точним часом.
- Register на існуючий email (у т.ч. `passwordHash=null`) → 409 без зміни хеша/воркспейсів; гонка → один 201, один 409; тест атомарності (відкат user+workspace+membership) — AC1.23.
- Механізм токенів, назви/TTL/атрибути cookie, параметри argon2 не визначались (ADR 0003).

**Артефакти:**
- `docs/work/CRM-005-auth/spec.md`

**Перевірки:**
| Команда | Результат |
| --- | --- |
| тести/збірка | ⏭ not run (лише документація) |

**Відкриті питання / ризики:**
- Блокуючих немає. Архітектору: rehash-on-login, валідатор email/IDN і ліміт тіла (413), блок-лист паролів відкладено (кандидат у беклог), register розкриває 409 до CRM-025. AC2.4 ззовні залежить від того, що ADR дозволить фіктивну верифікацію з тими самими параметрами argon2.

**Наступний крок:** @solution-architect — `design.md` (узгодити з ADR 0003): контракт, Zod-схеми, argon2-параметри, cookie-атрибути, мапінг AC → тести.
