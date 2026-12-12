@echo off
rem Runs all project checks (Windows wrapper around `pnpm check`):
rem build -> typecheck -> lint -> test -> test:e2e, stops at the first failure.
rem Output goes to .tmp\check.log.
cd /d "%~dp0.."
if not exist .tmp mkdir .tmp
call pnpm check > .tmp\check.log 2>&1
if errorlevel 1 (
  echo Checks FAILED. Log: .tmp\check.log
  exit /b 1
)
echo All checks passed. Log: .tmp\check.log
