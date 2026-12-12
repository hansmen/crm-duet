---
name: tenant-isolation
description: Гарантії та тести ізоляції воркспейсів (multi-tenancy через workspace_id) — патерни коду й обов'язковий набір e2e-тестів для кожного ресурсу. Використовується backend-developer, qa-engineer, security-reviewer.
---

# Ізоляція воркспейсів

ADR 0001: спільні таблиці з `workspace_id`. Будь-який пропущений фільтр — це витік даних між клієнтами.

## Правила коду
1. `workspaceId` береться **тільки** з автентифікованого контексту (membership), ніколи з body.
2. Кожен `findMany`/`findFirst`/`update`/`delete` містить `workspaceId` у `where`. Для update/delete — `updateMany`/`deleteMany` з `{ id, workspaceId }` і перевіркою `count === 1`, або спершу `findFirst`.
3. Зв'язки (`companyId` у contact, `stageId` у deal) перевіряються на належність тому самому воркспейсу.
4. Чужий ресурс → **404** (не 403), щоб не розкривати його існування.
5. `findUnique({ where: { id } })` без `workspaceId` у бізнес-коді заборонено.

## Обов'язковий набір e2e для кожного ресурсу
```ts
describe('<resource> tenant isolation', () => {
  // Given: два воркспейси A і B, користувач userA (member у A), ресурс rB у B
  it('GET /v1/<res>/:id of another workspace → 404', ...);
  it('PATCH /v1/<res>/:id of another workspace → 404 and record unchanged', ...);
  it('DELETE /v1/<res>/:id of another workspace → 404 and record still exists', ...);
  it('GET /v1/<res> list never contains records of another workspace', ...);
  it('POST /v1/<res> referencing a related entity of another workspace → 404/400 (per AC)', ...);
});
```

## Швидкий аудит
```bash
grep -rn "findUnique\|findFirst\|findMany\|update\|delete" apps/api/src --include=*.service.ts | grep -v workspaceId
```
Кожен рядок у виводі вимагає пояснення.
