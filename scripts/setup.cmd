@echo off
rem One-time setup: installs backend dependencies and starts local infrastructure.
rem Output is saved to .tmp\setup.log so it can be reviewed later.
cd /d "%~dp0.."
if not exist .tmp mkdir .tmp
if not exist .env copy .env.example .env
(
  echo === install runtime deps
  call pnpm --filter @crm/api add @nestjs/config @nestjs/swagger @nestjs/jwt @nestjs/throttler zod helmet cookie-parser argon2 @prisma/client @prisma/adapter-pg pg
  echo === install dev deps
  call pnpm --filter @crm/api add -D prisma @types/cookie-parser @types/pg dotenv
  echo === docker
  docker compose up -d postgres redis mailpit
  docker compose ps
  echo === versions
  node -v
  call pnpm -v
  echo === done
) > .tmp\setup.log 2>&1
echo Setup finished. Log: .tmp\setup.log
