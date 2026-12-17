# CRM-039 — code review (+ security checklist, економний режим)

- Рецензент: `[@code-reviewer]`, 2026-12-17; PR #16, head `b097cc8`; дифф `origin/main...HEAD` (42 файли).
- **Вердикт: approve** (blocker/major немає). Тести/сервер не запускав (арбітр — CI).

## Перевірено
- **`feedSql`** (`src/activities/activity-statements.ts`): усі значення — bound-параметри; ідентифікатори цілі — з константної мапи
  (`Prisma.raw` лише для констант), `$queryRawUnsafe` немає. `workspace_id = ws` і явний стан `deleted_at` в обох таблицях;
  ціль мусить бути активною (D9: чужа/видалена → порожня сторінка). Row-comparison `(created_at, id) < (t, i)` — index condition.
- **Поправка ADR 0010 п. 5 / Consequences (відхилення №1)** — коректна й обґрунтована: OR-форма keyset у PostgreSQL не стає
  `Index Cond` (лише `Filter`), row comparison стає; виміряне O(offset) vs O(limit) задокументовано, `keysetWhere` прибрано
  без мертвого коду. ADR ще не змерджений (accepted у цьому ж PR), тож правка на місці, а не новий ADR, — доречна.
- **Курсор** (`src/common/cursor.ts`): ≤200 символів, канонічний base64url, точний набір ключів, `v === 1`, ISO з мс у UTC
  з round-trip і межами року, UUID → інакше 400 `cursor: Invalid cursor`. Курсор — лише позиція, запит усе одно від
  `ws` з auth-контексту → чужий курсор не виводить за воркспейс (T4 покрито).
- **`createDealSql`/`moveDealSql`**: подія в CTE `ev` того ж оператора (атомарно). Create: `FROM ins, st` → рівно одна подія
  на вставлену угоду. Move: `d … FOR UPDATE` → «стадія до» береться з заблокованої свіжої версії (EPQ у READ COMMITTED),
  no-op і повторний move у ту ж стадію подій не пишуть (`stage_id <> st.id`); `fst` (UNION ALL активної/видаленої) дає
  рівно один рядок, бо стадія угоди існує за FK. Кожен CTE має `workspace_id` і стан `deleted_at`. Deadlock: порядок
  advisory (shared) → рядок угоди; інші писачі рядка угоди (PATCH/DELETE) не беруть advisory після рядка — циклу немає.
  Payload ≤ 2048: дві назви стадій ≤ 100 символів + uuid — з великим запасом, CHECK не спрацює на легальних даних.
- **Міграція vs schema.prisma**: enum, таблиця, 3 індекси `(workspace_id, <target>_id, created_at, id)`, складені FK
  NO ACTION на цілі (ADR 0007), автор `SET NULL`, workspace CASCADE — збігаються; 3 ручні CHECK (≥1 ціль, note⇔body,
  payload object ≤ 2048) позначені й захищені `schema.int-spec`.
- **Права на нотатки**: PATCH — лише автор (умова в `where`), DELETE — автор або admin+, restore — `@MinRole('admin')`,
  trash — admin+ у сервісі після Zod. `explain`: 404 (немає активної в ws) → 409 (подія) → 403 (чужа нотатка).
  Відхилення №4 (404 при гонці delete→restore для того, хто мав право) — коректне. `[security]` Витоку між воркспейсами
  немає: 403 можливий лише для нотатки свого воркспейсу, яку член і так бачить у стрічці.
- **Mass assignment** `[security]`: `z.object` стрипає `type/payload/authorId/workspaceId/...`; `authorId` лише з
  `auth.userId`; цілі нотатки не змінюються в PATCH. **T1–T10/T5** покрито `activities-isolation.e2e-spec` (у т. ч.
  актор-член обох воркспейсів); складені FK — друга лінія.
- **`target-refs.ts`**: дослівний винос тих самих трьох `scoped(ws)` запитів із tasks — поведінка tasks не змінилась;
  `DealRef` винесено без зміни форми. S0 (`addDeletedStagesAndPipelines`) — чистий рефакторинг.
- Тести: гонки R1–R3, I-A, FK події в одному CTE (int); `.only/.skip` немає.

## Знахідки
1. **minor** — `activity-statements.ts` `feedSql`, `deleted=only`: `deleted_at` не входить в індекс стрічки, тож кошик
   сканує назад усі активні рядки цілі до видалених (O(рядків цілі), а не O(limit)). Лише admin і рідкісний сценарій —
   прийнятно зараз; якщо кошик стане частим, частковий індекс `… WHERE deleted_at IS NOT NULL`. Не блокує.
2. **nit** — `activities.service.ts` JSDoc класу: «No raw SQL and no transaction» суперечить пункту нижче про `feedSql`;
   переформулювати («no raw SQL except the feed read»).
3. **nit** — `createNote`: check-then-insert — нотатка може прив'язатись до цілі, видаленої між перевіркою й INSERT
   (покрито int-тестом як прийнятне, `deal: null`); той самий патерн, що в задачах. Лише зафіксовано.

## Добре зроблено
- Вимір EXPLAIN замість припущення й чесна поправка ADR; `FOR UPDATE` з поясненням EPQ і тестами-ланцюжками подій.
- Строге декодування курсора (канонічність base64url, round-trip дати) і ручні CHECK з int-перевіркою `pg_get_constraintdef`.
