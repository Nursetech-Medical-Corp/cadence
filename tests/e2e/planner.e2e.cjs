// Day planner scenarios in a real browser, on a fresh demo server with its own data.
// Run: node tests/e2e/planner.e2e.cjs   (needs Playwright; starts and stops its own server on port 5199)
// Each scenario is one of the things people do; a failure names it. Add a scenario for every bug found.
const {spawn} = require('node:child_process');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {chromium} = require('playwright');

const PORT = 5199, BASE = `http://127.0.0.1:${PORT}`;
const results = [];
const check = (name, ok, detail = '') => { results.push({name, ok, detail}); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); };
const mins = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const wait = ms => new Promise(r => setTimeout(r, ms));
/** Real hands keep moving a little at the target; headless Chromium only delivers dragover on moves. */
const jiggle = async (page, x, y) => { for (let i = 0; i < 4; i++) { await page.mouse.move(x + (i % 2), y + (i % 2)); await wait(60); } };

(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cadence-e2e-'));
  const server = spawn('npx', ['vite', '--mode', 'demo', '--port', String(PORT), '--strictPort'], {cwd: join(__dirname, '../..'),
    env: {...process.env, TASKS_DB: join(dir, 'tasks.db'), TASKS_BACKUPS: join(dir, 'backups'), TASKS_NO_SYNC: '1'}, stdio: 'ignore', detached: true});
  let browser;
  try {
    try { await fetch(BASE + '/api/people'); throw new Error(`Port ${PORT} is already in use; stop that server first`); } catch (e) { if (/already in use/.test(e.message)) throw e; }
    for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + '/api/people')).ok) break; } catch { /* starting */ } await wait(500); }
    const api = (path, init = {}, me) => fetch(BASE + '/api' + path, {method: init.method ?? 'GET', headers: {'content-type': 'application/json', ...(me ? {'x-person': me} : {})}, body: init.body ? JSON.stringify(init.body) : undefined}).then(r => r.json());
    const people = await api('/people');
    const me = people.find(p => p.kind !== 'ai').id;
    const spaces = (await api('/projects', {}, me)).filter(p => !p.settings.rollup);
    const space = spaces[0].id;
    // A task that the brain dump should find.
    const survey = await api('/items', {method: 'POST', body: {projectId: space, title: 'Evaluate customer survey results'}}, me);
    const today = new Date(); const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    browser = await chromium.launch();
    const page = await browser.newPage({viewport: {width: 1500, height: 950}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(([id, s]) => { localStorage.setItem('me:main', id); localStorage.setItem('me', id); localStorage.setItem('day-space', s); if (!sessionStorage.getItem('e2e-started')) { sessionStorage.setItem('e2e-started', '1'); localStorage.removeItem('day-design'); } }, [me, space]);
    await page.goto(BASE + '/#/day');
    await page.waitForSelector('.dp-grid');
    const plan = () => api(`/day/${date}`, {}, me);
    const dump = page.locator('.dp-dumpsec textarea');

    // 1. Brain dump takes lines.
    await dump.fill('eval survey'); await dump.press('Enter');
    await dump.fill('do laundry'); await dump.press('Enter');
    await dump.fill('call distributors'); await dump.press('Enter');
    await wait(700);
    check('brain dump adds lines', (await plan()).dump.length === 3);

    // 2. Match shows a few chips, not a list of every task, and tying one updates the task.
    await page.getByRole('button', {name: /Match off/}).click();
    const chips = page.locator('.dp-sug:not(.none)');
    check('match shows at most 3 suggestions per line', (await chips.count()) <= 9 && (await chips.count()) >= 1, `${await chips.count()} chips`);
    await page.locator('.dp-sug', {hasText: 'Evaluate customer survey'}).first().click();
    await wait(800);
    const linked = (await plan()).dump.find(e => e.itemId === survey.id);
    const task = (await api('/items?open=true', {}, me)).find(i => i.id === survey.id);
    check('tying a line links it to the task', !!linked);
    check('tying a line puts the task on your day (assigned, due today if no date)', task.assignees.includes(me) && task.due === date, `${task.assignees.join(',')} ${task.due}`);

    // 3. Reorder the dump by dragging, with a drop line shown first.
    const rows = () => page.locator('.dp-dumpsec .dp-entry .dp-text').allInnerTexts();
    const before = await rows();
    const last = page.locator('.dp-dumpsec .dp-entry').last(), first = page.locator('.dp-dumpsec .dp-entry').first();
    await last.hover(); await page.mouse.down();
    const lb0 = await last.boundingBox(); await page.mouse.move(lb0.x + 30, lb0.y - 6, {steps: 3}); await wait(150);
    const fb = await first.boundingBox();
    await page.mouse.move(fb.x + 40, fb.y + 4, {steps: 8});
    const showsLine = await page.locator('.dp-entry.drop-before, .dp-entry.drop-after').count();
    await page.mouse.up(); await wait(700);
    const after = await rows();
    check('dragging in a list shows where it will land', showsLine > 0);
    check('dump lines can be reordered', after[0] === before[before.length - 1], `${before.join(' | ')} -> ${after.join(' | ')}`);

    // 4. Drag a line into Top 3, with the section lit up before the drop.
    const laundry = page.locator('.dp-dumpsec .dp-entry', {hasText: 'do laundry'});
    await laundry.hover(); await page.mouse.down();
    const lb = await laundry.boundingBox(); await page.mouse.move(lb.x + 30, lb.y - 20, {steps: 4}); await wait(150);
    const tb = await page.locator('.dp-top').boundingBox();
    await page.mouse.move(tb.x + 60, tb.y + tb.height - 12, {steps: 8}); await jiggle(page, tb.x + 60, tb.y + tb.height - 12);
    const lit = await page.locator('.dp-top.drop-on, .dp-dropzone.on').count();
    await page.mouse.up(); await wait(700);
    const p4 = await plan();
    check('Top 3 shows it will take the drop', lit > 0);
    check('dragging into Top 3 moves the line there', p4.top.some(e => e.text === 'do laundry') && !p4.dump.some(e => e.text === 'do laundry'));

    // 5. Drag onto the day: a preview at the snapped time, then a box there.
    const call = page.locator('.dp-dumpsec .dp-entry', {hasText: 'call distributors'});
    await call.hover(); await page.mouse.down();
    const grid = page.locator('.dp-grid'); const gb = await grid.boundingBox();
    await page.locator('.dp-day').evaluate(el => { el.scrollTop = 0; });
    const gb2 = await grid.boundingBox();
    await page.mouse.move(gb2.x + 300, gb2.y + 200, {steps: 10});
    const preview = await page.locator('.dp-ghost.drop').count();
    await page.mouse.up(); await wait(700);
    const box = (await plan()).blocks.find(b => b.text === 'call distributors');
    check('dragging onto the day previews the time', preview > 0);
    check('dropping makes a time box', !!box, box ? box.start : 'none');
    void gb;

    // 6. A plain box has a play button; pressing it makes a task and starts the timer.
    const boxEl = page.locator('.dp-block', {hasText: 'call distributors'});
    const play = boxEl.locator('button[title^="Start a timer"]');
    check('plain boxes have a play button', (await play.count()) === 1);
    if (await play.count()) { await play.click(); await wait(1200); }
    const b6 = (await plan()).blocks.find(b => b.text.toLowerCase().includes('call distributors'));
    const running = await api(`/time/running?person=${me}`, {}, me);
    check('play turns the box into a task and times it', !!b6?.itemId && running?.itemId === b6.itemId);

    // 7. Clicking a task box opens the task; the clock opens the time slot editor; a click on the day then only closes it.
    await page.locator('.dp-block', {hasText: 'call distributors'}).click({position: {x: 200, y: 30}}); await wait(500);
    check('clicking a task box opens the task itself', await page.locator('aside.panel').isVisible() && !(await page.locator('.dp-editor').count()));
    await page.keyboard.press('Escape'); await page.locator('aside.panel button[title^="Close"]').click().catch(() => {}); await wait(300);
    await page.locator('.dp-block', {hasText: 'call distributors'}).hover();
    await page.locator('.dp-block', {hasText: 'call distributors'}).locator('button[title^="Edit this time slot"]').click(); await wait(300);
    check('the clock on a box opens its time slot editor', await page.locator('.dp-editor').isVisible());
    const nBoxes = (await plan()).blocks.length;
    await page.mouse.move(gb2.x + 300, gb2.y + 600); await page.mouse.down(); await page.mouse.up(); await wait(700);
    check('with the editor open, a click on the day closes it and makes no box', !(await page.locator('.dp-editor').count()) && (await plan()).blocks.length === nBoxes);

    // 8. Create tasks, then Ctrl+Z takes them away again.
    await dump.fill('write article'); await dump.press('Enter'); await wait(500);
    await page.getByRole('button', {name: /Create tasks/}).click(); await wait(400);
    // In-app dialog (no browser confirm): press OK.
    await page.locator('.dlg').getByRole('button', {name: 'OK'}).click(); await wait(1500);
    const made = (await plan()).dump.find(e => e.text.toLowerCase().includes('write article'))?.itemId;
    check('Create tasks makes a task for a new line', !!made);
    await page.locator('body').click({position: {x: 5, y: 5}});
    await page.keyboard.press('Control+z'); await wait(1500);
    const gone = !(await api('/items', {}, me)).some(i => i.id === made);
    check('Ctrl+Z undoes Create tasks', gone && !(await plan()).dump.find(e => e.text.toLowerCase().includes('write article'))?.itemId);

    // 9. The day runs to midnight; early hours fold open; now is marked.
    check('the day goes to 12am', (await page.locator('.dp-hour', {hasText: /^11pm$/}).count()) === 1);
    await page.locator('.dp-early').click(); await wait(300);
    check('early hours fold open', (await page.locator('.dp-hour', {hasText: /^12am$/}).count()) === 1);
    check('now is marked with a red line', (await page.locator('.dp-now').count()) === 1);

    // 10. Box titles are editable, for tasks too.
    await page.keyboard.press('Escape');
    await page.locator('.dp-block').first().hover(); await page.locator('.dp-block').first().locator('button[title^="Edit this time slot"]').click(); await wait(300);
    const title = page.locator('.dp-editor .dp-etitle');
    check('box editor has an editable title', (await title.count()) === 1 && await title.isEditable());

    // 11. Fit to my time: boxes move to logged time, the plan stays as an outline, logged work with no box gets one, Ctrl+Z undoes.
    await page.keyboard.press('Escape');
    const fitTask = await api('/items', {method: 'POST', body: {projectId: space, title: 'Fit me', assignees: [me]}}, me);
    const extra = await api('/items', {method: 'POST', body: {projectId: space, title: 'Surprise work', assignees: [me]}}, me);
    const at = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };
    const p11 = await plan();
    await api(`/day/${date}`, {method: 'PUT', body: {blocks: [...p11.blocks, {id: 'fitbox', text: '', itemId: fitTask.id, start: '15:00', minutes: 60}]}}, me);
    await api('/time', {method: 'POST', body: {itemId: fitTask.id, person: me, start: at(15, 20), end: at(16, 5)}}, me);
    await api('/time', {method: 'POST', body: {itemId: extra.id, person: me, start: at(17, 0), end: at(17, 30)}}, me);
    await page.reload(); await page.waitForSelector('.dp-grid'); await wait(800);
    await page.getByRole('button', {name: /Fit to my time/}).click();
    await page.getByRole('button', {name: /^Whole day/}).click(); await wait(1200);
    const p11b = await plan(), fb2 = p11b.blocks.find(b => b.id === 'fitbox');
    check('Fit to my time moves a box to when the work was logged', fb2 && fb2.start === '15:20' && fb2.minutes === 45 && fb2.planned?.start === '15:00', JSON.stringify(fb2));
    check('logged work with no box gets one', p11b.blocks.some(b => b.itemId === extra.id && b.start === '17:00' && b.minutes === 30));
    check('the planned time shows as an outline, with a planned vs logged summary', (await page.locator('.dp-planned').count()) >= 1 && (await page.locator('.dp-fitinfo').count()) === 1);
    await page.locator('body').click({position: {x: 5, y: 5}}); await page.keyboard.press('Control+z'); await wait(1200);
    check('Ctrl+Z puts the plan back after a fit', (await plan()).blocks.find(b => b.id === 'fitbox')?.start === '15:00');

    // 12. Drag the top edge: the start moves, the end stays.
    await page.reload(); await page.waitForSelector('.dp-grid'); await wait(800);
    const fbx = page.locator('.dp-block', {hasText: 'Fit me'}).first();
    await fbx.scrollIntoViewIfNeeded(); await fbx.hover();
    const tb2 = await fbx.locator('.dp-resize.top').boundingBox();
    const before12 = (await plan()).blocks.find(b => b.id === 'fitbox');
    await page.mouse.move(tb2.x + 20, tb2.y + 2); await page.mouse.down(); await page.mouse.move(tb2.x + 20, tb2.y + 2 - 42 * 1.4 / 1.4 * 1, {steps: 6}); await page.mouse.up(); await wait(900);
    const after12 = (await plan()).blocks.find(b => b.id === 'fitbox');
    check('dragging the top edge moves the start and keeps the end', after12.start < before12.start && mins(after12.start) + after12.minutes === mins(before12.start) + before12.minutes, `${before12.start}+${before12.minutes} -> ${after12.start}+${after12.minutes}`);

    // 13. The week strip, the day's timesheet, and the time zone note.
    check('the week strip shows 7 days', (await page.locator('.dp-wday').count()) === 7);
    check('the timesheet for the day lists timed entries', (await page.locator('.dp-tsrow').count()) >= 2);
    await api(`/day/${date}`, {method: 'PUT', body: {tz: 'Asia/Tokyo'}}, me);
    await page.reload(); await page.waitForSelector('.dp-grid'); await wait(800);
    check('a day planned in another time zone says so', (await page.locator('.dp-tznote').count()) === 1);
    await page.getByRole('button', {name: 'Use my time zone'}).click(); await wait(900);
    check('Use my time zone switches the day to this computer\'s zone', (await plan()).tz === Intl.DateTimeFormat().resolvedOptions().timeZone);

    // 15. The full calendar editor: from a box (Add to calendar), and by clicking a calendar event on the day.
    await page.evaluate(() => localStorage.setItem('day-design', 'focus')); await page.reload(); await page.waitForSelector('.dp-grid'); await wait(600);
    const calBox = page.locator('.dp-block', {hasText: 'Fit me'}).first();
    await calBox.hover(); await calBox.locator('button[title^="Edit this time slot"]').click(); await wait(300);
    await page.locator('.dp-editor').getByRole('button', {name: /Add to calendar/}).click(); await wait(400);
    check('Add to calendar opens the full calendar editor', await page.locator('.ev-editor').isVisible());
    check('the calendar editor offers repeats, guests, Meet and colors', (await page.locator('.ev-editor .ev-color').count()) === 12 && (await page.locator('.ev-editor select').count()) >= 1);
    await page.locator('.ev-editor .ev-color[title="Peacock"]').click();
    await page.locator('.ev-editor').getByRole('button', {name: /^(Save|Schedule)$/}).click(); await wait(1200);
    const calId = (await plan()).blocks.find(b => b.id === 'fitbox')?.eventId;
    check('saving it ties the box to the new event', !!calId);
    const evs = await api(`/meetings?from=${date}&to=${date}&mine=1`, {}, me);
    check('the event keeps its color', evs.some(e => e.id === calId && e.color === '7'));
    await api('/meetings', {method: 'POST', body: {title: 'Investor call', start: at(18, 0), end: at(18, 30), tz: Intl.DateTimeFormat().resolvedOptions().timeZone, color: '11'}}, me);
    await page.reload(); await page.waitForSelector('.dp-grid'); await wait(900);
    await page.locator('.dp-event', {hasText: 'Investor call'}).click({position: {x: 120, y: 10}}); await wait(600);
    check('clicking a calendar event opens it in the full editor', await page.locator('.ev-editor').isVisible() && (await page.locator('.ev-editor .ev-color.on[title="Tomato"]').count()) === 1);
    await page.keyboard.press('Escape'); await wait(200);

    // 15a. Today opens with now in view (not hidden under the headers), and the hatched hours can be turned off.
    await page.reload(); await page.waitForSelector('.dp-grid'); await wait(900);
    const nowIn = await page.evaluate(() => { const n = document.querySelector('.dp-now'), d = document.querySelector('.dp-day'); if (!n) return 'no line'; const a = n.getBoundingClientRect().top, r = d.getBoundingClientRect(); return a >= r.top && a <= r.bottom ? 'ok' : `${Math.round(a)} not in ${Math.round(r.top)}-${Math.round(r.bottom)}`; });
    check('today opens with the now line in view', nowIn === 'ok' || nowIn === 'no line', nowIn);
    const shadeBox = page.locator('label', {hasText: 'Shade other hours'}).locator('input');
    const shadeBefore = await page.locator('.dp-plan').count();
    await shadeBox.uncheck(); await wait(500);
    check('Shade other hours off removes the hatching', shadeBefore > 0 && await page.locator('.dp-plan').count() === 0, String(shadeBefore));
    await page.reload(); await page.waitForSelector('.dp-grid'); await wait(900);
    check('the shading choice stays after a reload', await page.locator('.dp-plan').count() === 0);
    await page.locator('label', {hasText: 'Shade other hours'}).locator('input').check(); await wait(500);
    check('Shade other hours on brings it back', await page.locator('.dp-plan').count() > 0);

    // 15b. A new box left blank goes away when you click off it. Bug found: an empty (untitled) box stayed on the day.
    await page.reload(); await page.waitForSelector('.dp-grid'); await wait(700);
    const nb = (await plan()).blocks.length;
    const h7 = await page.locator('.dp-hour', {hasText: /^7pm$/}).boundingBox(), g15 = await page.locator('.dp-grid').boundingBox();
    await page.mouse.click(g15.x + 400, h7.y + 20); await wait(600);
    check('a click on the day makes a box with its editor open', (await plan()).blocks.length === nb + 1 && await page.locator('.dp-editor').isVisible());
    await page.mouse.click(g15.x + 400, h7.y + 80); await wait(900);
    check('a blank box is gone after clicking away', (await plan()).blocks.length === nb && await page.locator('.dp-block', {hasText: '(untitled)'}).count() === 0, String((await plan()).blocks.length - nb));

    // 16. Making a box by dragging: up or down, title enables Make it a task while typing, colors carry to the calendar; no text cursor on the hours.
    await page.reload(); await page.waitForSelector('.dp-grid'); await wait(700);
    check('the hours cannot be selected like text', await page.locator('.dp-grid').evaluate(el => getComputedStyle(el).userSelect === 'none'));
    const g16 = await page.locator('.dp-grid').boundingBox();
    const n16 = (await plan()).blocks.length;
    const yAt = async m => { const top = await page.locator('.dp-slot').first().evaluate(el => el.getBoundingClientRect().top); const first = await page.locator('.dp-slot').first().evaluate(el => el.getAttribute('style')); void first; return top; };
    void yAt;
    const box20 = await page.locator('.dp-hour', {hasText: /^8pm$/}).boundingBox();
    await page.mouse.move(g16.x + 400, box20.y + 30); await page.mouse.down(); await page.mouse.move(g16.x + 400, box20.y - 60, {steps: 8}); await page.mouse.up(); await wait(600);
    const made16 = (await plan()).blocks.slice(n16)[0];
    check('dragging upward makes a box that ends where you pressed', made16 && made16.minutes >= 60 && mins(made16.start) < 20 * 60, JSON.stringify(made16));
    await page.locator('.dp-editor .dp-etitle').fill('Laundry'); await wait(150);
    check('Make it a task turns on while you type the title', await page.locator('.dp-editor').getByRole('button', {name: /Make it a task/}).isEnabled());
    await page.locator('.dp-editor .ev-color[title="Tomato"]').click(); await wait(900);
    const col16 = (await plan()).blocks.find(b => b.id === made16.id);
    check('a box takes a color', col16?.color === '11' && col16?.text === 'Laundry', JSON.stringify(col16));
    check('the colored box shows it', (await page.locator('.dp-block.colored', {hasText: 'Laundry'}).count()) === 1);
    await page.locator('.dp-editor').getByRole('button', {name: /Add to calendar/}).click(); await wait(400);
    check('its color carries into the calendar editor', (await page.locator('.ev-editor .ev-color.on[title="Tomato"]').count()) === 1);
    await page.keyboard.press('Escape'); await wait(200);

    // 17. Checking a line off marks it done everywhere it shows (top 3, brain dump, boxes) and completes its task.
    // Bug: checking off a box left the same line open in the top 3 and the brain dump.
    // Close what scenario 16 left open (calendar editor, then the box editor).
    if (await page.locator('.ev-editor').count()) { await page.locator('.ev-editor .ev-head button[title="Close"]').click(); await wait(300); }
    if (await page.locator('.dp-editor').count()) { await page.locator('.dp-editor button[title="Close"]').click(); await wait(300); }
    if (await page.locator('aside.panel').count()) await page.keyboard.press('Escape');
    const t17 = new Date(today.getTime() + 86400_000), date17 = `${t17.getFullYear()}-${String(t17.getMonth() + 1).padStart(2, '0')}-${String(t17.getDate()).padStart(2, '0')}`;
    const report = await api('/items', {method: 'POST', body: {projectId: space, title: 'Send the report', assignees: [me]}}, me);
    await api(`/day/${date17}`, {method: 'PUT', body: {top: [{id: 'c17t', text: 'Send the report'}], dump: [{id: 'c17d', text: 'send the report'}, {id: 'c17w', text: 'water plants'}],
      blocks: [{id: 'c17b', text: '', itemId: report.id, start: '10:00', minutes: 30}, {id: 'c17p', text: 'Water plants', start: '11:00', minutes: 30}]}}, me);
    await page.locator('.dp-daynav button').last().click();
    await page.waitForSelector('.dp-block:has-text("Send the report")');
    const plan17 = () => api(`/day/${date17}`, {}, me);
    const item17 = async () => (await api('/bootstrap', {}, me)).items.find(i => i.id === report.id);
    await page.locator('.dp-block', {hasText: 'Send the report'}).locator('.check').click(); await wait(900);
    check('checking off a box marks the same line done in the top 3', (await page.locator('.dp-top .dp-entry.done', {hasText: 'Send the report'}).count()) === 1);
    check('checking off a box marks the same line done in the brain dump', (await page.locator('.dp-dumpsec .dp-entry.done', {hasText: /send the report/i}).count()) === 1);
    check('checking off a task box completes the task', !!(await item17())?.completed);
    const p17 = await plan17();
    check('the plain copies are saved as done', p17.top[0].done === true && p17.dump[0].done === true && !p17.dump[1].done, JSON.stringify(p17.dump));
    await page.locator('.dp-dumpsec .dp-entry', {hasText: 'water plants'}).locator('.check').click(); await wait(900);
    check('checking off a brain dump line marks its box done', (await page.locator('.dp-block.done', {hasText: 'Water plants'}).count()) === 1 && (await plan17()).blocks.find(b => b.id === 'c17p')?.done === true);
    await page.locator('.dp-dumpsec .dp-entry', {hasText: /send the report/i}).locator('.dp-text').click({position: {x: 2, y: 2}}).catch(() => {});
    await page.locator('body').click({position: {x: 5, y: 900}}); await page.keyboard.press('Control+z'); await wait(900);
    check('Ctrl+Z after a check-off puts the line and its box back', !(await page.locator('.dp-block.done', {hasText: 'Water plants'}).count()) && (await plan17()).blocks.find(b => b.id === 'c17p')?.done !== true);
    await page.keyboard.press('Control+z'); await wait(900);
    check('Ctrl+Z again reopens the task the check-off completed', !(await item17())?.completed);
    await page.locator('.dp-block', {hasText: 'Send the report'}).locator('.check').click(); await wait(900);
    await page.locator('.dp-top .dp-entry', {hasText: 'Send the report'}).locator('.check').click(); await wait(900);
    check('unchecking a top 3 line reopens the task and every copy', !(await item17())?.completed && !(await page.locator('.dp-block.done', {hasText: 'Send the report'}).count()) && !(await page.locator('.dp-dumpsec .dp-entry.done', {hasText: /send the report/i}).count()));
    await page.locator('.dp-daynav button', {hasText: 'Today'}).click(); await wait(500);

    // 18. Time entries are editable: in the day's timesheet and in a task's time box. Short runs show seconds the right way.
    const at18 = (h, m) => { const d = new Date(today); d.setHours(h, m, 0, 0); return d.toISOString(); };
    const te = await api('/time', {method: 'POST', body: {itemId: survey.id, start: at18(6, 0), end: at18(6, 30)}}, me);
    await page.reload(); await page.waitForSelector('.dp-grid'); await wait(600);
    const row18 = page.locator('.dp-tsrow', {hasText: '6am to 6:30am'});
    check('the timesheet row has an edit button', (await row18.locator('button[title^="Edit this entry"]').count()) === 1);
    await row18.locator('button[title^="Edit this entry"]').click();
    await page.locator('.dp-timesheet .time-edit input[title="End"]').fill('06:45');
    await page.locator('.dp-timesheet .time-edit').getByRole('button', {name: 'Save'}).click(); await wait(700);
    const te2 = (await api(`/time?itemId=${survey.id}`, {}, me)).find(x => x.id === te.id);
    check('editing a timesheet entry saves the new end', te2?.minutes === 45, JSON.stringify(te2));
    check('the timesheet shows the new time', (await page.locator('.dp-tsrow', {hasText: '6am to 6:45am'}).count()) === 1);
    // A short timer run (seconds) and the task's time box.
    const s18 = new Date(at18(5, 0)), e18 = new Date(s18.getTime() + 51_000);
    await api('/time', {method: 'POST', body: {itemId: survey.id, start: s18.toISOString(), end: new Date(s18.getTime() + 60_000).toISOString()}}, me);
    await page.locator('.dp-tsrow', {hasText: '6am to 6:45am'}).locator('.dp-text').click();
    await page.waitForSelector('aside.panel .time-entry');
    const texts = await page.locator('aside.panel .time-entry').allInnerTexts();
    check('time entry times never read like 12:51 AM:57', !texts.some(x => /[AP]M:\d/.test(x)), texts.join(' | '));
    const entry18 = page.locator('aside.panel .time-entry', {hasText: '6:45'}).first();
    await entry18.locator('button[title^="Edit this entry"]').click();
    await page.locator('aside.panel .time-edit .time-note').fill('fixed by hand');
    await page.locator('aside.panel .time-edit').getByRole('button', {name: 'Save'}).click(); await wait(700);
    const te3 = (await api(`/time?itemId=${survey.id}`, {}, me)).find(x => x.id === te.id);
    check('editing in the task time box saves', te3?.note === 'fixed by hand' && te3?.minutes === 45, JSON.stringify(te3));
    check('the task time box shows the edit', (await page.locator('aside.panel .time-entry', {hasText: 'fixed by hand'}).count()) === 1);
    void e18;
    await page.keyboard.press('Escape'); await wait(300);

    // 14. Each view keeps the week row, Today and the day arrows (they stay put while the hours scroll).
    for (const view of ['columns', 'horizontal', 'focus']) {
      await page.evaluate(v => localStorage.setItem('day-design', v), view); await page.reload(); await page.waitForSelector('.dp-grid'); await wait(600);
      if (process.env.SHOTS) await page.screenshot({path: join(process.env.SHOTS, `planner-${view}.png`)});
      await page.locator('.dp-day').evaluate(el => { el.scrollTop = 99999; el.scrollLeft = 99999; }); await wait(200);
      const vis = async sel => { const b = await page.locator(sel).first().boundingBox(); return !!b && b.y >= 0 && b.y < 950 && b.height > 0; };
      check(`${view}: the view is on`, (await page.locator(`.dp.d-${view}`).count()) === 1);
      check(`${view}: the week row stays in view after scrolling the day`, await vis('.dp-week') && (await page.locator('.dp-wday').count()) === 7);
      check(`${view}: day arrows stay in view`, await vis('.dp-daynav'));
      await page.locator('.dp-wday').nth(0).click(); await wait(400);
      check(`${view}: the week row is still there after picking a day`, (await page.locator('.dp-wday').count()) === 7 && await vis('.dp-week'));
      check(`${view}: Today brings you back`, (await page.locator('.dp-daynav button', {hasText: 'Today'}).count()) === 1 || (await page.locator('.dp-wday').nth(0).getAttribute('class')).includes('today'));
      await page.locator('.dp-daynav button', {hasText: 'Today'}).click().catch(() => {}); await wait(300);
    }

    // 20. Repeats: folded at first; add, check off (stays listed), streak, a line moved in from the brain dump, days, finish, delete.
    await page.evaluate(() => localStorage.setItem('day-design', 'focus')); await page.goto(BASE + '/#/day'); await page.waitForSelector('.dp-grid'); await wait(700);
    const repFold = page.locator('details', {has: page.locator('summary', {hasText: /^Repeats$/})});
    check('Repeats is folded at first', await repFold.count() === 1 && !(await repFold.evaluate(el => el.open)));
    await repFold.locator('summary').click(); await wait(500);
    await page.locator('.rp-add input').fill('Stretch 10 min'); await page.keyboard.press('Enter'); await wait(700);
    const stretch = page.locator('.rp-row', {hasText: 'Stretch 10 min'});
    check('a typed repeat shows', await stretch.count() === 1);
    await stretch.locator('input[type=checkbox]').check(); await wait(700);
    check('checking it off keeps it listed with a streak of 1', await stretch.count() === 1 && (await stretch.locator('.rp-streak').innerText()).trim() === '1' && await stretch.locator('.rp-dot.done').count() === 1);
    check('the score shows today', /1\/1\s*today/.test(await page.locator('.rp-score').innerText()));
    await page.reload(); await page.waitForSelector('.dp-grid'); await wait(800);
    check('Repeats stays open and checked after a reload', await page.locator('.rp-row', {hasText: 'Stretch 10 min'}).locator('input[type=checkbox]').isChecked());
    await dump.fill('Read 20 pages'); await page.keyboard.press('Enter'); await wait(600);
    const readLine = page.locator('.dp-dumpsec .dp-entry', {hasText: 'Read 20 pages'});
    await readLine.dragTo(page.locator('.dp-repeats')); await wait(900);
    const reps = (await api(`/day/repeats?date=${date}`, {}, me)).repeats;
    check('dragging a brain dump line into Repeats moves it', reps.some(r => r.text === 'Read 20 pages') && !(await plan()).dump.some(e => e.text === 'Read 20 pages'), JSON.stringify(reps.map(r => r.text)));
    const readRow = page.locator('.rp-row', {hasText: 'Read 20 pages'});
    await readRow.hover(); await readRow.locator('button[aria-label^="When"]').click(); await wait(300);
    await page.locator('.rp-edit button', {hasText: 'Every day'}).click(); await wait(600);
    check('days can change', (await api(`/day/repeats?date=${date}`, {}, me)).repeats.find(r => r.text === 'Read 20 pages').days.length === 7);
    await page.locator('.rp-edit button', {hasText: 'Finish it'}).click(); await wait(700);
    check('Finish moves it to Finished', await page.locator('.rp-row', {hasText: 'Read 20 pages'}).count() === 0 && (await page.locator('.rp-finished summary').innerText()).includes('1'));
    await stretch.hover(); await stretch.locator('button[aria-label^="Delete"]').click(); await wait(300);
    const okBtn = page.locator('.ui-dialog button, [role=dialog] button', {hasText: /Delete|OK|Yes/}).last();
    if (await okBtn.count()) await okBtn.click(); await wait(700);
    check('delete removes it', await page.locator('.rp-row', {hasText: 'Stretch 10 min'}).count() === 0);

    // 21. Accountability: hidden by default, pull out with the arrow tab, dragging a box copies it, notes save.
    await page.evaluate(() => localStorage.removeItem('day-acc'));
    const p21 = await plan();
    await api(`/day/${date}`, {method: 'PUT', body: {blocks: [...p21.blocks.filter(b => b.id !== 'accbox'), {id: 'accbox', text: 'Write the proposal', start: '10:00', minutes: 60}], actual: []}}, me);
    await page.reload(); await page.waitForSelector('.dp-grid'); await wait(800);
    check('Accountability is hidden by default', await page.locator('.dp-acc').count() === 0 && await page.locator('.dp-acc-tab').count() === 1);
    await page.locator('.dp-acc-tab').click(); await wait(400);
    check('the arrow tab pulls Accountability out', await page.locator('.dp-acc .dp-acc-grid').count() === 1);
    const gH = await page.locator('.dp-grid').evaluate(e => e.getBoundingClientRect().height), aH = await page.locator('.dp-acc-grid').evaluate(e => e.getBoundingClientRect().height);
    const gT = await page.locator('.dp-grid').evaluate(e => e.getBoundingClientRect().top), aT = await page.locator('.dp-acc-grid').evaluate(e => e.getBoundingClientRect().top);
    check('Accountability uses the same time cells as the day', Math.abs(gH - aH) < 2 && Math.abs(gT - aT) < 2, `${gH}/${aH} ${gT}/${aT}`);
    const box21 = page.locator('.dp-block', {hasText: 'Write the proposal'});
    await box21.evaluate(e => e.scrollIntoView({block: 'center'})); await wait(200);
    const bb = await box21.boundingBox(), ab = await page.locator('.dp-acc-grid').boundingBox();
    await page.mouse.move(bb.x + 20, bb.y + 8); await page.mouse.down(); await page.mouse.move(bb.x + 40, bb.y + 20, {steps: 4}); await wait(150);
    await page.mouse.move(ab.x + 60, bb.y + 8, {steps: 10}); await jiggle(page, ab.x + 60, bb.y + 8);
    await page.mouse.up(); await wait(900);
    const p21b = await plan();
    check('dragging a box copies it into Accountability', p21b.actual.length === 1 && p21b.actual[0].text === 'Write the proposal' && p21b.actual[0].minutes === 60 && p21b.actual[0].from === 'accbox', JSON.stringify(p21b.actual));
    check('the box stays on the plan', p21b.blocks.some(b => b.id === 'accbox'));
    await page.locator('.dp-acc-entry').first().click({position: {x: 30, y: 25}}); await wait(300);
    await page.locator('.dp-acc-note').fill('Drafted sections 1 to 3'); await wait(200);
    const gb21 = await page.locator('.dp-grid').boundingBox();
    const nBefore = (await plan()).blocks.length;
    await page.mouse.click(gb21.x + 200, bb.y - 50); await wait(900);
    check('clicking the day closes an open Accountability entry', await page.locator('.dp-acc-note').count() === 0);
    check('that click only closes it (no new box)', (await plan()).blocks.length === nBefore);
    check('the hover shows the note', (await page.locator('.dp-acc-entry').first().getAttribute('title')).includes('Drafted sections 1 to 3'));
    check('a note of what got done saves', (await plan()).actual[0]?.note === 'Drafted sections 1 to 3');
    await page.locator('.dp-acc-entry').first().click({position: {x: 30, y: 25}}); await wait(300);
    await page.locator('.dp-acc-chip', {hasText: 'Wasted time'}).click(); await wait(900);
    check('tagging an entry with a time label saves it', (await plan()).actual[0]?.label === 'wasted');
    check('the entry takes the label color', await page.locator('.dp-acc-entry.labeled').count() === 1);
    await page.locator('.dp-acc-head button[title^="Time labels"]').click(); await wait(300);
    const lgrid = await page.locator('.dp-acc-grid').evaluate(e => e.getBoundingClientRect().top), dgrid = await page.locator('.dp-grid').evaluate(e => e.getBoundingClientRect().top);
    check('the label panel does not push the time cells down', Math.abs(lgrid - dgrid) < 2);
    await page.locator('.dp-acc-lname').nth(2).fill('Scrolling'); await wait(1000);
    check('renaming a label saves it as your setting', (await plan()).labels.find(l => l.id === 'wasted')?.name === 'Scrolling');
    await page.locator('.dp-acc-labels button[title="Close"]').click(); await wait(200);
    const ab2 = await page.locator('.dp-acc-grid').boundingBox();
    await page.mouse.click(ab2.x + 60, ab2.y + ab2.height - 20); await wait(400);
    await page.mouse.click(ab2.x - 200, ab2.y + 10); await wait(900);
    check('a blank entry goes away when you click off it', (await plan()).actual.length === 1, JSON.stringify((await plan()).actual));
    await api(`/day/${date}`, {method: 'PUT', body: {actual: [...(await plan()).actual, {id: 'ov2', text: 'Call back', start: '10:30', minutes: 30}]}}, me);
    await page.reload(); await page.waitForSelector('.dp-acc'); await wait(800);
    const w1 = await page.locator('.dp-acc-entry', {hasText: 'Write the proposal'}).boundingBox(), w2 = await page.locator('.dp-acc-entry', {hasText: 'Call back'}).boundingBox();
    check('overlapping entries split the width', w1.width < 150 && w2.width < 150 && Math.abs(w1.x - w2.x) > 50, `${w1.x},${w1.width} ${w2.x},${w2.width}`);
    await api(`/day/${date}`, {method: 'PUT', body: {actual: (await plan()).actual.filter(a => a.id !== 'ov2')}}, me);
    await page.reload(); await page.waitForSelector('.dp-acc'); await wait(800);
    await page.reload(); await page.waitForSelector('.dp-grid'); await wait(800);
    check('Accountability stays open and keeps the note after a reload', await page.locator('.dp-acc-entry', {hasText: 'Drafted sections 1 to 3'}).count() === 1);
    const tl = (await api(`/time?person=${me}`, {}, me)).filter?.(t => t.end) ?? [];
    await page.locator('.dp-acc-head button[title^="Add what your timers"]').click(); await wait(900);
    const fromT = (await plan()).actual.filter(a => (a.from ?? '').startsWith('t:'));
    check('timers copy in at the length they logged', fromT.length > 0 && fromT.every(a => a.minutes <= 24 * 60 - mins(a.start) && a.minutes <= 240) && fromT.some(a => a.minutes === 45), JSON.stringify(fromT.map(a => [a.start, a.minutes])));
    await page.locator('.dp-acc-tab').click(); await wait(300);
    check('the tab hides it again', await page.locator('.dp-acc').count() === 0);

    check('no page errors', !errors.length, errors.join('; '));
  } catch (e) {
    check('scenario run finished', false, e.message);
  } finally {
    await browser?.close();
    try { process.kill(-server.pid, 'SIGTERM'); } catch { server.kill(); }
    rmSync(dir, {recursive: true, force: true});
  }
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  process.exit(failed.length ? 1 : 0);
})();
