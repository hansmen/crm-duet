---
name: user-story
description: Написання spec.md — user stories, acceptance criteria у форматі Given/When/Then, edge cases і бізнес-правил для CRM API. Використовується business-analyst.
---

# Специфікація

## Шаблон `docs/work/<ID>/spec.md`

```markdown
# CRM-NNN: <назва> — Specification

## Глосарій
## Ролі
owner / admin / member воркспейсу; анонім.

## Stories

### S1. <коротко>
Як <роль>, я хочу <дія>, щоб <цінність>.

**Acceptance criteria**
- AC1.1 (happy) Given … When `POST /v1/...` з … Then 201 і тіло містить …
- AC1.2 (validation) Given … When поле `email` некоректне Then 400, `message` містить `email`
- AC1.3 (auth) Given немає сесії When … Then 401
- AC1.4 (role) Given роль member When видаляє … Then 403
- AC1.5 (isolation) Given ресурс належить воркспейсу B When користувач A робить GET/PATCH/DELETE Then 404
- AC1.6 (not found / conflict) …

## Бізнес-правила
BR1 …

## Нефункціональні вимоги
Пагінація: limit за замовчуванням 20, максимум 100 … (якщо стосується)

## Відкриті питання
```

## Чекліст якості AC
- Кожен AC має конкретний HTTP-статус і перевірюване поле.
- Для кожного ресурсу є AC на ізоляцію та на ролі.
- Граничні значення: порожні рядки, максимальна довжина, дублікати, unicode, регістр email.
- Нумерація `AC<story>.<n>` — на неї посилаються тести й QA-звіт.
