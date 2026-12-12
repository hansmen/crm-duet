@echo off
rem Runs all project checks. Output goes to .tmp\check.log.
cd /d "%~dp0.."
if not exist .tmp mkdir .tmp
(
  echo === build & call pnpm build
  echo === typecheck & call pnpm typecheck
  echo === lint & call pnpm lint
  echo === unit tests & call pnpm test
  echo === e2e tests & call pnpm test:e2e
  echo === done
) > .tmp\check.log 2>&1
echo Checks finished. Log: .tmp\check.log
