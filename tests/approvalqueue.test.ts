import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {openDb} from '../server/db.ts';
import {Tasks} from '../server/service.ts';
import {addAgent, migrateAgents, propose} from '../server/agents.ts';
import {migrate} from '../server/auth.ts';
import {migrateAiWork} from '../server/aiwork.ts';
import {migrateEvents} from '../server/events.ts';
import {migrateApprovals} from '../server/approvals.ts';
import {createMcpServer} from '../server/mcp.ts';
import {guarded} from '../server/tokens.ts';

function setup() {
  const t = new Tasks(openDb(':memory:'), () => '2026-11-10');
  migrate(t.db); migrateAiWork(t); migrateEvents(t); migrateAgents(t); migrateApprovals(t);
  const david = t.createPerson({name: 'David', email: 'd@x.test'}), sam = t.createPerson({name: 'Sam', email: 's@x.test'});
  t.db.prepare('update people set admin = 0 where id in (?, ?)').run(david.id, sam.id);
  const p = t.createProject({name: 'Ops', key: 'OPS'});
  const bot = addAgent(t, david.id, {name: "David's Claude"});
  return {t, david, sam, p, bot};
}
const mcp = async (t: Tasks, as: string) => {
  const server = createMcpServer(guarded(t, as), as);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({name: 'test', version: '1'});
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({name, arguments: args});
    const text = (r.content as {text: string}[])[0].text;
    if (r.isError) throw new Error(text);
    return JSON.parse(text);
  };
};

test('approval queue: every kind, in plain words, with risk, diff and stale', () => {
  const {t, david, sam, p, bot} = setup();
  const item = t.createItem({projectId: p.id, title: 'Weekly numbers', assignees: [david.id], priority: 4});
  const change = propose(t, bot.id, 'updateItem', [item.id, {priority: 1, assignees: [david.id, sam.id]}]);
  const del = propose(t, bot.id, 'deleteItem', [item.id]);
  const claimed = t.createItem({projectId: p.id, title: 'Draft report', fields: {worker: 'ai'}});
  t.claimTask(claimed.id, bot.id, 'I can do it');
  const work = t.createItem({projectId: p.id, title: 'Clean list', fields: {worker: 'ai'}});
  t.claimTask(work.id, bot.id); t.decideClaim(work.id, david.id, true);
  t.submitWork(work.id, bot.id, 'Removed 12 duplicates. See https://example.com/sheet');
  t.requestApproval(item.id, sam.id, [david.id], 'approved', 'Please sign');

  const q = t.approvalQueue(david.id);
  assert.deepEqual(q.map(e => e.kind).sort(), ['change', 'change', 'claim', 'signature', 'work']);
  const c = q.find(e => e.id === change.proposal)!;
  assert.equal(c.risk, 'low');
  assert.match(c.explain, /Changes the task fields/);
  assert.equal(c.itemKey, 'OPS-1');
  assert.deepEqual(c.diff.find(d => d.field === 'Priority'), {field: 'Priority', before: 'Low', after: 'Urgent'});
  assert.deepEqual(c.diff.find(d => d.field === 'Assignees'), {field: 'Assignees', before: 'David', after: 'David, Sam'});
  assert.equal(q.find(e => e.id === del.proposal)!.risk, 'high');
  assert.equal(q.find(e => e.kind === 'claim')!.risk, 'low');
  const w = q.find(e => e.kind === 'work')!;
  assert.equal(w.risk, 'medium');
  assert.match(w.report ?? '', /12 duplicates/);
  assert.equal(q.find(e => e.kind === 'signature')!.risk, 'high');
  assert.equal(t.approvalQueue(sam.id).length, 0, 'Sam owns no agent and has nothing to sign');
  assert.equal(t.approvalQueue(david.id, {kind: 'change', risk: 'high'}).length, 1, 'filters by kind and risk');

  // Stale: the item changed after the agent asked.
  assert.equal(c.stale, false);
  t.db.prepare('update items set updated = ? where id = ?').run('2999-01-01T00:00:00.000Z', item.id);
  assert.equal(t.approvalQueue(david.id).find(e => e.id === change.proposal)!.stale, true);
});

test('decide many: each on its own, signatures and agents refused', async () => {
  const {t, david, p, bot} = setup();
  const a = t.createItem({projectId: p.id, title: 'A'}), b = t.createItem({projectId: p.id, title: 'B'});
  const pa = propose(t, bot.id, 'updateItem', [a.id, {priority: 2}]);
  const pb = propose(t, bot.id, 'updateItem', [b.id, {priority: 3}]);
  const gone = propose(t, bot.id, 'updateItem', ['no-such-item', {priority: 1}]);
  t.requestApproval(a.id, null, [david.id], 'reviewed');
  const sig = t.approvalQueue(david.id, {kind: 'signature'})[0];
  const claimed = t.createItem({projectId: p.id, title: 'C', fields: {worker: 'ai'}});
  t.claimTask(claimed.id, bot.id);
  const r = t.decideApprovals(david.id, [{kind: 'change', id: pa.proposal}, {kind: 'change', id: gone.proposal}, {kind: 'change', id: pb.proposal},
    {kind: 'signature', id: sig.id}, {kind: 'claim', id: claimed.id}], true);
  assert.deepEqual(r.done.map(d => d.id), [pa.proposal, pb.proposal, claimed.id], 'a failure in the middle does not stop the rest');
  assert.equal(r.failed.length, 2);
  assert.match(r.failed.find(f => f.kind === 'signature')!.error, /Sign in the dialog/);
  assert.equal(t.item(a.id).priority, 2); assert.equal(t.item(b.id).priority, 3);
  assert.equal(t.approvalQueue(david.id).filter(e => e.kind !== 'signature').length, 0);
  assert.throws(() => t.decideApprovals(bot.id, [{kind: 'change', id: gone.proposal}], true), /AI agents cannot approve/);
  // Sending work back needs a note.
  const w = t.createItem({projectId: p.id, title: 'W', fields: {worker: 'ai'}});
  t.claimTask(w.id, bot.id); t.decideClaim(w.id, david.id, true); t.submitWork(w.id, bot.id, 'Done');
  assert.match(t.decideApprovals(david.id, [{kind: 'work', id: w.id}], false).failed[0].error, /Say what to change/);
  assert.equal(t.decideApprovals(david.id, [{kind: 'work', id: w.id}], false, 'Add the totals').done[0].state, 'changes');
  const recent = t.recentDecisions(david.id);
  assert.ok(recent.some(x => x.id === pa.proposal && x.state === 'approved' && x.decidedByName === 'David'));
  assert.ok(recent.some(x => x.kind === 'work' && x.state === 'changes'));
});

test('MCP: approval_queue and decide_approvals, people only', async () => {
  const {t, david, p, bot} = setup();
  const a = t.createItem({projectId: p.id, title: 'A'});
  const pa = propose(t, bot.id, 'updateItem', [a.id, {title: 'A2'}]);
  const asDavid = await mcp(t, david.id), asBot = await mcp(t, bot.id);
  const q = await asDavid('approval_queue', {kind: 'change'});
  assert.equal(q.length, 1); assert.equal(q[0].diff[0].after, 'A2');
  await assert.rejects(asBot('decide_approvals', {entries: [{kind: 'change', id: pa.proposal}], approve: true}), /AI agents cannot approve|only/i);
  const r = await asDavid('decide_approvals', {entries: [{kind: 'change', id: pa.proposal}], approve: true});
  assert.equal(r.done.length, 1);
  assert.equal(t.item(a.id).title, 'A2');
  await assert.rejects(asDavid('approval_queue', {all: true}), /Only admins/);
});
