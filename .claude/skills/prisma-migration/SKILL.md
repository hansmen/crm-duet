---
name: prisma-migration
description: Робота з Prisma в CRM Duet — налаштування PrismaService у NestJS, зміни schema.prisma, міграції, сиди, тестова БД. Використовується database-engineer і backend-developer.
---

# Prisma: схема та міграції

## Первинне підключення (один раз, задача майлстоуну 4)
```bash
pnpm --filter @crm/api add @prisma/client @prisma/adapter-pg pg
pnpm --filter @crm/api add -D prisma @types/pg
pnpm --filter @crm/api exec prisma init --datasource-provider postgresql
```
- `PrismaService` (`src/prisma/prisma.service.ts`) розширює `PrismaClient`, реалізує `OnModuleInit`/`OnModuleDestroy`; `PrismaModule` — `@Global()`.
- `DATABASE_URL` уже валідується в `env.schema.ts`.
- `/ready` перевіряє `SELECT 1`; `/health` БД не чіпає.
- Перед написанням коду звір актуальний API Prisma з документацією встановленої версії (driver adapters, `prisma.config.ts`).

## Конвенції схеми
```prisma
model Contact {
  id          String    @id @default(uuid()) @db.Uuid
  workspaceId String    @map("workspace_id") @db.Uuid
  workspace   Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  email       String?
  createdAt   DateTime  @default(now()) @map("created_at")
  updatedAt   DateTime  @updatedAt @map("updated_at")
  deletedAt   DateTime? @map("deleted_at")

  @@unique([workspaceId, email])
  @@index([workspaceId, createdAt])
  @@map("contacts")
}
```

## Цикл зміни
1. Відредагуй схему.
2. `pnpm --filter @crm/api exec prisma migrate dev --name <snake_slug>`.
3. Відкрий згенерований `migration.sql` і перевір: немає несподіваних DROP чи перейменувань через drop+add.
4. Перейменовуєш таблиці/колонки — перевір raw SQL (`grep -rn '\$queryRaw\|\$executeRaw' apps/api/src`), Prisma його не валідує.
5. `prisma generate` (якщо не відбулося автоматично), `pnpm typecheck`.
6. Сид (`prisma/seed.ts`): детермінований; два воркспейси з користувачами різних ролей.

## Тестова БД
- `TEST_DATABASE_URL` → `crm_test`; перед e2e — `prisma migrate reset --force --skip-seed` саме на тестовій БД.
- Тести очищають лише свої дані або використовують унікальні воркспейси на кожен тест.

## Заборонено без користувача
`migrate reset` на dev-БД, редагування вже злитих міграцій, деструктивні зміни.
