// One queue for everything waiting on a person: AI changes (proposals), AI claims, AI work to review, and signatures.
// Each entry says what it is in plain words (no AI call): a summary, what approving does (server/oprisk.ts), a risk
// level, the fields that change (before and after), and whether the item changed since the request was made.
// Deciding many at once keeps each one independent: one failure never stops the rest.
import type {Item} from '../src/types.ts';
import {PRIORITIES} from '../src/types.ts';
import type {Tasks} from './service.ts';
import {Invalid} from './errors.ts';
import {decideProposal, listProposals, sameSuggestions, type Proposal} from './agents.ts';
import {agentOwner, listLog, type Review} from './aiwork.ts';
import {listApprovals} from './approvals.ts';
import {explainOp, opRisk, type Risk} from './oprisk.ts';

export type QueueKind = 'change' | 'claim' | 'work' | 'signature';
export const QUEUE_KINDS: QueueKind[] = ['change', 'claim', 'work', 'signature'];
export type DiffRow = {field: string; before: string; after: string};
export type QueueEntry = {
  kind: QueueKind; id: string; itemId: string | null; itemKey: string | null; itemTitle: string | null; projectId: string | null;
  summary: string; explain: string; risk: Risk; op: string | null; agent: string | null; agentName: string | null; by: string | null; byName: string | null;
  created: string; reason: string; diff: DiffRow[]; stale: boolean; duplicates: string[]; report: string | null; links: string[];
};
export type QueueQuery = {all?: boolean; kind?: QueueKind; agent?: string; risk?: Risk; projectId?: string};

const MEANING: Record<string, string> = {approved: 'Approval', reviewed: 'Review', verified: 'Verification', authored: 'Author signature'};
const isKind = (tasks: Tasks, pid: string | null, kind: string) => !!pid && (tasks.db.prepare('select kind from people where id = ?').get(pid) as {kind?: string} | undefined)?.kind === kind;
const isAdmin = (tasks: Tasks, pid: string | null) => !!pid && !!(tasks.db.prepare('select admin from people where id = ?').get(pid) as {admin?: number} | undefined)?.admin;
const nameOf = (tasks: Tasks, pid: string | null) => pid ? (tasks.db.prepare('select name from people where id = ?').get(pid) as {name?: string} | undefined)?.name ?? 'someone' : null;
const itemSafe = (tasks: Tasks, iid: string | null): Item | null => { if (!iid) return null; try { return tasks.item(iid); } catch { return null; } };
const keyOf = (tasks: Tasks, i: Item | null) => { if (!i) return null; try { return `${tasks.project(i.projectId).key}-${i.number}`; } catch { return null; } };

/** A value as a person reads it: status names, people names, priority labels, short lists. */
function show(tasks: Tasks, i: Item | null, field: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '(empty)';
  if (field === 'status' && i) { try { return tasks.project(i.projectId).statuses.find(s => s.id === v)?.name ?? String(v); } catch { return String(v); } }
  if (field === 'assignees' && Array.isArray(v)) return v.length ? v.map(p => nameOf(tasks, String(p)) ?? String(p)).join(', ') : '(nobody)';
  if (field === 'priority') return PRIORITIES[Number(v)] ?? String(v);
  if (field === 'estimate') return `${v} h`;
  if (field === 'projectId') { try { return tasks.project(String(v)).name; } catch { return String(v); } }
  if (field === 'sprintId') { try { return (tasks.db.prepare('select name from sprints where id = ?').get(String(v)) as {name?: string} | undefined)?.name ?? String(v); } catch { return String(v); } }
  if (field === 'body') { const s = String(v); return s.length > 160 ? `${s.slice(0, 160)}...` : s; }
  if (Array.isArray(v)) return v.length ? v.map(String).join(', ') : '(none)';
  if (typeof v === 'object') return JSON.stringify(v).slice(0, 160);
  return String(v);
}
const LABEL: Record<string, string> = {status: 'Status', priority: 'Priority', due: 'Due', start: 'Start', estimate: 'Estimate', tags: 'Tags', assignees: 'Assignees',
  sprintId: 'Sprint', title: 'Title', body: 'Notes', type: 'Level', projectId: 'Space', parentId: 'Parent', worker: 'Who does it'};

