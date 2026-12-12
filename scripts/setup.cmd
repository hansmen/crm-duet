@echo off
rem One-time setup (Windows wrapper): creates .env if missing, installs dependencies
rem from the lockfile (never adds packages) and starts local infrastructure.
rem Same as running `pnpm run setup` and `pnpm infra:up` from the repository root.
rem Output is saved to .tmp\setup.log so it can be reviewed later.
cd /d "%~dp0.."
if not exist .tmp mkdir .tmp
(
  echo === versions
  node -v
  call pnpm -v
  echo === setup: .env + pnpm install --frozen-lockfile
  call pnpm run setup
  if errorlevel 1 exit /b 1
  echo === infra: postgres redis mailpit
  call pnpm infra:up
  if errorlevel 1 exit /b 1
  docker compose ps
  echo === done
) > .tmp\setup.log 2>&1
if errorlevel 1 (
  echo Setup FAILED. Log: .tmp\setup.log
  exit /b 1
)
echo Setup finished. Log: .tmp\setup.log
