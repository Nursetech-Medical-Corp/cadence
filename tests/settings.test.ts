import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDb} from '../server/db.ts';
import {Tasks} from '../server/service.ts';
import {apiMiddleware} from '../server/api.ts';
import {seen} from '../server/seen.ts';

process.env.TASKS_BACKUPS = mkdtempSync(join(tmpdir(), 'tasks-settings-'));

test('settings registry: list, search, set, history, undo, admin-only workspace settings; invites show state and resend', async () => {
  const tasks = new Tasks(openDb(':memory:'), () => '2026-11-10');
  const mw = apiMiddleware(tasks);
  const server = createServer((req, res) => mw(req, res, () => { res.statusCode = 404; res.end(); }));
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as {port: number}).port}/api`;
  const call = async (path: string, init: {method?: string; body?: unknown; cookie?: string; person?: string} = {}) => {
    const r = await fetch(base + path, {method: init.method ?? 'GET', headers: {'content-type': 'application/json', ...(init.cookie ? {cookie: init.cookie} : {}), ...(init.person ? {'x-person': init.person} : {})}, body: init.body === undefined ? undefined : JSON.stringify(init.body)});
    return {status: r.status, json: await r.json().catch(() => null), cookie: r.headers.get('set-cookie')?.split(';')[0]};
  };
  try {
    const all = (await call('/team')).json.people;
    const admin = all.find((p: {admin: boolean}) => p.admin), member = all.find((p: {admin: boolean}) => !p.admin);

    const list = (await call('/settings', {person: admin.id})).json;
    assert.ok(list.length > 10, 'registry lists settings');
    const found = (await call('/settings?q=remind%20all', {person: admin.id})).json;
    assert.ok(found.some((s: {id: string}) => s.id === 'day.remindAll'), 'search finds by label');

    // A personal setting saves, shows in history, and undoes.
    const set = await call('/settings/day.remindAll', {method: 'PUT', body: {value: true}, person: member.id});
    assert.equal(set.status, 200);
    assert.equal(set.json.value, true);
    const hist = (await call('/settings/history', {person: member.id})).json;
    assert.equal(hist[0].setting, 'day.remindAll');
    assert.equal(hist[0].after, true);
    assert.equal((await call(`/settings/history/${hist[0].id}/undo`, {method: 'POST', person: member.id})).status, 200);
    assert.equal((await call('/settings?q=remind%20all', {person: member.id})).json.find((s: {id: string}) => s.id === 'day.remindAll').value, false);
    // Someone else's change cannot be undone by another person.
    assert.equal((await call(`/settings/history/${hist[0].id}/undo`, {method: 'POST', person: admin.id})).status, 404);

    // Day planner shading is on until turned off, per person.
    assert.equal((await call('/settings?q=shade', {person: member.id})).json.find((s: {id: string}) => s.id === 'day.shade').value, true);
    assert.equal((await call('/settings/day.shade', {method: 'PUT', body: {value: false}, person: member.id})).json.value, false);
    assert.equal((await call('/settings?q=shade', {person: admin.id})).json.find((s: {id: string}) => s.id === 'day.shade').value, true);

    // Bad values and page settings are refused.
    assert.equal((await call('/settings/approvals.password', {method: 'PUT', body: {value: 'sometimes'}, person: admin.id})).status, 400);
    assert.equal((await call('/settings/team.people', {method: 'PUT', body: {value: 1}, person: admin.id})).status, 400);
    assert.equal((await call('/settings/nope', {method: 'PUT', body: {value: 1}, person: admin.id})).status, 404);

    // Workspace settings need an admin once sign-in is on.
    await call(`/team/${admin.id}`, {method: 'PATCH', body: {email: 'boss@x.test', password: 'correct horse'}, person: admin.id});
    await call(`/team/${member.id}`, {method: 'PATCH', body: {email: 'member@x.test', password: 'member pass'}, person: admin.id});
    assert.equal((await call('/workspace', {method: 'PUT', body: {requireLogin: true}, person: admin.id})).status, 200);
    const a = (await call('/auth/login', {method: 'POST', body: {email: 'boss@x.test', password: 'correct horse'}})).cookie!;
    const v = (await call('/auth/login', {method: 'POST', body: {email: 'member@x.test', password: 'member pass'}})).cookie!;
    assert.equal((await call('/settings/approvals.password', {method: 'PUT', body: {value: 'every'}, cookie: v})).status, 400);
    assert.equal((await call('/settings/approvals.password', {method: 'PUT', body: {value: 'every'}, cookie: a})).status, 200);
    assert.equal((await call('/workspace', {cookie: a})).json.signPassword, 'every');

    // Invites: waiting on People, resend makes a new link, old one stops.
    const inv = (await call('/invites', {method: 'POST', body: {email: 'new@x.test', role: 'editor'}, cookie: a})).json;
    assert.ok(inv.id && inv.link);
    const again = (await call(`/invites/${inv.id}/resend`, {method: 'POST', cookie: a})).json;
    assert.notEqual(again.id, inv.id);
    assert.notEqual(again.link, inv.link);
    const pending = (await call('/invites', {cookie: a})).json;
    assert.equal(pending.length, 1);
    assert.equal(pending[0].id, again.id);
    assert.equal((await call(`/invites/${inv.id}/resend`, {method: 'POST', cookie: a})).status, 404);
    assert.equal((await call(`/invites/${again.id}/resend`, {method: 'POST', cookie: v})).status, 403);

    // Keys here are for people; an agent's key comes from the agent.
    const bot = (await call('/agents', {method: 'POST', body: {name: 'Key Bot'}, cookie: a})).json.agent;
    assert.equal((await call('/tokens', {method: 'POST', body: {person: bot.id, name: 'x'}, cookie: a})).status, 400);
    assert.equal((await call(`/agents/${bot.id}/token`, {method: 'POST', body: {}, cookie: a})).status, 201);

    // A person never becomes an agent: Add an AI is the one way.
    assert.equal((await call(`/team/${member.id}`, {method: 'PATCH', body: {kind: 'ai'}, cookie: a})).status, 400);

    // Last seen is recorded and shown on the team list.
    seen(tasks, member.id);
    const people = (await call('/team', {cookie: a})).json.people;
    assert.ok(people.find((p: {id: string}) => p.id === member.id).lastSeen);
  } finally {
    server.close();
  }
});
