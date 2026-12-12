---
name: ci-pipeline
description: Налаштування GitHub Actions CI для CRM Duet (pnpm, Node 24, build/typecheck/lint/test/test:e2e, Postgres service для інтеграційних тестів) і крос-платформних скриптів. Використовується devops-engineer.
---

# CI pipeline

## `.github/workflows/ci.yml` (базовий)
```yaml
name: CI
on:
  pull_request:
  push:
    branches: [main]
jobs:
  checks:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:17-alpine
        env: { POSTGRES_USER: crm, POSTGRES_PASSWORD: crm_ci_password, POSTGRES_DB: crm_test }
        ports: ['5432:5432']
        options: >-
          --health-cmd "pg_isready -U crm -d crm_test" --health-interval 5s --health-timeout 5s --health-retries 10
    env:
      NODE_ENV: test
      DATABASE_URL: postgresql://crm:crm_ci_password@localhost:5432/crm_test?schema=public
      TEST_DATABASE_URL: postgresql://crm:crm_ci_password@localhost:5432/crm_test?schema=public
      JWT_ACCESS_SECRET: ci_access_secret_at_least_32_characters_long
      JWT_REFRESH_SECRET: ci_refresh_secret_at_least_32_characters_long
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm build
      - run: pnpm typecheck
      - run: pnpm lint
      - run: pnpm test
      - run: pnpm test:e2e
```
- Версії actions звір з актуальними на момент налаштування; у кореневий `package.json` додай `"packageManager": "pnpm@10.x.y"`, щоб `pnpm/action-setup` знав версію.
- Коли з'явиться Prisma, перед тестами додай крок `pnpm --filter @crm/api exec prisma migrate deploy`.
- Секрети CI — лише тестові значення; справжні — через GitHub Secrets.

## Крос-платформні скрипти
Замість (або поряд із) `scripts/*.cmd` додай у кореневий `package.json`:
```json
"check": "pnpm build && pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e",
"infra:up": "docker compose up -d postgres redis mailpit"
```
