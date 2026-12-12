---
name: code-review-checklist
description: Чекліст code review для apps/api (коректність, відповідність design.md, архітектурні межі, ESM/Zod/Vitest-конвенції, тести, залежності) і шаблон code-review.md. Використовується code-reviewer.
---

# Code review

## Порядок
1. `git diff main...HEAD --stat` — масштаб; великий diff → рекомендація розрізати.
2. `design.md` → що мало бути зроблено.
3. Тести першими: чи описують вони поведінку з AC?
4. Потім продакшн-код.

## Чекліст
- [ ] Коректність: усі гілки, `await` на промісах (oxlint `no-floating-promises`), транзакції для багатотабличних змін.
- [ ] Контракт = `design.md` (шляхи, статуси, схеми, назви полів).
- [ ] Тонкий контролер; Prisma не викликається в контролері; без циклічних імпортів модулів.
- [ ] Кожен запит до бізнес-таблиць містить `workspaceId`.
- [ ] ESM-імпорти з `.js`; без `__dirname`; `vi.fn()`.
- [ ] Помилки — `HttpException`-нащадки; формат через `AllExceptionsFilter`.
- [ ] Нові змінні середовища є в `env.schema.ts`, `.env.example` і тесті.
- [ ] Нові залежності є в `apps/api/package.json` і lockfile та узгоджені з дизайном.
- [ ] Немає `.only`/`.skip`, `console.log`, закоментованого коду чи TODO без ID задачі.
- [ ] Назви зрозумілі; немає передчасних абстракцій.

## Шаблон `code-review.md`
```markdown
# CRM-NNN — Code review
## Що добре
## Знахідки
| # | Рівень | Файл:рядок | Коментар | Пропозиція |
(рівні: blocker / major / minor / nit)
## Вердикт: approve | changes-requested
```
