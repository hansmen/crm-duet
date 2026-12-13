---
name: evidence
description: Візуальний аудит тікета — скріншоти реальних HTTP-відповідей API (curl), Swagger UI і стану БД, зняті вбудованим Chromium/Playwright з живого запущеного застосунку, і їх публікація в службову гілку `evidence` з посиланнями в PR. Використовується qa-engineer (обов'язково для feature/bugfix з HTTP-поведінкою) та оркестратором.
---

# Evidence (скріншоти)

Мета — щоб людина могла **побачити** результат тікета без запуску проєкту: з телефона, у PR.
Скріншоти не потрапляють у `main`: вони живуть у службовій orphan-гілці `evidence` (`<TICKET>/NN-*.png`). Щоб прибрати все, достатньо видалити гілку `evidence`.

## 0. Передумова: Playwright

`capture.cjs` робить `require('playwright')`. У хмарному середовищі агентів пакет `playwright` встановлений глобально, тож працює з будь-якої директорії. Його свідомо **немає** в `package.json` проєкту (важка залежність, не потрібна API). Локально поза хмарою:

```bash
# варіант 1: тимчасово, без зміни проєкту
mkdir -p /tmp/pw && cd /tmp/pw && pnpm add playwright && pnpm exec playwright install chromium
NODE_PATH=/tmp/pw/node_modules node .claude/skills/evidence/capture.cjs <spec.json> <outDir>
# варіант 2: глобально
npm i -g playwright && playwright install chromium && NODE_PATH=$(npm root -g) node …
```

## 1. Запустити застосунок із гілки тікета

```bash
pnpm build
cd apps/api && (PORT=3100 nohup node dist/main.js > /tmp/api-evidence.log 2>&1 &) && cd ../..
sleep 4 && curl -s localhost:3100/health   # переконайся, що піднявся
```
БД: dev-база `crm` (не тестова), міграції й сид застосовані.

## 2. Описати, що показуємо — `spec.json` (у scratch-папці, не в репозиторії)

```json
{
  "ticket": "CRM-004",
  "base": "http://localhost:3100",
  "label": "feature/CRM-004-prisma@<sha>",
  "swagger": true,
  "calls": [
    { "title": "AC4.1 /ready → 200 коли БД доступна", "method": "GET", "path": "/ready" },
    { "title": "AC4.x /v1/ready → 404 (version-neutral)", "method": "GET", "path": "/v1/ready" }
  ],
  "extra": [
    { "title": "AC3.x сид: memberships", "cmd": "PGPASSWORD=crm_dev_password psql -h localhost -U crm -d crm -c 'select …'" }
  ]
}
```
Правила: кожен блок підписаний номером AC; показуй і позитивні, і негативні кейси; жодних справжніх секретів чи персональних даних (`PGPASSWORD=…` і пароль у URL підключення `scheme://user:pass@host` автоматично маскуються в підписі команди та в тілі/виводі).

## 3. Зняти скріншоти

```bash
node .claude/skills/evidence/capture.cjs <scratch>/spec.json <scratch>/evidence/CRM-NNN
```
Отримаєш `01-api-calls.png` (+ `02-swagger-ui.png`). Додаткові екрани (наприклад, стан після вимкнення БД → 503) — окремий spec і перейменування файлу в `03-…png`. Подивись кожен скріншот (Read) перед публікацією.
Зупини застосунок: `pkill -f "node dist/main.js"`.

## 4. Опублікувати в гілку `evidence`

```bash
S=<scratch>
git -C /home/user/crm-duet fetch -q origin evidence:refs/remotes/origin/evidence
git -C /home/user/crm-duet worktree add -q $S/evidence-wt origin/evidence 2>/dev/null || git -C $S/evidence-wt pull -q origin evidence
cd $S/evidence-wt && git checkout -q -B evidence origin/evidence
mkdir -p CRM-NNN && cp $S/evidence/CRM-NNN/*.png CRM-NNN/
git add CRM-NNN && git commit -qm "evidence: CRM-NNN <що показано>" && git push -q origin evidence
```

## 5. Посилання

- У `qa-report.md` — розділ «Evidence» з таблицею: файл → які AC показує.
- В описі PR оркестратор додає розділ **Evidence** з посиланнями
  `https://github.com/hansmen/crm-duet/blob/evidence/CRM-NNN/01-api-calls.png`.

## Прибирання
Усе одразу: видалити гілку `evidence` на GitHub. Вибірково: окремий коміт у гілці `evidence`, що видаляє папку тікета.
