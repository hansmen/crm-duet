---
name: frontend-slice
description: Створення мінімального тестового клієнта apps/web або UI-зрізу фічі (Vite + React + TS за замовчуванням) з типізованим клієнтом, згенерованим з OpenAPI. Використовується frontend-developer лише коли фронтенд явно в скоупі.
---

# Frontend-зріз

## Передумови
- У `brief.md` фронтенд явно в скоупі; є ADR про стек `apps/web`.

## Ініціалізація (лише один раз, за ADR)
```bash
pnpm create vite apps/web --template react-ts
# у apps/web/package.json: "name": "@crm/web"
pnpm --filter @crm/web add -D openapi-typescript
pnpm --filter @crm/web add openapi-fetch
```
Скрипт `gen:api`: `openapi-typescript http://localhost:3000/docs-json -o src/api/schema.d.ts`.
Кореневі скрипти: `dev:web`, `build:web`. Наявні скрипти `dev`/`build` не ламати.

## Правила зрізу
- Клієнт: `createClient<paths>({ baseUrl: 'http://localhost:3000', credentials: 'include' })`.
- Стани: loading / empty / error (`message` з формату помилки API) / success.
- Форми валідуються тими самими правилами, що й API (за можливості — спільні Zod-схеми з `packages/shared`).
- Жодних токенів у `localStorage`; auth через httpOnly-cookie.
- Тести: Vitest + Testing Library для компонентів з логікою.
