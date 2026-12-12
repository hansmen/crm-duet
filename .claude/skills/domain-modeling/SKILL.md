---
name: domain-modeling
description: Побудова доменної моделі CRM (сутності, атрибути, зв'язки, кардинальність, інваріанти) у вигляді mermaid erDiagram для spec.md. Використовується business-analyst і solution-architect.
---

# Доменна модель CRM

## Базова модель (орієнтир, уточнюй під задачу)

```mermaid
erDiagram
  USER ||--o{ MEMBERSHIP : has
  WORKSPACE ||--o{ MEMBERSHIP : has
  WORKSPACE ||--o{ COMPANY : owns
  WORKSPACE ||--o{ CONTACT : owns
  COMPANY |o--o{ CONTACT : employs
  WORKSPACE ||--o{ PIPELINE : owns
  PIPELINE ||--|{ STAGE : has
  STAGE ||--o{ DEAL : contains
  CONTACT |o--o{ DEAL : "primary contact"
  COMPANY |o--o{ DEAL : for
  DEAL ||--o{ ACTIVITY : logs
  CONTACT ||--o{ ACTIVITY : logs
  USER ||--o{ TASK : assigned
```

## Інваріанти, які варто перевіряти
- Усі сутності, крім USER, належать рівно одному WORKSPACE; зв'язки між сутностями — лише в межах одного воркспейсу.
- MEMBERSHIP: унікальна пара (user, workspace); у воркспейсу завжди ≥ 1 owner.
- DEAL.stage належить pipeline того самого воркспейсу.
- Soft delete: видалені записи не потрапляють у списки й не можуть бути цілями нових зв'язків.

## Результат
Діаграма + таблиця «Сутність | Атрибут | Обов'язковість | Правило» + список інваріантів у `spec.md`.
