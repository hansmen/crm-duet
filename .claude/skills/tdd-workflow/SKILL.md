---
name: tdd-workflow
description: Цикл red-green-refactor для apps/api на Vitest — як писати unit, integration і e2e тести в CRM Duet і в якому порядку. Використовується backend-developer і qa-engineer.
---

# TDD у CRM Duet

## Цикл для кожного AC
1. **Red** — тест з ідентифікатором AC у назві: `it('AC1.5 returns 404 for a contact of another workspace', ...)`. Запусти й переконайся, що він падає саме з очікуваної причини.
2. **Green** — мінімальний код.
3. **Refactor** — прибрати дублювання; тести лишаються зеленими.

## Який рівень обрати
| Що перевіряємо | Рівень | Інструмент |
| --- | --- | --- |
| Чиста логіка, мапери, схеми Zod, env | unit | `*.spec.ts`, `vi.fn()` |
| Запити Prisma, обмеження БД, транзакції | integration | `*.spec.ts` проти `TEST_DATABASE_URL` |
| HTTP-контракт, статуси, guard-и, ізоляція | e2e | `test/*.e2e-spec.ts`, supertest + `setupApp(app)` |

## Правила
- e2e завжди викликає `setupApp(app)`, щоб тест проходив через той самий pipeline, що й сервер.
- Кожен тест сам створює свої дані (унікальний воркспейс); без залежності від порядку.
- Ніяких `.only` / `.skip` у коміті.
- Мок — лише на межі (Prisma, mail, час). Сервіс, який тестуємо, не мокаємо.
- Час: `vi.useFakeTimers()` / `vi.setSystemTime()` для TTL і токенів.

## Команди
```bash
pnpm test                                              # unit
pnpm test:e2e                                          # e2e
pnpm --filter @crm/api exec vitest run src/contacts    # точково
```
