// AI agents as owned teammates.
//
// Each agent (a person with kind 'ai') belongs to a person, its owner. The owner sets what it may do (settings below)
// and approves its work: claims and submitted work (server/aiwork.ts), and, when the agent's write policy is
// 'review', every change it makes to the workspace, which is held as a proposal until the owner approves it.
// Changes to items that follow an AI SOP the owner approved (the item, its parent or its template carries the SOP
// id as a tag or in fields.sop) go straight through and are logged with that SOP.
import {randomBytes} from 'node:crypto';
import type {Tasks} from './service.ts';
import type {Item} from '../src/types.ts';
import {Invalid, NotFound} from './errors.ts';
import {getWorkspace} from './auth.ts';
import {BUILT_IN_AGENT_RULES} from '../src/agentRules.ts';
import {opRisk} from './oprisk.ts';
import {createToken} from './tokens.ts';
import {aiQueue, agentOwner, claim, decide, pendingCleanup} from './aiwork.ts';
import {createEvent, deleteEvent, updateEvent, type EventInput} from './events.ts';

export type AgentSettings = {
  provider: 'claude' | 'chatgpt' | 'meta' | 'email' | 'other'; spaces: string[] | null; workTypes: 'ai' | 'ai+either'; watchAssignments: boolean;
  checkFrequency: string; maxClaims: number;
  /** review: every change waits for the owner. safe: low-risk changes apply, the rest wait (server/oprisk.ts). direct: everything applies. */
  writePolicy: 'review' | 'safe' | 'direct'; autoApprove: string[];
  /** Kinds of change (ops like updateItem) the owner chose to always allow from this agent (Approvals, Always allow). */
  allowOps: string[]; canCreate: boolean; canInviteOutside: boolean; webhook: string | null;
  /** The owner's rules for this agent: its role on the team, what to do and not do. Sent with every agent_inbox. */
  instructions: string;
  /** Set when the agent was removed: hidden from lists, keys deleted. */
  removed?: boolean;
};
export const DEFAULT_AGENT: AgentSettings = {provider: 'claude', spaces: null, workTypes: 'ai+either', watchAssignments: true, checkFrequency: 'Hourly, 8:00 to 18:00 on weekdays',
  maxClaims: 5, writePolicy: 'review', autoApprove: [], allowOps: [], canCreate: true, canInviteOutside: false, webhook: null, instructions: ''};
export type Proposal = {id: string; agent: string; owner: string | null; op: string; args: unknown[]; summary: string; reason: string; itemId: string | null; projectId: string | null;
  created: string; state: 'pending' | 'approved' | 'rejected' | 'failed'; decidedBy: string | null; decidedAt: string | null; note: string | null; result: unknown};

const now = () => new Date().toISOString();
const id = () => randomBytes(6).toString('hex');

export function migrateAgents(tasks: Tasks) {
  tasks.db.exec(`create table if not exists proposals (id text primary key, agent text not null, owner text, op text not null, args text not null, summary text not null,
    reason text not null default '', item_id text, project_id text, created text not null, state text not null default 'pending', decided_by text, decided_at text, note text, result text);
    create index if not exists proposals_owner on proposals(owner, state);
    create index if not exists proposals_agent on proposals(agent, created);`);
}

const isAgent = (tasks: Tasks, pid: string | null) => !!pid && (tasks.db.prepare('select kind from people where id = ?').get(pid) as {kind?: string} | undefined)?.kind === 'ai';
const isAdmin = (tasks: Tasks, pid: string | null) => !!pid && !!(tasks.db.prepare('select admin from people where id = ?').get(pid) as {admin?: number} | undefined)?.admin;
const nameOf = (tasks: Tasks, pid: string | null) => pid ? (tasks.db.prepare('select name from people where id = ?').get(pid) as {name?: string} | undefined)?.name ?? 'someone' : 'someone';

