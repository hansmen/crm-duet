---
name: adr
description: Створення Architecture Decision Record у docs/adr/NNNN-<slug>.md для значущих технічних рішень (вибір бібліотеки, дизайн сесій, пагінація, сховище файлів). Використовується solution-architect.
---

# ADR

1. Наступний номер: `ls docs/adr` → NNNN+1 (4 цифри).
2. Файл `docs/adr/NNNN-<kebab-slug>.md`, **англійською**, у форматі наявного `0001-backend-stack-and-scope.md`:

```markdown
# ADR NNNN: <Title>

- Status: proposed | accepted | superseded by NNNN
- Date: YYYY-MM-DD

## Context
## Decision
## Alternatives
## Consequences
```

3. Кожна альтернатива містить чесні плюси й мінуси.
4. Якщо альтернативи рівноцінні, залишай статус `proposed` і повертай `needs-input`: рішення приймає користувач. Після його відповіді — `accepted`.
5. ADR не редагується по суті після `accepted`; зміна рішення = новий ADR, а старий отримує статус `superseded`.
6. Коли писати ADR: нова інфраструктура чи залежність, патерн, що повторюватиметься (пагінація, auth, тенантність), відхід від roadmap.
