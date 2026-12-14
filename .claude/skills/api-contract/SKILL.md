---
name: api-contract
description: Проєктування REST-контракту CRM API — ендпойнти /v1, Zod-схеми запитів і відповідей, коди статусів, пагінація, формат помилок, Swagger. Використовується solution-architect і backend-developer.
---

# API-контракт

## Загальні правила проєкту
- Префікс `/v1/...` (URI-версіонування); `/health` і `/ready` — version-neutral.
- Ресурси в множині, kebab-case: `/v1/workspaces/:workspaceId/contacts`, `/v1/workspaces/:workspaceId/companies/:id/contacts`.
- Воркспейс-скоупні ресурси — `/v1/workspaces/:workspaceId/<res>` (ADR 0004); список воркспейсів і створення — `GET|POST /v1/workspaces`. Усі відповіді мають `Cache-Control: no-store` (задано в `setupApp`).
- Статуси: 200 GET/PATCH, 201 POST (+ тіло), 204 DELETE, 400 валідація, 401, 403, 404 (включно з чужим воркспейсом), 409 конфлікт.
- Помилка завжди у форматі `AllExceptionsFilter`: `{ statusCode, error, message, path, timestamp }`.
- Список: конверт `{ items: T[] }` (+ `total`, `limit`, `offset`, коли є пагінація) або cursor-варіант — однаково для всіх ресурсів. Пагінація — limit/offset за [ADR 0005](../../../docs/adr/0005-list-pagination-offset-envelope.md): `PaginationQuery` (`src/common/pagination.ts`, `limit` 1..100 за замовчуванням 20, `offset` 0..1 000 000), тип `Page<T>`, стабільне сортування з унікальною колонкою в кінці; приклад — `GET /v1/workspaces/:workspaceId/members`.
- Текстові поля (назви воркспейсів, контактів тощо) — **plain text**: API зберігає й віддає їх дослівно (відсікаються лише керуючі та невидимі format-символи Unicode Cf, напр. bidi і zero-width space; ZWJ/ZWNJ дозволені для емодзі й перської), клієнт зобов'язаний екранувати при виводі (без `innerHTML`/`v-html`/`dangerouslySetInnerHTML`); CSV-експорт мусить екранувати комірки, що починаються з `=`, `+`, `-`, `@` (formula injection).
- Дати — ISO 8601 UTC; ID — UUID; без внутрішніх полів (`passwordHash`, `deletedAt`) у відповідях.

## Формат опису в design.md

```markdown
| Метод | Шлях | Роль | Запит | Відповідь | Помилки |
| POST | /v1/workspaces/:workspaceId/contacts | member+ | CreateContactBody | 201 Contact | 400, 401, 404, 409 |
```

```ts
// apps/api/src/contacts/contacts.schemas.ts
import { z } from 'zod';
export const CreateContactBody = z.object({
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().max(100).optional(),
  email: z.string().trim().toLowerCase().email().optional(),
  companyId: z.string().uuid().optional(),
});
export type CreateContactBody = z.infer<typeof CreateContactBody>;
export const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
```

Використання: `@Body({ schema: CreateContactBody }) body: CreateContactBody` (див. `apps/api/AGENTS.md`).
Swagger: `@ApiTags`, `@ApiOperation`, `@ApiResponse` для кожного коду; перевір, що `/docs-json` віддає нові шляхи.