export function agentSettings(tasks: Tasks, agent: string): AgentSettings {
  const r = tasks.db.prepare('select agent from people where id = ?').get(agent) as {agent?: string | null} | undefined;
  return {...DEFAULT_AGENT, ...(r?.agent ? JSON.parse(r.agent) : {})};
}
/** The built-in rules as sent to agents: the workspace's wording when an admin rewrote it, else the default. */
export function baseRules(tasks: Tasks) {
  const own = getWorkspace(tasks.db).agentBaseRules.trim();
  return own ? own.split('\n').map(l => l.replace(/^[-*\d.)\s]+/, '').trim()).filter(Boolean) : BUILT_IN_AGENT_RULES;
}
export function agentsOf(tasks: Tasks, owner: string) {
  return (tasks.db.prepare("select id, name from people where kind = 'ai' and owner = ? and coalesce(active, 1) = 1 order by name").all(owner) as {id: string; name: string}[])
    .map(a => ({...a, settings: agentSettings(tasks, a.id)}));
}
export type AgentStatus = {connected: boolean; lastSeen: string | null; keys: number; paused: boolean};
/** Every agent not removed, with whether it has ever checked in (a key or app sign-in used), and changes waiting for approval. */
export function listAgents(tasks: Tasks) {
  const rows = (tasks.db.prepare("select id, name, owner, email, coalesce(active, 1) as active from people where kind = 'ai' order by name").all() as {id: string; name: string; owner: string | null; email: string | null; active: number}[])
    .filter(a => !agentSettings(tasks, a.id).removed);
  const keys = new Map((tasks.db.prepare('select person, count(*) as n, max(last_used) as seen from tokens group by person').all() as {person: string; n: number; seen: string | null}[]).map(r => [r.person, r]));
  const apps = tasks.oauthSeen(rows.map(r => r.id));
  const pending = new Map((tasks.db.prepare("select agent, count(*) as n from proposals where state = 'pending' group by agent").all() as {agent: string; n: number}[]).map(r => [r.agent, r.n]));
  return rows.map(a => {
    const k = keys.get(a.id), seen = [k?.seen ?? null, apps[a.id] ?? null].filter(Boolean).sort().at(-1) ?? null;
    const status: AgentStatus = {connected: !!seen, lastSeen: seen, keys: k?.n ?? 0, paused: !a.active};
    return {id: a.id, name: a.name, owner: a.owner, email: a.email, ownerName: a.owner ? nameOf(tasks, a.owner) : null, settings: agentSettings(tasks, a.id), status, pending: pending.get(a.id) ?? 0};
  });
}
/** Only the owner or an admin manages an agent; agents never manage agents. */
function mayManage(tasks: Tasks, agent: string, actor: string | null) {
  if (!isAgent(tasks, agent) || agentSettings(tasks, agent).removed) throw new NotFound('No such AI agent');
  if (isAgent(tasks, actor)) throw new Invalid('AI agents cannot manage agents');
  const owner = agentOwner(tasks, agent);
  if (actor && owner !== actor && !isAdmin(tasks, actor)) throw new Invalid(`Only ${nameOf(tasks, owner)} or an admin manages this agent`);
}
/** Pause: its keys and app sign-ins stop working until resumed. Nothing is deleted. */
export function pauseAgent(tasks: Tasks, agent: string, paused: boolean, actor: string | null) {
  mayManage(tasks, agent, actor);
  tasks.db.prepare('update people set active = ? where id = ?').run(paused ? 0 : 1, agent);
  tasks.emit({kind: 'people'});
  return {id: agent, paused};
}
/** Remove: paused for good, its keys deleted and app sign-ins revoked. Its past work and history stay. */
export function removeAgent(tasks: Tasks, agent: string, actor: string | null) {
  mayManage(tasks, agent, actor);
  const s = agentSettings(tasks, agent);
  tasks.db.prepare('update people set active = 0, agent = ? where id = ?').run(JSON.stringify({...s, removed: true}), agent);
  tasks.db.prepare('delete from tokens where person = ?').run(agent);
  tasks.db.prepare("update proposals set state = 'rejected', note = 'Agent removed', decided_by = ?, decided_at = ? where agent = ? and state = 'pending'").run(actor, now(), agent);
  tasks.revokeOAuth(agent);
  tasks.emit({kind: 'people'});
  return {id: agent, removed: true};
}
/** A new key for an agent (shown once). */
export function newAgentKey(tasks: Tasks, agent: string, actor: string | null) {
  mayManage(tasks, agent, actor);
  return createToken(tasks.db, agent, 'Connector');
}
/** Turn an existing person into an AI agent (Team page, Human to AI agent): owned by the admin who switched it
 *  unless it already has an owner, never admin, default agent settings. It keeps any sign-in it has. */
export function makeAgent(tasks: Tasks, person: string, actor: string | null) {
  if (person === actor) throw new Invalid('You cannot make yourself an AI agent');
  const r = tasks.db.prepare('select owner, agent from people where id = ?').get(person) as {owner?: string | null; agent?: string | null} | undefined;
  if (!r) throw new NotFound('No such person');
  tasks.db.prepare("update people set kind = 'ai', admin = 0, owner = ?, agent = ? where id = ?").run(r.owner ?? actor, r.agent ?? JSON.stringify(DEFAULT_AGENT), person);
}

