---
name: nestjs-module
description: Створення або розширення feature-модуля NestJS 12 у apps/api (module, controller, service, Zod-схеми, Swagger, тести) за конвенціями CRM Duet (ESM, Vitest, workspace scoping). Використовується backend-developer.
---

# Feature-модуль NestJS

## Структура
```text
apps/api/src/<feature>/
  <feature>.module.ts
  <feature>.controller.ts      # HTTP: маршрути, схеми, статуси, Swagger
  <feature>.service.ts         # бізнес-правила + Prisma (завжди з workspaceId)
  <feature>.schemas.ts         # Zod: body/query/params/response
  <feature>.service.spec.ts    # unit (Prisma замокано через vi.fn())
apps/api/test/<feature>.e2e-spec.ts
```

## Шаблон контролера
```ts
import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ContactsService } from './contacts.service.js';
import { CreateContactBody, ListQuery } from './contacts.schemas.js';

const IdParam = z.string().uuid();

@ApiTags('contacts')
@Controller('workspaces/:workspaceId/contacts') // → /v1/workspaces/:workspaceId/contacts (ADR 0004)
@WorkspaceScoped() // guard членства: 404 для не-члена, кладе { workspaceId, role } на запит
export class ContactsController {
  constructor(private readonly contacts: ContactsService) {}

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Create a contact' })
  @MinRole('member') // за замовчуванням; 'admin' / 'owner' для привілейованих дій
  create(@CurrentWorkspace() ws: WorkspaceContext, @Body({ schema: CreateContactBody }) body: CreateContactBody) {
    return this.contacts.create(ws.workspaceId, body);
  }

  @Get(':id')
  get(@CurrentWorkspace() ws: WorkspaceContext, @Param('id', { schema: IdParam }) id: string) {
    return this.contacts.getOrThrow(ws.workspaceId, id);
  }
}
```
`@WorkspaceScoped()`, `@MinRole()`, `@CurrentWorkspace()` — у `src/workspaces/` (CRM-006); еталон — `workspace.controller.ts`. Невалідний uuid ресурсу має давати 404, а не 400 (див. скіл `tenant-isolation`).

## Сервіс
- Кожен метод приймає `workspaceId` першим аргументом.
- `findFirst({ where: { id, workspaceId, deletedAt: null } })` → `NotFoundException`, якщо `null`.
- `P2002` (unique) → `ConflictException`; `P2003` (FK) → `BadRequestException`/`NotFoundException` залежно від AC.
- Відповідь — явний `select` або мапер без внутрішніх полів.

## Підключення
Додай модуль в `imports` `AppModule`. Перевір, що `/docs-json` містить нові шляхи.

## Перевірки
`pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`