/** The fields a change touches, before and after. */
export function diffOf(tasks: Tasks, p: Proposal): DiffRow[] {
  if (p.op === 'updateItem') {
    const i = itemSafe(tasks, String(p.args[0])), patch = (p.args[1] ?? {}) as Record<string, unknown>;
    const rows: DiffRow[] = [];
    for (const [k, after] of Object.entries(patch)) {
      if (k === 'actor') continue;
      if (k === 'fields' && after && typeof after === 'object') {
        for (const [fk, fv] of Object.entries(after as Record<string, unknown>)) rows.push({field: fk === 'worker' ? LABEL.worker : fk, before: show(tasks, i, fk, i?.fields[fk]), after: show(tasks, i, fk, fv)});
        continue;
      }
      rows.push({field: LABEL[k] ?? k, before: show(tasks, i, k, i ? (i as unknown as Record<string, unknown>)[k] : undefined), after: show(tasks, i, k, after)});
    }
    return rows;
  }
  if (p.op === 'createItem' || p.op === 'suggestWork') {
    const a = (p.args[0] ?? {}) as Record<string, unknown>;
    const rows: DiffRow[] = [];
    for (const k of ['title', 'projectId', 'assignees', 'forPerson', 'due', 'estimate', 'priority']) if (a[k] !== undefined && a[k] !== null && a[k] !== '')
      rows.push({field: k === 'forPerson' ? 'For' : LABEL[k] ?? k, before: '(new)', after: k === 'forPerson' ? nameOf(tasks, String(a[k])) ?? String(a[k]) : show(tasks, null, k, a[k])});
    return rows;
  }
  if (p.op === 'deleteItem' || p.op === 'archiveItem') { const i = itemSafe(tasks, String(p.args[0])); return i ? [{field: 'Task', before: i.title, after: p.op === 'deleteItem' ? '(deleted)' : '(archived)'}] : []; }
  return [];
}

/** Who reviews AI work on an item: the agent's owner, a person assigned to it, or (with all) an admin. */
const mine = (tasks: Tasks, me: string, i: Item, agent: string | null | undefined, all: boolean) =>
  all || agentOwner(tasks, agent ?? null) === me || (i.assignees.includes(me) && !isKind(tasks, me, 'ai'));

export function approvalQueue(tasks: Tasks, me: string, q: QueueQuery = {}): QueueEntry[] {
  const all = !!q.all && isAdmin(tasks, me);
  const out: QueueEntry[] = [];
  const base = (i: Item | null) => ({itemId: i?.id ?? null, itemKey: keyOf(tasks, i), itemTitle: i?.title ?? null, projectId: i?.projectId ?? null});
  for (const p of listProposals(tasks, {owner: all ? undefined : me, state: 'pending'})) {
    const i = itemSafe(tasks, p.itemId);
    out.push({kind: 'change', id: p.id, ...base(i), projectId: i?.projectId ?? p.projectId, summary: p.summary, explain: explainOp(p.op), risk: opRisk(p.op, p.args), op: p.op,
      agent: p.agent, agentName: nameOf(tasks, p.agent), by: p.agent, byName: nameOf(tasks, p.agent), created: p.created, reason: p.reason, diff: diffOf(tasks, p),
      stale: !!i && i.updated > p.created, duplicates: p.op === 'suggestWork' ? sameSuggestions(tasks, p).map(x => x.id) : [], report: null, links: []});
  }
  for (const i of tasks.listItems({open: true})) {
    const r = i.fields.review as Review | undefined;
    if (!r || (r.state !== 'claimed' && r.state !== 'submitted') || !mine(tasks, me, i, r.agent, all)) continue;
    const agentName = nameOf(tasks, r.agent ?? null);
    if (r.state === 'claimed') {
      out.push({kind: 'claim', id: i.id, ...base(i), summary: `${agentName} asks to take "${i.title}"`, explain: `${agentName} is assigned and starts the work. Decline: it stays free.`,
        risk: 'low', op: null, agent: r.agent ?? null, agentName, by: r.agent ?? null, byName: agentName, created: r.at, reason: r.note ?? '', diff: [], stale: false, duplicates: [], report: null, links: []});
    } else {
      const log = listLog(tasks, i.id);
      const report = log.filter(e => e.kind === 'result').at(-1)?.text ?? null;
      const links = [...new Set(log.filter(e => e.url && e.at >= (r.started ?? '')).map(e => e.url!))].slice(0, 20);
      out.push({kind: 'work', id: i.id, ...base(i), summary: `${agentName} handed in "${i.title}"`, explain: 'Marks the work done and closes the task. Send back: the agent continues with your note.',
        risk: 'medium', op: null, agent: r.agent ?? null, agentName, by: r.agent ?? null, byName: agentName, created: r.at, reason: r.note ?? '', diff: [], stale: false, duplicates: [],
        report: report ? report.slice(0, 4000) : null, links});
    }
  }
  for (const a of listApprovals(tasks, {approver: me, pending: true})) {
    const i = itemSafe(tasks, a.itemId);
    if (!i) continue;
    const by = nameOf(tasks, a.requestedBy);
    out.push({kind: 'signature', id: a.id, ...base(i), summary: `${MEANING[a.meaning] ?? 'Signature'} of "${i.title}"${by ? ` asked by ${by}` : ''}`,
      explain: 'Signs with your name and the time. Your password may be asked.', risk: 'high', op: null, agent: null, agentName: null, by: a.requestedBy, byName: by,
      created: a.created, reason: a.note, diff: [], stale: false, duplicates: [], report: null, links: []});
  }
  return out.filter(e => (!q.kind || e.kind === q.kind) && (!q.agent || e.agent === q.agent) && (!q.risk || e.risk === q.risk) && (!q.projectId || e.projectId === q.projectId))
    .sort((a, b) => a.created.localeCompare(b.created));
}