/** Anyone signed in can add an agent of their own. It gets its owner's role, never admin. */
export function addAgent(tasks: Tasks, owner: string, input: {name: string; provider?: AgentSettings['provider']}) {
  if (isAgent(tasks, owner)) throw new Invalid('AI agents cannot add agents');
  // One identity per agent: an AI that already joined as a person is switched to an agent, not added twice.
  const wanted = String(input.name ?? '').trim().toLowerCase();
  const same = wanted ? tasks.db.prepare("select name, kind from people where lower(name) = ? and coalesce(active, 1) = 1").get(wanted) as {name: string; kind: string | null} | undefined : undefined;
  if (same) throw new Invalid(same.kind === 'ai' ? `${same.name} is already an AI agent. Get a new key for it instead of adding it again.`
    : `${same.name} is already on the team as a person. If ${same.name} is an AI, switch Human to AI agent on that row instead of adding a second one.`);
  const p = tasks.createPerson({name: String(input.name ?? '').trim() || `${nameOf(tasks, owner).split(' ')[0]}'s Claude`});
  const cols = tasks.db.prepare('pragma table_info(people)').all().map(r => r.name as string);
  const role = cols.includes('role') ? (tasks.db.prepare('select role from people where id = ?').get(owner) as {role?: string} | undefined)?.role : undefined;
  tasks.db.prepare("update people set kind = 'ai', owner = ?, agent = ? where id = ?").run(owner, JSON.stringify({...DEFAULT_AGENT, provider: input.provider ?? 'claude'}), p.id);
  if (role !== undefined && cols.includes('role')) tasks.db.prepare('update people set role = ? where id = ?').run(role, p.id);
  if (cols.includes('admin')) tasks.db.prepare('update people set admin = 0 where id = ?').run(p.id);
  tasks.emit({kind: 'people'});
  return {...tasks.person(p.id), settings: agentSettings(tasks, p.id)};
}
export function saveAgentSettings(tasks: Tasks, agent: string, patch: Partial<AgentSettings> & {owner?: string}, actor: string | null) {
  if (!isAgent(tasks, agent)) throw new NotFound('No such AI agent');
  const owner = agentOwner(tasks, agent);
  if (isAgent(tasks, actor)) throw new Invalid('AI agents cannot change agent settings');
  if (actor && owner !== actor && !isAdmin(tasks, actor)) throw new Invalid(`Only ${nameOf(tasks, owner)} or an admin changes this agent`);
  const next = {...agentSettings(tasks, agent), ...patch};
  delete (next as {owner?: string}).owner;
  if (!['claude', 'chatgpt', 'meta', 'email', 'other'].includes(next.provider)) throw new Invalid('provider must be claude, chatgpt, meta, email or other');
  if (!['ai', 'ai+either'].includes(next.workTypes)) throw new Invalid('workTypes must be ai or ai+either');
  if (!['review', 'safe', 'direct'].includes(next.writePolicy)) throw new Invalid('writePolicy must be review, safe or direct');
  if (!Array.isArray(next.allowOps) || next.allowOps.some(x => typeof x !== 'string' || !WRITE_OPS.has(x) && !/^event\.(create|update|delete)$/.test(x))) throw new Invalid('allowOps must be kinds of change, like updateItem');
  next.allowOps = [...new Set(next.allowOps)];
  if (!Number.isInteger(next.maxClaims) || next.maxClaims < 0 || next.maxClaims > 100) throw new Invalid('maxClaims must be 0 to 100');
  if (!Array.isArray(next.autoApprove) || next.autoApprove.some(x => typeof x !== 'string' || x.length > 40)) throw new Invalid('autoApprove must be a list of SOP ids like SOP-07.26');
  next.autoApprove = [...new Set(next.autoApprove.map(x => x.trim().toUpperCase()).filter(Boolean))];
  if (next.spaces !== null && (!Array.isArray(next.spaces) || next.spaces.some(s => !tasks.listProjects().some(p => p.id === s)))) throw new Invalid('spaces must be space ids, or null for all');
  if (next.webhook && !/^https?:\/\//.test(next.webhook)) throw new Invalid('webhook must be an http(s) URL');
  if (typeof next.checkFrequency !== 'string' || next.checkFrequency.length > 120) throw new Invalid('checkFrequency is a short note');
  if (typeof next.instructions !== 'string' || next.instructions.length > 8000) throw new Invalid('instructions are text up to 8000 characters');
  tasks.db.prepare('update people set agent = ? where id = ?').run(JSON.stringify(next), agent);
  if (patch.owner !== undefined) {
    if (!isAdmin(tasks, actor) && actor) throw new Invalid('Only an admin moves an agent to another owner');
    if (patch.owner && isAgent(tasks, patch.owner)) throw new Invalid('An agent cannot own an agent');
    tasks.db.prepare('update people set owner = ? where id = ?').run(patch.owner || null, agent);
  }
  tasks.emit({kind: 'people'});
  return {settings: next, owner: agentOwner(tasks, agent)};
}

// ---- Proposals: agent changes held for the owner ----

/** Ops that change the workspace. Logging, comments, claims, submissions and timers are not held. */
export const WRITE_OPS = new Set(['mergePeople', 'routine', 'archiveItem', 'restoreItem', 'snoozeItem', 'createItem', 'updateItem', 'deleteItem', 'quickAdd', 'importItems', 'applyPlan', 'applyToChildren', 'upsertExternal', 'fromEmail', 'fileTask',
  'createSprint', 'updateSprint', 'deleteSprint', 'rolloverSprint', 'updateProject', 'createProject', 'createProjectFromTemplate', 'createRollup', 'deleteProject',
  'createView', 'updateView', 'deleteView', 'reorderViews', 'createTemplate', 'updateTemplate', 'deleteTemplate', 'saveItemTemplate', 'saveProjectTemplate', 'saveViewTemplate',
  'useItemTemplate', 'useViewTemplate', 'installPack', 'revert', 'setDayMinutes', 'triggerHook', 'setWebhooks',
  'createBoard', 'updateBoard', 'deleteBoard', 'boardFromItems', 'boardToTasks', 'runBoard', 'boardRunAction', 'updateDayPlan', 'checkDayEntry', 'addRepeat', 'updateRepeat', 'removeRepeat', 'reorderRepeats', 'checkRepeat', 'autoSchedule', 'fitDayToLogged', 'createSubspace', 'boardsBySop', 'importBoard', 'requestBoardChange',
  'savePlugin', 'submitPlugin', 'deletePlugin', 'installPlugin', 'uninstallPlugin', 'setPlugin']);

/** Whether this agent's change waits for its owner. Without op: whether any change could (review or safe). */
export function needsReview(tasks: Tasks, actor: string | null, op?: string, args: unknown[] = []) {
  if (!isAgent(tasks, actor)) return false;
  const s = agentSettings(tasks, actor!);
  if (s.writePolicy === 'direct') return false;
  if (op === undefined) return true;
  if (s.allowOps.includes(op)) return false;
  return s.writePolicy === 'review' || opRisk(op, args) !== 'low';
}
const sopsOf = (i: Item | null | undefined) => i ? [...i.tags, String(i.fields.sop ?? '')].map(s => s.trim().toUpperCase()).filter(s => /^SOP-/.test(s)) : [];
/** The approved SOP an agent's change follows, if any. */
export function approvedSop(tasks: Tasks, agent: string, op: string, args: unknown[]): string | null {
  const allowed = new Set(agentSettings(tasks, agent).autoApprove);
  if (!allowed.size) return null;
  const item = (x: unknown) => { try { return typeof x === 'string' ? tasks.findItem(x) : null; } catch { return null; } };
  let found: string[] = [];
  if (op === 'updateItem' || op === 'deleteItem' || op === 'applyToChildren') { const i = item(args[0]); found = [...sopsOf(i), ...sopsOf(i?.parentId ? item(i.parentId) : null)]; }
  if (op === 'createItem') {
    const inp = (args[0] ?? {}) as {tags?: string[]; fields?: Record<string, unknown>; parentId?: string | null};
    found = [...(inp.tags ?? []), String(inp.fields?.sop ?? '')].map(s => s.trim().toUpperCase()).concat(sopsOf(inp.parentId ? item(inp.parentId) : null));
  }
  return found.find(s => allowed.has(s)) ?? null;
}
function describe(tasks: Tasks, op: string, args: unknown[]) {
  const ref = (x: unknown) => { try { const i = tasks.findItem(String(x)); return `${tasks.project(i.projectId).key}-${i.number} "${i.title}"`; } catch { return String(x); } };
  const a0 = args[0] as Record<string, unknown> | string | undefined;
  switch (op) {
    case 'createItem': return `Create "${(a0 as {title?: string})?.title ?? ''}"`;
    case 'updateItem': return `Change ${ref(a0)}: ${Object.keys((args[1] ?? {}) as object).join(', ')}`;
    case 'deleteItem': return `Delete ${ref(a0)}`;
    case 'quickAdd': return `Add "${(a0 as {text?: string})?.text ?? ''}"`;
    case 'routine': return `${String(args[1] ?? '')} routine ${String(a0 ?? '')}`;
    case 'importItems': return `Import ${Array.isArray(args[1]) ? args[1].length : 'some'} items`;
    case 'applyPlan': return `Reschedule ${Array.isArray(args[1]) ? args[1].length : 'some'} items`;
    case 'event.create': return `Schedule "${(a0 as {title?: string})?.title ?? ''}"`;
    case 'event.update': return `Change meeting ${String(a0)}`;
    case 'event.delete': return `Cancel meeting ${String(a0)}`;
    case 'suggestWork': return `Suggest "${(a0 as {title?: string})?.title ?? ref((a0 as {item?: string})?.item)}" for ${nameOf(tasks, (a0 as {forPerson?: string})?.forPerson ?? null)}`;
    case 'createBoard': return `Make whiteboard "${(a0 as {name?: string})?.name ?? 'Untitled board'}"`;
    case 'boardFromItems': return `Draw a whiteboard from ${(a0 as {tag?: string; routines?: boolean})?.tag ?? ((a0 as {routines?: boolean})?.routines ? 'routines' : 'items')}`;
    case 'updateBoard': case 'deleteBoard': case 'runBoard': case 'boardToTasks': {
      const name = (() => { try { return tasks.board(String(a0)).name; } catch { return String(a0); } })();
      return `${({updateBoard: 'Change', deleteBoard: 'Delete', runBoard: 'Run', boardToTasks: 'Create tasks from'} as Record<string, string>)[op]} whiteboard "${name}"`;
    }
    case 'checkDayEntry': return `${args[3] === false ? 'Uncheck' : 'Check off'} a line on the day plan for ${String(args[1] ?? '')}`;
    case 'boardRunAction': return `${String(args[1] ?? '')} a whiteboard run`;
    default: return op.replace(/([A-Z])/g, ' $1').toLowerCase();
  }
}
const itemOf = (tasks: Tasks, op: string, args: unknown[]) => {
  try {
    if (['updateItem', 'deleteItem', 'applyToChildren'].includes(op)) { const i = tasks.findItem(String(args[0])); return {itemId: i.id, projectId: i.projectId}; }
    const a0 = args[0] as {projectId?: string; parentId?: string} | undefined;
    if (a0?.projectId) return {itemId: null, projectId: a0.projectId};
    if (typeof args[0] === 'string' && op !== 'event.update' && op !== 'event.delete') return {itemId: null, projectId: tasks.project(args[0]).id};
  } catch { /* nothing to link */ }
  return {itemId: null, projectId: null};
};
export function propose(tasks: Tasks, agent: string, op: string, args: unknown[], reason = ''): {proposal: string; state: 'pending'; summary: string; note: string} {
  const owner = agentOwner(tasks, agent);
  const p: Proposal = {id: id(), agent, owner, op, args, summary: describe(tasks, op, args).slice(0, 300), reason: reason.slice(0, 2000), ...itemOf(tasks, op, args),
    created: now(), state: 'pending', decidedBy: null, decidedAt: null, note: null, result: null};
  tasks.db.prepare('insert into proposals (id, agent, owner, op, args, summary, reason, item_id, project_id, created) values (?,?,?,?,?,?,?,?,?,?)')
    .run(p.id, agent, owner, op, JSON.stringify(args), p.summary, p.reason, p.itemId, p.projectId, p.created);
  if (owner) tasks.notifyPublic(owner, agent, p.itemId, 'ai', `proposes: ${p.summary}. Review it in Approvals.`);
  tasks.emit({kind: 'proposals'});
  return {proposal: p.id, state: 'pending', summary: p.summary, note: `Held for ${nameOf(tasks, owner)} to approve. Check agent_inbox later for the decision.`};
}
const toProposal = (r: Record<string, unknown>): Proposal => ({id: r.id as string, agent: r.agent as string, owner: (r.owner as string) ?? null, op: r.op as string, args: JSON.parse(r.args as string),
  summary: r.summary as string, reason: r.reason as string, itemId: (r.item_id as string) ?? null, projectId: (r.project_id as string) ?? null, created: r.created as string,
  state: r.state as Proposal['state'], decidedBy: (r.decided_by as string) ?? null, decidedAt: (r.decided_at as string) ?? null, note: (r.note as string) ?? null, result: r.result ? JSON.parse(r.result as string) : null});
export function listProposals(tasks: Tasks, q: {owner?: string; agent?: string; state?: string; since?: string; itemId?: string} = {}) {
  const where: string[] = [], vals: string[] = [];
  if (q.owner) { where.push('owner = ?'); vals.push(q.owner); }
  if (q.agent) { where.push('agent = ?'); vals.push(q.agent); }
  if (q.state) { where.push('state = ?'); vals.push(q.state); }
  if (q.since) { where.push('coalesce(decided_at, created) > ?'); vals.push(q.since); }
  if (q.itemId) { where.push('item_id = ?'); vals.push(q.itemId); }
  return tasks.db.prepare(`select * from proposals ${where.length ? 'where ' + where.join(' and ') : ''} order by created desc limit 500`).all(...vals).map(toProposal);
}
export function getProposal(tasks: Tasks, pid: string) {
  const r = tasks.db.prepare('select * from proposals where id = ?').get(pid);
  if (!r) throw new NotFound('No such proposal');
  return toProposal(r);
}

/** Suggested work, applied on approval: the task (new or existing) goes to the person and the right agent, already accepted. */
/** Follow-up tasks an agent suggests with its report (submit_work follow_ups). Each waits for the owner on AI work,
 *  like suggest_work, in the same space as the task unless another is given; noted on the task. */
export function suggestFollowUps(tasks: Tasks, agent: string, itemId: string, list: {title: string; project?: string; forPerson?: string; reason?: string; estimate?: number; due?: string}[]) {
  if (!Array.isArray(list) || !list.length) return [];
  if (list.length > 20) throw new Invalid('Up to 20 follow-ups per report');
  const it = tasks.item(itemId), owner = agentOwner(tasks, agent);
  const key = `${tasks.project(it.projectId).key}-${it.number}`;
  const out = list.map(f => {
    if (!f || typeof f.title !== 'string' || !f.title.trim()) throw new Invalid('Each follow-up needs a title');
    const forPerson = f.forPerson ?? owner ?? it.assignees.find(a => !isAgent(tasks, a));
    if (!forPerson) throw new Invalid('Say who each follow-up is for');
    const reason = `Follow-up from ${key} (${it.title}): ${f.reason ?? ''}`.trim();
    const prop = propose(tasks, agent, 'suggestWork', [{title: f.title.trim().slice(0, 500), projectId: f.project ?? it.projectId, forPerson, reason, estimate: f.estimate, due: f.due, agent}], reason);
    // Kept with the task it came from, so its reviewer sees and decides the follow-ups next to the report.
    tasks.db.prepare('update proposals set item_id = ? where id = ?').run(itemId, prop.proposal);
    return prop;
  });
  tasks.logWork(itemId, agent, 'note', `Suggested ${out.length} follow-up task${out.length > 1 ? 's' : ''}: ${list.map(f => f.title).join('; ').slice(0, 1000)}. They wait in Approvals.`);
  return out;
}
export type Suggestion = {title?: string; item?: string; projectId?: string; forPerson: string; reason?: string; sop?: string; estimate?: number; due?: string; agent: string;
  /** Who does it, picked by the person approving: an agent's id, or 'none' for a person. Unset: the suggesting agent when the owner owns it. */
  doer?: string};
export function applySuggestion(tasks: Tasks, s: Suggestion, by: string) {
  if (s.doer && s.doer !== 'none' && !isAgent(tasks, s.doer)) throw new Invalid('Pick an AI agent, or none for a person');
  const agentFor = s.doer === 'none' ? null : s.doer ? s.doer
    : agentOwner(tasks, s.agent) === s.forPerson ? s.agent : agentsOf(tasks, s.forPerson).find(a => a.settings.watchAssignments)?.id ?? null;
  let item: Item;
  if (s.item) {
    item = tasks.findItem(s.item);
    item = tasks.updateItem(item.id, {assignees: [...new Set([...item.assignees, s.forPerson])]}, by);
  } else {
    if (!s.projectId || !s.title) throw new Invalid('A new suggestion needs a space and a title');
    item = tasks.createItem({projectId: s.projectId, title: s.title, body: s.reason ? `Suggested by ${nameOf(tasks, s.agent)}: ${s.reason}` : '', assignees: [s.forPerson],
      estimate: s.estimate ?? null, due: s.due ?? null, tags: s.sop ? [s.sop.toUpperCase()] : [], fields: {worker: agentFor ? 'either' : 'human'}}, by);
  }
  if (agentFor && (item.fields.worker ?? 'either') !== 'human') {
    claim(tasks, item.id, agentFor, s.reason ?? '');
    // Approved by a person, or by the owner's standing approval of the SOP it follows.
    decide(tasks, item.id, isAgent(tasks, by) ? agentOwner(tasks, agentFor) : by, true, isAgent(tasks, by) ? `Accepted under approved ${s.sop}` : 'Accepted with the suggestion');
  }
  return tasks.item(item.id);
}
function runSpecial(tasks: Tasks, op: string, args: unknown[], by: string) {
  if (op === 'event.create') return createEvent(tasks, args[0] as EventInput, by, {organizer: by});
  if (op === 'event.update') return updateEvent(tasks, String(args[0]), args[1] as EventInput, by, (args[2] ?? {}) as {scope?: 'all' | 'one'; occurrence?: string});
  if (op === 'event.delete') return deleteEvent(tasks, String(args[0]), by, (args[1] ?? {}) as {scope?: 'all' | 'one'; occurrence?: string});
  if (op === 'suggestWork') return applySuggestion(tasks, args[0] as Suggestion, by);
  return undefined;
}

/** The owner (or an admin) approves: the change is made now, by the approver on the agent's behalf. */
/** Pending suggestions from other agents for the same new task (same title in the same space). */
export function sameSuggestions(tasks: Tasks, p: Proposal) {
  const key = (x: Proposal) => { const a = (x.args[0] ?? {}) as Suggestion; return a.item ? null : `${a.projectId}|${String(a.title ?? '').trim().toLowerCase()}`; };
  const k = key(p);
  return k ? listProposals(tasks, {state: 'pending'}).filter(x => x.id !== p.id && x.op === 'suggestWork' && key(x) === k) : [];
}
export function decideProposal(tasks: Tasks, pid: string, decider: string | null, approve: boolean, opts: {note?: string; args?: unknown[]; doer?: string} = {}) {
  const p = getProposal(tasks, pid);
  if (p.state !== 'pending') throw new Invalid(`This proposal was already ${p.state}`);
  if (isAgent(tasks, decider)) throw new Invalid('Only a person approves an agent\'s proposal');
  if (decider && p.owner && decider !== p.owner && !isAdmin(tasks, decider)) throw new Invalid(`Only ${nameOf(tasks, p.owner)} or an admin decides this proposal`);
  const done = (state: Proposal['state'], result: unknown, note = opts.note ?? null) => {
    tasks.db.prepare('update proposals set state = ?, decided_by = ?, decided_at = ?, note = ?, result = ? where id = ?').run(state, decider, now(), note, JSON.stringify(result ?? null), pid);
    tasks.notifyPublic(p.agent, decider, p.itemId, 'ai', `${state === 'approved' ? 'approved' : state === 'rejected' ? 'rejected' : 'could not apply'}: ${p.summary}${note ? ` (${note})` : ''}`);
    tasks.emit({kind: 'proposals'});
    return {...getProposal(tasks, pid)};
  };
  if (!approve) return done('rejected', null);
  let args = opts.args ?? p.args;
  // A suggested task: the person approving picks which agent does it (or a person), whoever suggested it.
  if (p.op === 'suggestWork' && opts.doer) args = [{...(args[0] as Suggestion), doer: opts.doer}];
  const by = decider ?? p.owner ?? p.agent;
  // Run as the person approving, so rules meant for agents (like not marking work done) do not block an approved change.
  const swap = (list: unknown[]) => list.map(a => a === p.agent ? by : a);
  try {
    let result: unknown;
    if (p.op.startsWith('event.') || p.op === 'suggestWork') result = runSpecial(tasks, p.op, args, by);
    else {
      const fn = (tasks as unknown as Record<string, (...a: unknown[]) => unknown>)[p.op];
      if (typeof fn !== 'function') throw new Invalid(`Cannot apply ${p.op}`);
      result = fn.apply(tasks, swap(args));
    }
    if (p.itemId) { try { tasks.addComment(p.itemId, by, `Approved a change proposed by ${nameOf(tasks, p.agent)}: ${p.summary}`); } catch { /* item gone */ } }
    // Other agents that suggested the same new task: closed as duplicates, so it is made once.
    if (p.op === 'suggestWork' && !(args[0] as Suggestion).item) for (const d of sameSuggestions(tasks, p)) {
      tasks.db.prepare("update proposals set state = 'rejected', decided_by = ?, decided_at = ?, note = ? where id = ?").run(decider, now(), `Same task as ${nameOf(tasks, p.agent)}'s suggestion, approved`, d.id);
      tasks.notifyPublic(d.agent, decider, d.itemId, 'ai', `closed as a duplicate: ${d.summary}`);
    }
    return done('approved', result);
  } catch (e) {
    return done('failed', null, (e as Error).message);
  }
}

// ---- What an agent should look at ----

/** One call per run: new assignments for the owner, work it may take, work sent back, decided proposals. */
export function agentInbox(tasks: Tasks, agent: string, since?: string) {
  if (!isAgent(tasks, agent)) throw new Invalid('agent_inbox is for AI agents');
  const s = agentSettings(tasks, agent), owner = agentOwner(tasks, agent);
  const after = since ?? new Date(Date.now() - 86400000).toISOString();
  const inSpace = (pid: string) => !s.spaces || s.spaces.includes(pid);
  const key = (i: Item) => `${tasks.project(i.projectId).key}-${i.number}`;
  const brief = (i: Item) => ({id: i.id, key: key(i), title: i.title, due: i.due, priority: i.priority, worker: (i.fields.worker as string) ?? 'either', estimate: i.estimate, assignees: i.assignees});
  const notes = tasks.db.prepare('select * from notifications where person = ? and created > ? order by created').all(agent, after) as Record<string, unknown>[];
  const assigned = owner ? tasks.listItems({open: true}).filter(i => i.assignees.includes(owner) && inSpace(i.projectId) && i.updated > after && (i.fields.worker ?? 'either') !== 'human') : [];
  const queue = aiQueue(tasks, agent).filter(x => inSpace(x.item.projectId) && (s.workTypes === 'ai+either' || x.item.fields.worker === 'ai'));
  const mine = queue.filter(x => x.review?.agent === agent && ['claimed', 'accepted', 'changes', 'redo'].includes(x.review.state));
  return {
    now: now(), owner: owner ? {id: owner, name: nameOf(tasks, owner)} : null, settings: s,
    // Follow these every run: the workspace's rules for all agents, then the owner's rules for this agent.
    rules: {builtIn: baseRules(tasks), workspace: getWorkspace(tasks.db).aiRules, agent: s.instructions},
    openClaims: mine.length, canClaimMore: Math.max(0, s.maxClaims - mine.length),
    newForOwner: assigned.map(brief),
    available: queue.filter(x => !x.review || x.review.state === 'declined' || x.review.state === 'discarded').map(x => brief(x.item)),
    working: mine.filter(x => x.review!.state === 'accepted').map(x => brief(x.item)),
    // decision "changes": continue the same work. "redo": start over; get_feedback has the context and what to clean up first.
    sentBack: mine.filter(x => ['changes', 'redo'].includes(x.review!.state)).map(x => ({...brief(x.item), decision: x.review!.state, comment: x.review!.note ?? '', session: x.review!.session ?? null})),
    // What the agent still has to undo after a redo or a discard; confirm each with confirm_cleanup.
    cleanup: pendingCleanup(tasks, agent).flatMap(a => { try { return [{item: key(tasks.item(a.itemId)), artifact: a.id, kind: a.kind, ref: a.ref, url: a.url, undo: a.undo}]; } catch { return []; } }),
    waiting: mine.filter(x => x.review!.state === 'claimed').map(x => brief(x.item)),
    proposals: listProposals(tasks, {agent, since: after}).map(p => ({id: p.id, summary: p.summary, state: p.state, note: p.note})),
    notifications: notes.map(n => ({text: n.text, itemId: n.item_id, at: n.created, kind: n.kind})),
  };
}

/** When work is assigned to a person, their agents that watch assignments hear about it (and their webhook fires). */
export function startAgents(tasks: Tasks, opts: {post?: (url: string, body: unknown) => Promise<void>} = {}) {
  migrateAgents(tasks);
  tasks.onAssign(({person, actor, item}) => {
    if (isAgent(tasks, person) || (item.fields.worker ?? 'either') === 'human') return;
    const ref = `${tasks.project(item.projectId).key}-${item.number}`;
    for (const a of agentsOf(tasks, person)) {
      if (!a.settings.watchAssignments || a.id === actor || item.assignees.includes(a.id)) continue;
      if (a.settings.spaces && !a.settings.spaces.includes(item.projectId)) continue;
      tasks.notifyPublic(a.id, actor, item.id, 'assigned', `${nameOf(tasks, person)} has a new task ${ref}: ${item.title}. Check whether you can do it.`);
      if (a.settings.webhook && opts.post) void opts.post(a.settings.webhook, {event: 'assigned', person: {id: person, name: nameOf(tasks, person)}, agent: {id: a.id, name: a.name},
        item: {id: item.id, key: ref, title: item.title, due: item.due, worker: item.fields.worker ?? 'either'}, at: now()}).catch(e => console.error('Agent webhook failed', (e as Error).message));
    }
  });
}
