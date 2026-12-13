// Evidence capture: renders real HTTP calls (curl -i) as a screenshot card + optional Swagger UI.
// Usage: node .claude/skills/evidence/capture.cjs <spec.json> <outDir>
// spec.json: { "ticket": "CRM-004", "base": "http://localhost:3100", "label": "branch@sha",
//   "calls": [ { "title": "…", "method": "GET", "path": "/ready", "data": "{…}" } ],
//   "swagger": true, "extra": [ { "title": "…", "cmd": "psql … -c 'select …'" } ] }
const { chromium } = require('playwright');
const { execFileSync, execSync } = require('child_process');
const fs = require('fs');
const [specPath, out] = process.argv.slice(2);
const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
fs.mkdirSync(out, { recursive: true });
// Mask credentials: PGPASSWORD=... (incl. quoted values with spaces), the password in connection URLs
// (scheme://user:pass@host, greedy up to the last @ before the host, so an unescaped @ in the password is masked too),
// and key-value DSN passwords (psql "host=h password=x").
const mask = (s) =>
  String(s)
    .replace(/PGPASSWORD=(?:'[^']*'|"[^"]*"|\S+)/g, 'PGPASSWORD=***')
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s:\/@]*):[^\s\/?#"'<>,]*@/gi, '$1:***@')
    .replace(/\bpassword=(?:'[^']*'|"[^"]*"|\S+)/gi, 'password=***');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const card = (title, cmd, status, body, ok) =>
  `<section><h2>${esc(mask(title))}</h2><div class="req">$ ${esc(mask(cmd))}</div>${status ? `<div class="st ${ok ? 'ok' : 'err'}">${esc(mask(status))}</div>` : ''}<pre>${esc(mask(body))}</pre></section>`;
(async () => {
  let cards = '';
  for (const c of spec.calls || []) {
    const args = ['-s', '-i', '-X', c.method || 'GET', `${spec.base}${c.path}`];
    if (c.data) args.push('-H', 'content-type: application/json', '-d', c.data);
    let raw;
    try { raw = execFileSync('curl', args, { timeout: 15000 }).toString(); } catch (e) { raw = `ERROR\n\n${e.message}`; }
    const [head, ...rest] = raw.split(/\r?\n\r?\n/);
    let body = rest.join('\n\n');
    try { body = JSON.stringify(JSON.parse(body), null, 2); } catch {}
    const status = head.split('\n')[0];
    cards += card(c.title, `curl ${args.slice(2).join(' ')}`, status, body.slice(0, 2500), / [23]\d\d /.test(status));
  }
  for (const x of spec.extra || []) {
    let res; try { res = execSync(x.cmd, { timeout: 15000 }).toString(); } catch (e) { res = String(e.stdout || e.message); }
    cards += card(x.title, x.cmd, '', res.slice(0, 2500), true);
  }
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  await page.setContent(`<html><head><style>body{font:14px system-ui;background:#0f172a;color:#e2e8f0;margin:24px}h1{font-size:20px}h2{font-size:15px;color:#93c5fd}section{background:#1e293b;border-radius:8px;padding:14px 18px;margin:14px 0}.req{font-family:monospace;color:#a5b4fc;word-break:break-all}.st{font-family:monospace;margin:6px 0;font-weight:600}.ok{color:#4ade80}.err{color:#fbbf24}pre{background:#0b1220;padding:10px;border-radius:6px;white-space:pre-wrap;margin:6px 0 0}</style></head><body><h1>[${esc(spec.ticket)}] evidence · ${esc(mask(spec.label || ''))} · ${new Date().toISOString()}</h1>${cards}</body></html>`);
  await page.screenshot({ path: `${out}/01-api-calls.png`, fullPage: true });
  if (spec.swagger) {
    await page.goto(`${spec.base}/docs`);
    await page.waitForSelector('.swagger-ui .info', { timeout: 15000 });
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${out}/02-swagger-ui.png`, fullPage: true });
  }
  await browser.close();
  console.log(fs.readdirSync(out).join('\n'));
})().catch((e) => { console.error(e); process.exit(1); });
