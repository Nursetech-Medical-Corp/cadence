// Adding an AI: the Add an AI wizard makes the agent, shows the steps with its key, turns green when the key is used,
// and pause or remove cut the key off.
// Run: node tests/e2e/ai-onboarding.e2e.cjs   (needs Playwright; starts and stops its own server on port 5194)
const {spawn} = require('node:child_process');
const {mkdtempSync} = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {chromium} = require('playwright');

const PORT = 5194, BASE = `http://localhost:${PORT}`;
let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { if (ok) { passed++; console.log(`PASS  ${name}`); } else { failed++; console.log(`FAIL  ${name}${detail ? `  (${detail})` : ''}`); } };
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cadence-ai-'));
  const server = spawn('npx', ['vite', '--mode', 'demo', '--port', String(PORT), '--strictPort'], {cwd: join(__dirname, '../..'),
    env: {...process.env, TASKS_DB: join(dir, 'tasks.db'), TASKS_BACKUPS: join(dir, 'backups'), TASKS_NO_SYNC: '1'}, stdio: 'ignore', detached: true});
  for (let i = 0; i < 80; i++) { try { await fetch(BASE + '/api/bootstrap'); break; } catch { await wait(500); } }
  const browser = await chromium.launch();
  const p = await browser.newPage({viewport: {width: 1400, height: 900}});
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  const call = (path, method = 'GET', body) => p.evaluate(([path, method, body]) => {
    const ws = sessionStorage.getItem('tasks-ws') ?? localStorage.getItem('tasks-ws') ?? 'main';
    const me = sessionStorage.getItem(`me:${ws}`) ?? localStorage.getItem(`me:${ws}`) ?? localStorage.getItem('me') ?? '';
    return fetch('/api' + path, {method, headers: {'content-type': 'application/json', 'x-person': me}, body: body === undefined ? undefined : JSON.stringify(body)}).then(r => r.json());
  }, [path, method, body]);
  const withKey = (token) => fetch(`${BASE}/api/bootstrap`, {headers: {authorization: `Bearer ${token}`}}).then(r => r.status);
  try {
    await p.goto(`${BASE}/#/settings/ai`); await p.waitForTimeout(1800);
    check('team: the AI agents pane shows', await p.locator('.ai-pane').count() === 1);
    check('team: no old agents card', await p.locator('.agents-card').count() === 0);
    await p.locator('.ai-pane button', {hasText: 'Add an AI'}).first().click(); await p.waitForTimeout(400);
    check('wizard: opens on step 1', await p.locator('.ai-wizard').count() === 1 && /Step 1 of 4/.test(await p.locator('.ai-wiz-head').innerText()));
    await p.locator('.ai-card', {hasText: 'ChatGPT'}).click();
    await p.locator('.ai-wiz-foot button', {hasText: 'Next'}).click(); await p.waitForTimeout(200);
    const name = await p.locator('.ai-form input.plain-input').first().inputValue();
    check('wizard: name is filled in for you', /ChatGPT$/.test(name), name);
    await p.locator('.ai-wiz-foot button', {hasText: 'Next'}).click(); await p.waitForTimeout(200);
    check('wizard: Ask me before every change is picked by default', await p.locator('.ai-radio.on', {hasText: 'Ask me before every change'}).count() === 1);
    await p.locator('.ai-wiz-foot button', {hasText: 'Add '}).click(); await p.waitForTimeout(1200);
    const codes = await p.locator('.ai-copy code').allInnerTexts();
    const url = codes.find(c => /key=tt_/.test(c)) ?? '';
    check('connect: steps show the address with its key', !!url, codes.join(' | ').slice(0, 200));
    check('connect: waiting for it to check in', await p.locator('.ai-live:not(.ok)').count() === 1);
    const token = /key=([^&\s]+)/.exec(url)?.[1] ?? '';
    check('key: works', await withKey(token) === 200);
    await p.locator('.ai-live.ok').waitFor({timeout: 10000}).catch(() => {});
    check('connect: turns green once the AI uses its key', await p.locator('.ai-live.ok').count() === 1);
    await p.locator('.ai-wiz-foot button', {hasText: 'Done'}).click(); await p.waitForTimeout(800);

    const list = await call('/agents');
    const agents = Array.isArray(list) ? list : list.agents ?? [];
    const a = agents.find(x => x.name === name);
    check('agent: listed as its own agent, connected', !!a && a.status?.connected === true, JSON.stringify(a ?? list).slice(0, 200));
    check('agent: freedom saved as review', a?.settings?.writePolicy === 'review');
    check('key: cannot manage agents', await fetch(`${BASE}/api/agents`, {method: 'POST', headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'}, body: JSON.stringify({name: 'x', provider: 'other'})}).then(r => r.status >= 400));

    await call(`/agents/${a.id}/pause`, 'POST', {paused: true});
    check('pause: the key stops working', await withKey(token) >= 400);
    await call(`/agents/${a.id}/pause`, 'POST', {paused: false});
    check('resume: the key works again', await withKey(token) === 200);
    await call(`/agents/${a.id}`, 'DELETE');
    check('remove: the key stops working', await withKey(token) >= 400);
    const after = await call('/agents');
    check('remove: no longer listed', !(Array.isArray(after) ? after : after.agents ?? []).some(x => x.id === a.id));

    check('no page errors', !errors.length, errors.join('; '));
  } catch (e) {
    check('scenario run finished', false, e.message);
  } finally {
    await browser.close();
    process.kill(-server.pid);
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