export type DecideEntry = {kind: QueueKind; id: string};
/** Decide many at once. approve false: reject a change, decline a claim, send work back (note goes to the agent).
 *  Signatures are signed in the sign dialog, so they come back in failed. canEdit guards each item's space. */
export function decideApprovals(tasks: Tasks, me: string | null, entries: DecideEntry[], approve: boolean, note = '', canEdit: (projectId: string) => boolean = () => true) {
  if (isKind(tasks, me, 'ai')) throw new Invalid('AI agents cannot approve. A person decides in Approvals.');
  if (!Array.isArray(entries) || !entries.length) throw new Invalid('Pick at least one entry');
  if (entries.length > 200) throw new Invalid('Up to 200 at a time');
  const done: (DecideEntry & {state: string})[] = [], failed: (DecideEntry & {error: string})[] = [];
  for (const e of entries) {
    try {
      if (!e || !QUEUE_KINDS.includes(e.kind) || typeof e.id !== 'string') throw new Invalid('Each entry needs a kind and an id');
      if (e.kind === 'signature') throw new Invalid('Sign in the dialog (signatures need your confirmation)');
      if (e.kind === 'change') {
        const p = listProposals(tasks, {}).find(x => x.id === e.id);
        const pid = p?.itemId ? itemSafe(tasks, p.itemId)?.projectId : p?.projectId;
        if (pid && !canEdit(pid)) throw new Invalid('You cannot edit that space');
        const r = decideProposal(tasks, e.id, me, approve, {note: note || undefined});
        if (r.state === 'failed') throw new Invalid(`Could not apply: ${r.note ?? 'unknown error'}`);
        done.push({...e, state: r.state});
        continue;
      }
      const i = tasks.item(e.id);
      if (!canEdit(i.projectId)) throw new Invalid('You cannot edit that space');
      if (e.kind === 'claim') { tasks.decideClaim(i.id, me, approve, note); done.push({...e, state: approve ? 'accepted' : 'declined'}); }
      else {
        if (!approve && !note.trim()) throw new Invalid('Say what to change when sending work back');
        tasks.reviewWork(i.id, me, approve ? 'approve' : 'changes', note);
        done.push({...e, state: approve ? 'approved' : 'changes'});
      }
    } catch (err) { failed.push({...e, error: err instanceof Error ? err.message : String(err)}); }
  }
  return {done, failed};
}

export type RecentEntry = {kind: 'change' | 'claim' | 'work'; id: string; itemId: string | null; itemKey: string | null; summary: string; state: string; decidedBy: string | null; decidedByName: string | null; at: string; note: string | null; agentName: string | null};
/** What was decided in the last 7 days (changes, claims and work), newest first. */
export function recentDecisions(tasks: Tasks, me: string, all = false): RecentEntry[] {
  const admin = all && isAdmin(tasks, me);
  const since = new Date(Date.now() - 7 * 86400_000).toISOString();
  const out: RecentEntry[] = listProposals(tasks, {owner: admin ? undefined : me, since}).filter(p => p.state !== 'pending').map(p => {
    const i = itemSafe(tasks, p.itemId);
    return {kind: 'change' as const, id: p.id, itemId: i?.id ?? null, itemKey: keyOf(tasks, i), summary: p.summary, state: p.state, decidedBy: p.decidedBy, decidedByName: nameOf(tasks, p.decidedBy), at: p.decidedAt ?? p.created, note: p.note, agentName: nameOf(tasks, p.agent)};
  });
  for (const i of tasks.listItems({})) {
    const r = i.fields.review as Review | undefined;
    if (!r || r.at < since || !['accepted', 'declined', 'approved', 'changes', 'redo', 'discarded'].includes(r.state) || isKind(tasks, r.by ?? null, 'ai')) continue;
    if (!mine(tasks, me, i, r.agent, admin)) continue;
    out.push({kind: ['accepted', 'declined'].includes(r.state) ? 'claim' : 'work', id: i.id, itemId: i.id, itemKey: keyOf(tasks, i), summary: i.title, state: r.state, decidedBy: r.by ?? null,
      decidedByName: nameOf(tasks, r.by ?? null), at: r.at, note: r.note ?? null, agentName: nameOf(tasks, r.agent ?? null)});
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 100);
}
