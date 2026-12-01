// Approvals: one page for everything waiting on you. Counts per kind, details with before and after, bulk approve,
// keyboard approve, and the AI work page pointing here.
// Run: node tests/e2e/approvals.e2e.cjs   (needs Playwright; starts and stops its own server on port 5193)
const {spawn} = require('node:child_process');
const {mkdtempSync} = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {chromium} = require('playwright');

const PORT = 5193, BASE = `http://localhost:${PORT}`;
let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { if (ok) { passed++; console.log(`PASS  ${name}`); } else { failed++; console.log(`FAIL  ${name}${detail ? `  (${detail})` : ''}`); } };
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cadence-approvals-'));
  const server = spawn('npx', ['vite', '--mode', 'demo', '--port', String(PORT), '--strictPort'], {cwd: join(__dirname, '../..'),
    env: {...process.env, TASKS_DB: join(dir, 'tasks.db'), TASKS_BACKUPS: join(dir, 'backups'), TASKS_NO_SYNC: '1'}, stdio: 'ignore', detached: true});
  for (let i = 0; i < 80; i++) { try { await fetch(BASE + '/api/bootstrap'); break; } catch { await wait(500); } }
  const browser = await chromium.launch();
  const p = await browser.newPage({viewport: {width: 1400, height: 900}});
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  // As the person the app runs as (x-person), or as the agent (Bearer key).
  const call = (path, method = 'GET', body, key) => p.evaluate(([path, method, body, key]) => {
    const ws = sessionStorage.getItem('tasks-ws') ?? localStorage.getItem('tasks-ws') ?? 'main';
    const me = sessionStorage.getItem(`me:${ws}`) ?? localStorage.getItem(`me:${ws}`) ?? localStorage.getItem('me') ?? '';
    const headers = {'content-type': 'application/json', ...(key ? {authorization: `Bearer ${key}`} : {'x-person': me})};
    return fetch('/api' + path, {method, headers, body: body === undefined ? undefined : JSON.stringify(body)}).then(async r => ({status: r.status, json: await r.json().catch(() => null)}));
  }, [path, method, body, key]);
  try {
    await p.goto(`${BASE}/#/mywork`); await p.waitForTimeout(1500);
    const boot = (await call('/bootstrap')).json;
    const proj = boot.projects.find(x => !x.settings?.rollup);
    const items = [];
    for (const title of ['Approve me one', 'Approve me two', 'Approve me three', 'Do not delete me']) items.push((await call('/items', 'POST', {projectId: proj.id, title, priority: 4})).json);
    const agent = (await call('/agents', 'POST', {name: 'Test Bot'})).json.agent;
    const key = (await call(`/agents/${agent.id}/token`, 'POST', {name: 'e2e'})).json.token;
    const held = [];
    for (const [n, it] of items.slice(0, 3).entries()) held.push(await call(`/items/${it.id}`, 'PATCH', {priority: n + 1}, key));
    held.push(await call(`/items/${items[3].id}`, 'DELETE', undefined, key));
    check('agent changes are held for approval', held.every(h => h.status === 202), held.map(h => `${h.status} ${JSON.stringify(h.json).slice(0, 80)}`).join(' | '));

    await p.goto(`${BASE}/#/approvals`); await p.waitForTimeout(1800);
    const rows = p.locator('.aq-row');
    check('approvals: lists all four AI changes', await rows.count() === 4, String(await rows.count()));
    check('approvals: the rail counts AI changes', /AI changes\s*4/.test(await p.locator('.aq-rail').innerText()));
    check('approvals: the sidebar badge counts what waits', (await p.locator('.nav-btn', {hasText: 'Approvals'}).innerText()).includes('4'));
    check('approvals: each row says what approving does', (await rows.first().locator('.aq-explain').first().innerText()).startsWith('If you approve'));
    check('approvals: risk shows as words', await p.locator('.aq-risk', {hasText: 'High risk'}).count() === 1 && await p.locator('.aq-risk', {hasText: 'Low risk'}).count() === 3);

    await rows.first().locator('.aq-sum').click(); await p.waitForTimeout(300);
    if (process.env.SHOT) await p.screenshot({path: process.env.SHOT});
    const diff = rows.first().locator('.aq-diff');
    check('approvals: details show the field before and after', await diff.count() === 1 && /Priority/.test(await diff.innerText()), await diff.innerText().catch(() => 'none'));

    await rows.nth(0).locator('input[type=checkbox]').check(); await rows.nth(1).locator('input[type=checkbox]').check();
    await p.locator('.aq-bar button', {hasText: 'Approve 2'}).click(); await p.waitForTimeout(1500);
    check('approvals: bulk approve removes both', await rows.count() === 2, String(await rows.count()));
    const after = (await call('/bootstrap')).json.items;
    check('approvals: the approved changes are applied', after.find(i => i.id === items[0].id).priority === 1 && after.find(i => i.id === items[1].id).priority === 2);

    await p.locator('.aq-page h1').click();
    await p.keyboard.press('j'); await p.keyboard.press('k'); await p.keyboard.press('a'); await p.waitForTimeout(1500);
    check('approvals: the a key approves the current row', await rows.count() === 1, String(await rows.count()));
    await p.locator('.aq-recent summary', {hasText: 'Recently decided'}).click();
    check('approvals: recently decided lists what was approved', await p.locator('.aq-recent-row', {hasText: 'Approved'}).count() >= 3);

    await p.goto(`${BASE}/#/ai`); await p.waitForTimeout(1500);
    check('AI work: points to Approvals with the count', /1 change waiting\. Review in Approvals/.test(await p.locator('.aq-banner').innerText().catch(() => '')));
    await p.locator('.aq-banner').click(); await p.waitForTimeout(1500);
    await p.locator('.aq-row .aq-actions button', {hasText: 'Reject'}).click(); await p.waitForTimeout(1500);
    check('approvals: reject clears the last one and shows the empty state', await p.locator('.aq-empty', {hasText: 'Nothing waiting'}).isVisible());
    check('approvals: the rejected task still exists', (await call('/bootstrap')).json.items.some(i => i.id === items[3].id));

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
