---
name: api-contract
description: Проєктування REST-контракту CRM API — ендпойнти /v1, Zod-схеми запитів і відповідей, коди статусів, пагінація, формат помилок, Swagger. Використовується solution-architect і backend-developer.
---

# API-контракт

## Загальні правила проєкту
- Префікс `/v1/...` (URI-версіонування); `/health` і `/ready` — version-neutral.
- Ресурси в множині, kebab-case: `/v1/contacts`, `/v1/companies/:id/contacts`.
- Воркспейс береться з auth-контексту (поточна membership); якщо треба явно — `/v1/workspaces/:workspaceId/...` + guard членства. Обраний варіант фіксуй в ADR один раз.
- Статуси: 200 GET/PATCH, 201 POST (+ тіло), 204 DELETE, 400 валідація, 401, 403, 404 (включно з чужим воркспейсом), 409 конфлікт.
- Помилка завжди у форматі `AllExceptionsFilter`: `{ statusCode, error, message, path, timestamp }`.
- Список: `{ items: T[], total: number, limit: number, offset: number }` або cursor-варіант — однаково для всіх ресурсів.
- Дати — ISO 8601 UTC; ID — UUID; без внутрішніх полів (`passwordHash`, `deletedAt`) у відповідях.

## Формат опису в design.md

```markdown
| Метод | Шлях | Роль | Запит | Відповідь | Помилки |
| POST | /v1/contacts | member+ | CreateContactBody | 201 Contact | 400, 401, 409 |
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
