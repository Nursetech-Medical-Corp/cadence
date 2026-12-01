// One Approvals page: everything waiting on you (AI changes, AI claims, AI work to review, signatures) in one list.
// Each row says what it is and what approving does in plain words (server/approvalqueue.ts, no AI call). Select many
// and approve or reject at once; keys j/k, x, a, r, o. Signatures open the sign dialog.
import {useEffect, useMemo, useRef, useState} from 'react';
import {Check, ChevronDown, ChevronRight, FileSignature, Keyboard, ShieldCheck, ThumbsDown, ThumbsUp, TriangleAlert} from 'lucide-react';
import {api, type Store} from './store.ts';
import {Avatar, Popover} from './components.tsx';
import {uiConfirm} from './dialogs.tsx';
import {SignDialog, SignSetting, type Approval} from './Approvals.tsx';

type Kind = 'change' | 'claim' | 'work' | 'signature';
type Risk = 'low' | 'medium' | 'high';
export type QueueEntry = {kind: Kind; id: string; itemId: string | null; itemKey: string | null; itemTitle: string | null; projectId: string | null; summary: string; explain: string;
  risk: Risk; op: string | null; agent: string | null; agentName: string | null; by: string | null; byName: string | null; created: string; reason: string;
  diff: {field: string; before: string; after: string}[]; stale: boolean; duplicates: string[]; report: string | null; links: string[]};
type Recent = {kind: 'change' | 'claim' | 'work'; id: string; itemId: string | null; itemKey: string | null; summary: string; state: string; decidedByName: string | null; at: string; note: string | null; agentName: string | null};

const KINDS: [Kind | 'all', string][] = [['all', 'All'], ['change', 'AI changes'], ['claim', 'Claims'], ['work', 'Work to review'], ['signature', 'Signatures']];
const KIND_CHIP: Record<Kind, string> = {change: 'AI change', claim: 'Claim', work: 'Work', signature: 'Signature'};
const RISK: Record<Risk, string> = {low: 'Low risk', medium: 'Check it', high: 'High risk'};
const RISK_ORDER: Record<Risk, number> = {high: 0, medium: 1, low: 2};
const STATE: Record<string, string> = {approved: 'Approved', rejected: 'Rejected', failed: 'Could not apply', accepted: 'Claim accepted', declined: 'Claim declined', changes: 'Sent back', redo: 'Redo', discarded: 'Discarded'};
/** Kinds of change, as a person says them, for "Always allow". */
const OP_WORDS: Record<string, string> = {updateItem: 'task changes', createItem: 'new tasks', quickAdd: 'new tasks', deleteItem: 'deleting tasks', archiveItem: 'archiving tasks',
  suggestWork: 'suggested tasks', applyPlan: 'rescheduling', 'event.create': 'new meetings', 'event.update': 'meeting changes', 'event.delete': 'cancelling meetings', updateDayPlan: 'day plan changes'};
const opWords = (op: string) => OP_WORDS[op] ?? op.replace(/([A-Z.])/g, ' $1').replace('.', '').toLowerCase().trim();
const keyOf = (e: {kind: string; id: string}) => `${e.kind}:${e.id}`;
const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};


