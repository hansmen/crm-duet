---
name: security-checklist
description: Чекліст безпеки для рев'ю змін CRM API (NestJS + Prisma + cookie-JWT + multi-tenant) і шаблон security-review.md. Використовується security-reviewer.
---

# Security checklist

## Автентифікація та сесії
- [ ] Паролі — argon2id; порівняння через `argon2.verify`.
- [ ] Access-токен короткий (`JWT_ACCESS_TTL`); refresh зберігається в БД лише як хеш, ротується при використанні, повторне використання відкликає сімейство токенів.
- [ ] Cookie: `httpOnly`, `secure` у production, `sameSite=lax|strict`, правильний `path`.
- [ ] Login, register і reset не розкривають існування email; rate limit (`@nestjs/throttler`) на auth-ендпойнтах.
- [ ] Logout відкликає сесію на сервері.

## Авторизація та тенантність
- [ ] Guard за замовчуванням закритий; публічні маршрути позначені явно.
- [ ] Роль перевіряється на кожній мутації.
- [ ] Немає IDOR: див. скіл `tenant-isolation`; є відповідні e2e.

## Вхід і вихід
- [ ] Zod на body, query і params; обмеження довжин і розмірів.
- [ ] Немає `$queryRawUnsafe` чи конкатенації SQL.
- [ ] Відповіді та логи не містять `passwordHash`, токенів, секретів чи стек-трейсів (500 → generic).
- [ ] Завантаження файлів: перевірка типу й розміру, ключі S3 з префіксом воркспейсу, presigned URL з коротким TTL.

## Конфігурація та залежності
- [ ] Нові секрети є в `env.schema.ts` з мінімальною довжиною; в `.env.example` — лише плейсхолдери.
- [ ] CORS — allow-list, `credentials: true` лише для довірених origin; `helmet` увімкнено.
- [ ] `pnpm audit --prod` — немає high/critical (або вони задокументовані).

## Шаблон `security-review.md`
```markdown
# CRM-NNN — Security review
| # | Серйозність | Файл:рядок | Проблема | Сценарій атаки | Рекомендація |
## Вердикт: approve | changes-requested
```