export function ApprovalsHub({store, me, open}: {store: Store; me: string; open: (id: string) => void}) {
  const admin = store.settings.admin;
  const [all, setAll] = useState(false);
  const [list, setList] = useState<QueueEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [recent, setRecent] = useState<Recent[]>([]);
  const [asked, setAsked] = useState<Approval[]>([]);
  const [kind, setKind] = useState<Kind | 'all'>('all');
  const [agent, setAgent] = useState('');
  const [space, setSpace] = useState('');
  const [risk, setRisk] = useState<Risk | ''>('');
  const [sort, setSort] = useState<'oldest' | 'risk'>('oldest');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [cursor, setCursor] = useState(0);
  const [openRows, setOpenRows] = useState<Set<string>>(new Set());
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [help, setHelp] = useState(false);
  const [signing, setSigning] = useState<{list: Approval[]; decision: 'approved' | 'changes'} | null>(null);
  const noteRef = useRef<HTMLInputElement>(null);

  const reload = () => {
    api<QueueEntry[]>(`/approvals/queue${all ? '?all=1' : ''}`).then(l => { setList(l); setLoaded(true); }).catch(e => { store.fail(e); setLoaded(true); });
    api<Recent[]>(`/approvals/recent${all ? '?all=1' : ''}`).then(setRecent).catch(() => {});
    api<Approval[]>('/approvals').then(l => setAsked(l.filter(a => a.requestedBy === me && a.decision === 'pending'))).catch(() => {});
  };
  useEffect(reload, [store.tick, me, all]);

  const shown = useMemo(() => list
    .filter(e => (kind === 'all' || e.kind === kind) && (!agent || e.agent === agent) && (!space || e.projectId === space) && (!risk || e.risk === risk))
    .sort((a, b) => sort === 'risk' ? RISK_ORDER[a.risk] - RISK_ORDER[b.risk] || a.created.localeCompare(b.created) : a.created.localeCompare(b.created)),
  [list, kind, agent, space, risk, sort]);
  const count = (k: Kind | 'all') => k === 'all' ? list.length : list.filter(e => e.kind === k).length;
  const agents = [...new Map(list.filter(e => e.agent).map(e => [e.agent!, e.agentName ?? 'Agent'])).entries()];
  const spaces = [...new Set(list.map(e => e.projectId).filter((x): x is string => !!x))].map(id => store.projects.find(p => p.id === id)).filter(Boolean);
  const picked = shown.filter(e => sel.has(keyOf(e)));
  const onlyWork = picked.length > 0 && picked.every(e => e.kind === 'work');
  useEffect(() => { setCursor(c => Math.min(c, Math.max(0, shown.length - 1))); }, [shown.length]);

  const toggle = (e: QueueEntry) => setSel(p => { const n = new Set(p); const k = keyOf(e); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const flip = (e: QueueEntry) => setOpenRows(p => { const n = new Set(p); const k = keyOf(e); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  /** Decide entries. Signatures open the sign dialog; the rest go to the server in one call. */
  const decide = async (entries: QueueEntry[], approve: boolean) => {
    if (!entries.length || busy) return;
    const sigs = entries.filter(e => e.kind === 'signature'), rest = entries.filter(e => e.kind !== 'signature');
    if (sigs.length) {
      const full = await api<Approval[]>('/approvals?mine=1&pending=true').catch(() => [] as Approval[]);
      const chosen = full.filter(a => sigs.some(s => s.id === a.id));
      if (chosen.length) setSigning({list: chosen, decision: approve ? 'approved' : 'changes'});
    }
    if (!rest.length) return;
    if (!approve && rest.some(e => e.kind === 'work') && !note.trim()) {
      setErrors(p => ({...p, ...Object.fromEntries(rest.filter(e => e.kind === 'work').map(e => [keyOf(e), 'Write a note first: what should the agent change?']))}));
      noteRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const r = await api<{done: {kind: Kind; id: string; state: string}[]; failed: {kind: Kind; id: string; error: string}[]}>('/approvals/decide-many',
        {method: 'POST', body: {entries: rest.map(e => ({kind: e.kind, id: e.id})), approve, note: note.trim() || undefined}});
      const verb = approve ? 'Approved' : 'Rejected or sent back';
      store.flash(`${verb} ${r.done.length}${r.failed.length ? `. ${r.failed.length} not: ${r.failed[0].error}` : ''}`);
      setErrors(p => { const n = {...p}; for (const d of r.done) delete n[keyOf(d)]; for (const f of r.failed) n[keyOf(f)] = f.error; return n; });
      setSel(p => { const n = new Set(p); for (const d of r.done) n.delete(keyOf(d)); return n; });
      if (r.done.length) setNote('');
    } catch (e) { store.fail(e); }
    setBusy(false);
    reload();
  };

  const alwaysAllow = async (e: QueueEntry) => {
    if (!e.agent || !e.op) return;
    if (!(await uiConfirm(`Always allow ${opWords(e.op)} from ${e.agentName ?? 'this agent'}? They will apply without asking. This one is approved now. Change it later in Settings, AI.`))) return;
    try {
      const agents = await api<{id: string; settings: {allowOps?: string[]}}[]>('/agents');
      const cur = agents.find(a => a.id === e.agent)?.settings.allowOps ?? [];
      await api(`/agents/${e.agent}`, {method: 'PATCH', body: {allowOps: [...new Set([...cur, e.op])]}});
      await decide([e], true);
    } catch (err) { store.fail(err); }
  };

  // Keys: j/k move, x select, Enter expand, a approve, r reject, o open, Shift+A approve selected.
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable=true], .popover, .dlg') || ev.ctrlKey || ev.metaKey || ev.altKey || signing) return;
      const cur = shown[cursor];
      const k = ev.key;
      if (k === 'j' || k === 'ArrowDown') { setCursor(c => Math.min(shown.length - 1, c + 1)); ev.preventDefault(); }
      else if (k === 'k' || k === 'ArrowUp') { setCursor(c => Math.max(0, c - 1)); ev.preventDefault(); }
      else if (k === 'x' && cur) toggle(cur);
      else if (k === 'Enter' && cur) flip(cur);
      else if (k === 'A' && picked.length) void decide(picked, true);
      else if (k === 'a' && cur) void decide([cur], true);
      else if (k === 'r' && cur) void decide([cur], false);
      else if (k === 'o' && cur?.itemId) open(cur.itemId);
      else if (k === '?') setHelp(h => !h);
      else return;
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });
  useEffect(() => { document.querySelector('.aq-row.cur')?.scrollIntoView({block: 'nearest'}); }, [cursor]);

  const rail = (label: string, on: boolean, onClick: () => void, n?: number) =>
    <button key={label} className={'aq-rail-btn' + (on ? ' on' : '')} onClick={onClick}><span className="grow">{label}</span>{n !== undefined && <span className="muted">{n}</span>}</button>;

  return (
    <div className="page aq-page" style={{maxWidth: 'none'}}>
      <h1><ShieldCheck size={20} /> Approvals</h1>
      <p className="muted small">Everything waiting on you: changes your AIs asked to make, tasks they asked to take, work they handed in, and signatures. Nothing here happens until you decide.</p>
      {signing && <SignDialog store={store} list={signing.list} decision={signing.decision} close={() => setSigning(null)} done={() => { setSel(new Set()); reload(); }} />}
      <div className="aq-layout">
        <aside className="aq-rail" aria-label="Filter approvals">
          {KINDS.map(([k, label]) => rail(label, kind === k, () => setKind(k), count(k)))}
          {agents.length > 0 && <><div className="aq-rail-head">Agent</div>{rail('Any agent', !agent, () => setAgent(''))}{agents.map(([id, name]) => rail(name, agent === id, () => setAgent(id), list.filter(e => e.agent === id).length))}</>}
          {spaces.length > 1 && <><div className="aq-rail-head">Space</div>{rail('Any space', !space, () => setSpace(''))}{spaces.map(p => rail(p!.name, space === p!.id, () => setSpace(p!.id), list.filter(e => e.projectId === p!.id).length))}</>}
          <div className="aq-rail-head">Risk</div>
          {rail('Any risk', !risk, () => setRisk(''))}
          {(['high', 'medium', 'low'] as Risk[]).map(r => rail(RISK[r], risk === r, () => setRisk(r), list.filter(e => e.risk === r).length))}
          {admin && <label className="small aq-all"><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} /> Every agent (admin)</label>}
        </aside>
        <section className="aq-main">
          <div className="aq-bar">
            <input type="checkbox" aria-label="Select all shown" checked={shown.length > 0 && picked.length === shown.length} onChange={e => setSel(e.target.checked ? new Set(shown.map(keyOf)) : new Set())} />
            <span className="small muted">{picked.length ? `${picked.length} selected` : `${shown.length} waiting`}</span>
            <input ref={noteRef} className="plain-input aq-note" placeholder="Note for the agent (optional; needed to send work back)" value={note} onChange={e => setNote(e.target.value)} />
            <button className="btn primary small" disabled={!picked.length || busy} onClick={() => decide(picked, true)}><ThumbsUp size={12} /> Approve {picked.length || ''}</button>
            <button className="btn small" disabled={!picked.length || busy} onClick={() => decide(picked, false)}><ThumbsDown size={12} /> {onlyWork ? 'Send back' : 'Reject'} {picked.length || ''}</button>
            <select className="plain-select" value={sort} onChange={e => setSort(e.target.value as 'oldest' | 'risk')} aria-label="Sort"><option value="oldest">Oldest first</option><option value="risk">Highest risk first</option></select>
            <span className="picker"><button className="btn ghost small" title="Keyboard shortcuts (?)" onClick={() => setHelp(h => !h)}><Keyboard size={13} /> ?</button>
              <Popover open={help} onClose={() => setHelp(false)} className="wide">
                <div className="pop-label">Keys</div>
                <div className="small aq-keys"><kbd>j</kbd> <kbd>k</kbd> move · <kbd>x</kbd> select · <kbd>Enter</kbd> details · <kbd>a</kbd> approve · <kbd>r</kbd> reject · <kbd>o</kbd> open the task · <kbd>Shift</kbd>+<kbd>A</kbd> approve selected</div>
              </Popover></span>
          </div>
          {shown.map((e, n) => {
            const k = keyOf(e), expanded = openRows.has(k);
            const who = e.agent ? store.people.find(p => p.id === e.agent) : e.by ? store.people.find(p => p.id === e.by) : undefined;
            return <div key={k} className={'aq-row' + (n === cursor ? ' cur' : '') + (sel.has(k) ? ' sel' : '')} onClick={() => setCursor(n)} data-kind={e.kind}>
              <div className="aq-line">
                <input type="checkbox" aria-label="Select" checked={sel.has(k)} onChange={() => toggle(e)} onClick={ev => ev.stopPropagation()} />
                <button className="icon" aria-label={expanded ? 'Hide details' : 'Show details'} onClick={ev => { ev.stopPropagation(); flip(e); }}>{expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>
                <span className={'tag aq-kind k-' + e.kind}>{KIND_CHIP[e.kind]}</span>
                <span className={'tag aq-risk r-' + e.risk} title="How much could go wrong">{e.risk === 'high' ? <TriangleAlert size={11} /> : e.risk === 'low' ? <Check size={11} /> : null}{RISK[e.risk]}</span>
                {who && <Avatar person={who} size={18} />}<span className="small muted aq-who">{e.agentName ?? e.byName ?? ''}</span>
                <span className="grow aq-sum" onClick={ev => { ev.stopPropagation(); flip(e); }}>{e.summary}</span>
                {e.stale && <span className="tag aq-stale" title="The task changed after this was asked. Check the details."><TriangleAlert size={11} /> Changed since asked</span>}
                {e.itemKey && e.itemId && <button className="link small" onClick={ev => { ev.stopPropagation(); open(e.itemId!); }}>{e.itemKey}</button>}
                <span className="small muted" title={new Date(e.created).toLocaleString()}>{ago(e.created)}</span>
                <span className="aq-actions" onClick={ev => ev.stopPropagation()}>
                  <button className="btn primary small" disabled={busy} onClick={() => decide([e], true)}>{e.kind === 'signature' ? <><FileSignature size={12} /> Sign</> : <><ThumbsUp size={12} /> Approve</>}</button>
                  <button className="btn small" disabled={busy} onClick={() => decide([e], false)}>{e.kind === 'work' ? 'Send back' : e.kind === 'claim' ? 'Decline' : e.kind === 'signature' ? 'Changes' : 'Reject'}</button>
                </span>
              </div>
              <div className="small aq-explain"><b>If you approve:</b> {e.explain}</div>
              {e.duplicates.length > 0 && <div className="small aq-explain"><span className="tag">Suggested {e.duplicates.length + 1} times</span> Approving one makes the task once and closes the others.</div>}
              {errors[k] && <div className="small aq-error">{errors[k]}</div>}
              {expanded && <div className="aq-detail">
                {e.itemTitle && <div className="small"><b>Task:</b> {e.itemKey} {e.itemTitle}</div>}
                {e.reason && <div className="small"><b>Why:</b> {e.reason}</div>}
                {e.diff.length > 0 && <table className="aq-diff"><thead><tr><th>Field</th><th>Now</th><th>After</th></tr></thead>
                  <tbody>{e.diff.map((d, i) => <tr key={i}><td>{d.field}</td><td className="before">{d.before}</td><td className="after">{d.after}</td></tr>)}</tbody></table>}
                {e.report && <div className="small"><b>Report:</b><pre className="aq-report">{e.report}</pre></div>}
                {e.links.length > 0 && <div className="small"><b>Links:</b> {e.links.map(l => <a key={l} className="link" href={l} target="_blank" rel="noreferrer">{l.replace(/^https?:\/\//, '').slice(0, 60)}</a>)}</div>}
                {e.kind === 'change' && e.op && e.agent && <button className="btn ghost small" onClick={() => alwaysAllow(e)}>Always allow {opWords(e.op)} from {e.agentName}</button>}
                {e.itemId && <button className="btn ghost small" onClick={() => open(e.itemId!)}>Open the task</button>}
              </div>}
            </div>;
          })}
          {loaded && !shown.length && <div className="aq-empty">
            <ShieldCheck size={28} />
            <b>{list.length ? 'Nothing matches these filters.' : 'Nothing waiting.'}</b>
            <span className="muted small">{list.length ? 'Pick All on the left.' : <>Your AIs' requests show up here. <a className="link" href="#/settings/ai">Set up an AI</a></>}</span>
          </div>}
          {asked.length > 0 && <details className="aq-recent"><summary>You asked others <span className="muted">{asked.length}</span></summary>
            {asked.map(a => { const it = store.items.get(a.itemId); return <div key={a.id} className="small aq-recent-row"><span className="grow">{it ? it.title : a.itemId}</span><span className="muted">waiting on {store.people.find(p => p.id === a.approver)?.name ?? 'someone'}</span>{it && <button className="link small" onClick={() => open(it.id)}>Open</button>}</div>; })}
          </details>}
          <details className="aq-recent"><summary>Recently decided <span className="muted">{recent.length}</span></summary>
            {recent.map(r => <div key={r.kind + r.id + r.at} className="small aq-recent-row">
              <span className={'tag ' + (['approved', 'accepted'].includes(r.state) ? 'good' : '')}>{STATE[r.state] ?? r.state}</span>
              <span className="grow">{r.summary}{r.agentName ? <span className="muted"> · {r.agentName}</span> : null}</span>
              <span className="muted">{r.decidedByName ?? ''} · {ago(r.at)} ago</span>
              {r.itemId && <button className="link small" onClick={() => open(r.itemId!)}>Open</button>}
            </div>)}
            <div className="small muted">To undo an approved change, open <a className="link" href="#/history">History</a> and revert it.</div>
          </details>
          {admin && <SignSetting store={store} />}
        </section>
      </div>
    </div>
  );
}
