// Human and AI work: the review dashboard, and the panel section for one item (who does it, review actions,
// work log with links, screenshots and files).
import {AddAIButton} from './AIAgents.tsx';
import {useEffect, useRef, useState} from 'react';
import {Bot, Check as CheckIcon, FileText, Link2, Paperclip, RotateCcw, ThumbsDown, ThumbsUp, Trash2, User, X, Eye} from 'lucide-react';
import type {Item} from './types.ts';
import {api, type Store} from './store.ts';
import {Elapsed} from './TimeTracker.tsx';
import {Avatar, Empty, itemKey} from './components.tsx';
import {MarkdownView} from './BlockEditor.tsx';
import {canQuickView, quickView} from './QuickView.tsx';
import {uiAlert, uiConfirm} from './dialogs.tsx';

type Review = {state: 'claimed' | 'accepted' | 'submitted' | 'changes' | 'redo' | 'approved' | 'declined' | 'discarded'; by: string | null; at: string; note?: string; agent?: string; session?: string; attempt?: number};
/** What the agent made. cleanup: pending (the agent must undo it), confirmed (it said it did), removed (Cadence removed it), null (kept). */
type Artifact = {id: string; attempt: number; kind: string; ref: string; url: string | null; undo: string | null; cleanup: null | 'pending' | 'confirmed' | 'removed'; note: string | null};
const CLEANUP = {pending: 'cleanup outstanding', confirmed: 'cleaned up', removed: 'removed'} as const;
type LogEntry = {id: string; itemId: string; actor: string | null; at: string; kind: string; text: string; url: string | null};
type FileRef = {id: string; name: string; mime: string; size: number; url: string};

export const reviewOf = (i: Item) => (i.fields.review ?? null) as Review | null;
const WORKER = [{v: 'human', label: 'Human', icon: User}, {v: 'either', label: 'Either', icon: null}, {v: 'ai', label: 'AI', icon: Bot}] as const;

export function WorkerToggle({item, store}: {item: Item; store: Store}) {
  const w = (item.fields.worker as string) ?? 'either';
  return <div className="seg">{WORKER.map(o => <button key={o.v} className={w === o.v ? 'on' : ''} onClick={() => store.updateItem(item.id, {fields: {...item.fields, worker: o.v}})}>{o.icon && <o.icon size={12} />} {o.label}</button>)}</div>;
}

const STATE_LABEL: Record<Review['state'], string> = {claimed: 'AI asked to take this', accepted: 'AI is working on it', submitted: 'Ready for your review', changes: 'Sent back to AI', redo: 'Redo: AI starts over', approved: 'Approved', declined: 'Claim declined', discarded: 'Work discarded'};

/** Small chip on cards and rows in any view: where AI work on this task stands. Click opens AI work.
 *  The AI work page is the approval dashboard; every other board shows the same task with this chip. */
export function AIStateChip({item}: {item: Item}) {
  const r = reviewOf(item);
  if (!r || ['approved', 'declined', 'discarded'].includes(r.state)) return null;
  const urgent = r.state === 'claimed' || r.state === 'submitted';
  return <a className={'ai-chip' + (urgent ? ' urgent' : '')} href="#/ai" title={`${STATE_LABEL[r.state]}. Open AI work to approve or send back.`} onClick={e => e.stopPropagation()}>
    <Bot size={11} /> {r.state === 'submitted' ? 'Review' : r.state === 'claimed' ? 'Claim' : r.state === 'accepted' ? 'AI working' : 'Sent back'}</a>;
}

/** Review actions, shared by the dashboard cards and the item panel. */
export function ReviewActions({item, store, compact}: {item: Item; store: Store; compact?: boolean}) {
  const r = reviewOf(item);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [keep, setKeep] = useState(false);
  const [arts, setArts] = useState<Artifact[]>([]);
  useEffect(() => { if (r) api<Artifact[]>(`/items/${item.id}/artifacts`).then(setArts).catch(() => setArts([])); }, [item.id, r?.state, r?.at, store.tick]);
  if (!r) return null;
  const go = async (path: string, body: object) => { setBusy(true); try { await api(path, {method: 'POST', body: {itemId: item.id, ...body}}); setComment(''); setDiscarding(false); } catch (e) { store.fail(e); } setBusy(false); };
  const agent = store.people.find(p => p.id === r.agent);
  const current = arts.filter(a => a.attempt === (r.attempt ?? 1) && !a.cleanup);
  const outside = current.filter(a => !a.url?.startsWith('/api/files/') && a.kind !== 'item');
  const owed = arts.filter(a => a.cleanup === 'pending').length;
  const inProgress = ['accepted', 'changes', 'redo'].includes(r.state);
  const needComment = comment.trim() ? '' : 'Write a comment for the agent first';
  return (
    <div className={'review-box state-' + r.state + (compact ? ' compact' : '')} onClick={e => e.stopPropagation()}>
      <div className="review-head"><Bot size={14} /> <b>{STATE_LABEL[r.state]}</b>{agent && <span className="muted small">by {agent.name}</span>}
        {r.session && (/^https?:\/\//.test(r.session)
          ? <a className="link small" href={r.session} target="_blank" rel="noreferrer" title="Where the agent worked"><Link2 size={11} /> Agent session</a>
          : <span className="muted small" title="Where the agent worked">Session {r.session.slice(0, 40)}</span>)}</div>
      {(r.state === 'redo' || r.state === 'changes' || r.state === 'discarded') && r.note && !compact && <div className="small">{r.note}</div>}
      {r.state === 'claimed' && <div className="review-actions">
        <button className="btn primary small" disabled={busy} onClick={() => go('/ai/decide', {accept: true})}><CheckIcon size={12} /> Accept and assign</button>
        <button className="btn small" disabled={busy} onClick={() => go('/ai/decide', {accept: false})}><X size={12} /> Decline</button>
      </div>}
      {r.state === 'submitted' && <>
        <textarea className="comment-box" style={{minHeight: compact ? 40 : 56}} placeholder="Comment for the agent (optional to approve, needed to send back or redo)" value={comment} onChange={e => setComment(e.target.value)}
          onFocus={() => { if (!store.running) store.startTimer(item.id, 'review'); }} />
        {store.running?.itemId === item.id && store.running.kind === 'review' && <div className="muted small">Reviewing for <Elapsed start={store.running.start} /></div>}
        <div className="review-actions">
          <button className="btn primary small" disabled={busy} onClick={() => go('/ai/review', {decision: 'approve', comment})}><ThumbsUp size={12} /> Approve</button>
          <button className="btn small" disabled={busy || !!needComment} title={needComment || 'The agent keeps its work and fixes what you ask'} onClick={() => go('/ai/review', {decision: 'changes', comment})}><ThumbsDown size={12} /> Send back</button>
          <button className="btn small" disabled={busy || !!needComment} title={needComment || 'The agent starts over from scratch. Its uploaded files are removed and it cleans up what it made elsewhere.'} onClick={() => go('/ai/review', {decision: 'redo', comment})}><RotateCcw size={12} /> Redo</button>
          <button className="btn small" disabled={busy} title="Reject this work and close the attempt" onClick={() => setDiscarding(true)}><Trash2 size={12} /> Discard</button>
        </div>
      </>}
      {inProgress && !compact && !discarding && <div className="review-actions"><button className="btn ghost small" disabled={busy} onClick={() => setDiscarding(true)}><Trash2 size={12} /> Discard this work</button></div>}
      {discarding && <div className="review-confirm small">
        <b>Discard this work?</b> The task goes back to where it was before {agent?.name ?? 'the agent'} took it. Cadence removes the files the agent uploaded ({current.filter(a => a.url?.startsWith('/api/files/')).length}),
        deletes the subitems it created ({current.filter(a => a.kind === 'item').length}) and undoes its changes to this item. {outside.length ? `${outside.length} thing${outside.length === 1 ? '' : 's'} outside Cadence (${outside.map(a => `${a.kind} ${a.ref}`).join(', ').slice(0, 200)}) will be listed for the agent to clean up.` : 'Nothing outside Cadence was registered.'}
        <div className="review-actions">
          <label><input type="checkbox" checked={keep} onChange={e => setKeep(e.target.checked)} /> Keep {agent?.name ?? 'the agent'} assigned</label>
          <button className="btn small" style={{color: 'var(--danger)'}} disabled={busy} onClick={() => go('/ai/review', {decision: 'discard', comment, keep})}><Trash2 size={12} /> Discard work</button>
          <button className="btn ghost small" onClick={() => setDiscarding(false)}>Cancel</button>
        </div>
      </div>}
      {compact ? owed > 0 && <div className="small" style={{color: 'var(--danger)'}}>{owed} cleanup{owed === 1 ? '' : 's'} outstanding</div>
        : arts.length > 0 && <div className="artifacts">
          <div className="small muted">What the agent made{owed ? `, ${owed} cleanup${owed === 1 ? '' : 's'} outstanding` : ''}</div>
          {arts.map(a => (
            <div key={a.id} className="set-item small" title={a.undo ?? ''}>
              <span className="tag">{a.kind}</span>
              {a.url && a.cleanup !== 'removed' ? <a className="link grow" href={a.url} target="_blank" rel="noreferrer">{a.ref}</a> : <span className="grow">{a.ref}</span>}
              {a.cleanup && <span className={'tag cleanup-' + a.cleanup}>{CLEANUP[a.cleanup]}</span>}
              {a.cleanup === 'pending' && <button className="btn ghost small" title="Mark it cleaned up yourself" onClick={() => go('/ai/cleanup', {artifact: a.id, note: 'Confirmed by the reviewer'})}>Done</button>}
            </div>
          ))}
        </div>}
    </div>
  );
}

/** Item panel section: who does it, review, files and the work log. */
export function WorkSection({item, store}: {item: Item; store: Store}) {
  const [log, setLog] = useState<LogEntry[]>([]);
  const [files, setFiles] = useState<FileRef[]>([]);
  const [link, setLink] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    api<LogEntry[]>(`/items/${item.id}/log`).then(setLog).catch(() => {});
    api<FileRef[]>(`/items/${item.id}/files`).then(setFiles).catch(() => {});
  }, [item.id, store.tick]);
  const upload = async (f: File) => {
    const data = await new Promise<string>(ok => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] ?? ''); r.readAsDataURL(f); });
    try { await api(`/items/${item.id}/files`, {method: 'POST', body: {name: f.name, mime: f.type, data}}); } catch (e) { store.fail(e); }
  };
  const person = (id: string | null) => store.people.find(p => p.id === id);
  return (
    <div onPaste={e => { const f = [...e.clipboardData.files][0]; if (f) { e.preventDefault(); upload(f); } }}
      onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); for (const f of e.dataTransfer.files) upload(f); }}>
      <h4><Bot size={13} /> Who does it <span style={{marginLeft: 'auto', textTransform: 'none', letterSpacing: 0}}><WorkerToggle item={item} store={store} /></span></h4>
      <ReviewActions item={item} store={store} />
      <Proposals store={store} open={id => { location.hash = `/open/${id}`; }} all={store.settings.admin} itemId={item.id} />
      <h4><Paperclip size={13} /> Files and links <span className="count">{files.length}</span></h4>
      <div className="files">
        {files.map(f => f.mime.startsWith('image/')
          ? <a key={f.id} href={f.url} onClick={e => { e.preventDefault(); quickView({url: f.url, name: f.name, mime: f.mime}); }} className="file-thumb" title={`${f.name}. Click for quick view`}><img src={f.url} alt={f.name} /></a>
          : <a key={f.id} href={f.url} onClick={e => { if (/pdf|text/.test(f.mime)) { e.preventDefault(); quickView({url: f.url, name: f.name, mime: f.mime}); } }} target="_blank" rel="noreferrer" className="file-chip" title="Click for quick view"><FileText size={13} /> {f.name}</a>)}
        <button className="file-add" onClick={() => input.current?.click()} title="Add files. You can also paste a screenshot or drop files here">+ Add</button>
        <input ref={input} type="file" hidden multiple accept="image/*,application/pdf,text/plain,text/csv,text/markdown,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp" onChange={e => { for (const f of e.target.files ?? []) upload(f); e.target.value = ''; }} />
      </div>
      <div className="time-row" style={{marginTop: 6}}>
        <input className="inline" placeholder="Paste a link to add it to the log" value={link} onChange={e => setLink(e.target.value)}
          onKeyDown={async e => { if (e.key === 'Enter' && /^https?:\/\//.test(link)) { try { await api('/ai/log', {method: 'POST', body: {itemId: item.id, kind: 'link', text: link, url: link}}); setLink(''); } catch (er) { store.fail(er); } } }} />
      </div>
      {log.length > 0 && <>
        <h4>Work log <span className="count">{log.length}</span></h4>
        <div className="worklog">
          {log.map(e => (
            <div key={e.id} className={'wl-entry k-' + e.kind}>
              <Avatar person={person(e.actor)} size={18} />
              <div className="grow">
                <div className="small"><b>{person(e.actor)?.name ?? 'System'}</b> <span className="muted">{e.kind === 'result' ? 'submitted' : e.kind === 'missed' ? 'could not do' : e.kind === 'cleanup' ? 'cleaned up' : e.kind} {new Date(e.at).toLocaleString()}</span></div>
                {e.kind === 'file' && e.url && /\.(png|jpe?g|gif|webp)$/i.test(e.text) ? <a href={e.url} onClick={ev => { ev.preventDefault(); quickView({url: e.url!, name: e.text}); }}><img className="wl-img" src={e.url} alt={e.text} /></a>
                  : e.kind === 'result' ? <div className="wl-text"><MarkdownView text={e.text} /></div> : <div className="wl-text">{e.text}</div>}
                {e.url && e.kind !== 'file' && <a className="link small" href={e.url} target="_blank" rel="noreferrer"><Link2 size={11} /> {e.url.replace(/^https?:\/\//, '').slice(0, 60)}</a>}
                {e.url && e.kind !== 'file' && canQuickView(e.url) && <button className="btn ghost small" onClick={() => quickView({url: e.url!})}><Eye size={11} /> Quick view</button>}
              </div>
            </div>
          ))}
        </div>
      </>}
    </div>
  );
}

/** Dashboard: everything moving between people and AI workers. */
type Proposal = {id: string; agent: string; owner: string | null; op: string; args: unknown[]; summary: string; reason: string; itemId: string | null; created: string; state: string; note: string | null};

/** Changes your agents want to make, held until you approve them. */
export function Proposals({store, open, all, itemId}: {store: Store; open: (id: string) => void; all: boolean; itemId?: string}) {
  const [list, setList] = useState<Proposal[]>([]);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState<Record<string, string>>({});
  const [doer, setDoer] = useState<Record<string, string>>({});
  const load = () => api<Proposal[]>(`/proposals?state=pending${all ? '&all=1' : ''}${itemId ? `&item=${itemId}` : ''}`).then(setList).catch(() => setList([]));
  useEffect(() => { load(); }, [store.tick, all, itemId]);
  if (!list.length) return null;
  const decide = async (p: Proposal, approve: boolean) => {
    setBusy(p.id);
    try { const r = await api<Proposal>(`/proposals/${p.id}/decide`, {method: 'POST', body: {approve, note: note[p.id], doer: doer[p.id] || undefined}}); if (r.state === 'failed') void uiAlert(`Could not apply: ${r.note}`); }
    catch (e) { store.fail(e); }
    setBusy(''); load();
  };
  return (
    <div className="proposals">
      {itemId ? <h4>Suggested by the agent <span className="count">{list.length}</span>
          {list.length > 1 && <button className="btn small" style={{marginLeft: 'auto', textTransform: 'none', letterSpacing: 0}} disabled={!!busy} onClick={async () => { for (const p of list) await decide(p, true); }}><ThumbsUp size={12} /> Approve all</button>}</h4>
        : <h3>Changes to approve <span className="muted">{list.length}</span></h3>}
      <p className="muted small">{itemId ? 'Follow-up tasks and changes from this work. Approving creates or changes them now, in your name; rejecting tells the agent no.' : 'Your agents asked to make these changes. Nothing happens until you approve. Approving makes the change now, in your name, and tells the agent.'}</p>
      {list.map(p => {
        const agent = store.people.find(x => x.id === p.agent);
        const sug = p.op === 'suggestWork' ? p.args[0] as {title?: string; item?: string; projectId?: string} : null;
        const same = sug && !sug.item ? list.filter(x => x.id !== p.id && x.op === 'suggestWork' && !(x.args[0] as {item?: string}).item
          && (x.args[0] as {projectId?: string}).projectId === sug.projectId && String((x.args[0] as {title?: string}).title ?? '').trim().toLowerCase() === String(sug.title ?? '').trim().toLowerCase()) : [];
        const agents = store.people.filter(x => x.kind === 'ai');
        return (
          <div key={p.id} className="proposal">
            <div className="proposal-head">{agent && <Avatar person={agent} size={18} />}<b>{agent?.name ?? 'Agent'}</b><span className="grow">{p.summary}</span>
              {p.itemId && store.items.has(p.itemId) && <button className="btn ghost small" onClick={() => open(p.itemId!)}>Open</button>}</div>
            {p.reason && <div className="small muted">{p.reason}</div>}
            {same.length > 0 && <div className="small"><span className="tag">Also suggested by {same.map(x => store.people.find(y => y.id === x.agent)?.name ?? 'an agent').join(', ')}</span> Approving one makes the task once and closes the others.</div>}
            {sug && agents.length > 0 && <label className="small proposal-doer">Who does it
              <select className="plain-select" value={doer[p.id] ?? ''} onChange={e => setDoer({...doer, [p.id]: e.target.value})}>
                <option value="">{agent?.name ?? 'The agent'} (suggested it)</option>
                {agents.filter(a => a.id !== p.agent).map(a => <option key={a.id} value={a.id}>{a.name} (AI)</option>)}
                <option value="none">A person, no agent</option>
              </select></label>}
            <details className="small"><summary>Details</summary><pre className="proposal-args">{JSON.stringify(p.args[1] ?? p.args[0], null, 1).slice(0, 2000)}</pre></details>
            <div className="review-actions">
              <input className="plain-select" style={{flex: 1}} placeholder="Note for the agent (optional)" value={note[p.id] ?? ''} onChange={e => setNote({...note, [p.id]: e.target.value})} />
              <button className="btn primary small" disabled={busy === p.id} onClick={() => decide(p, true)}><ThumbsUp size={12} /> Approve</button>
              <button className="btn small" disabled={busy === p.id} onClick={() => decide(p, false)}><ThumbsDown size={12} /> Reject</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Lanes a person can drag AI work into (server: moveWork). */
const MOVABLE = new Set(['working', 'review', 'done', 'discarded']);

export function AIWorkPage({store, open}: {store: Store; open: (id: string) => void}) {
  const [project, setProject] = useState('');
  const admin0 = store.settings.admin;
  // Admins start on every agent's work; everyone else on the agents they own.
  const [whose, setWhose] = useState<'mine' | 'all' | string>(admin0 ? 'all' : 'mine');
  const [lastLog, setLastLog] = useState<Record<string, LogEntry | undefined>>({});
  const [waiting, setWaiting] = useState<Set<string>>(new Set());
  const [dragging, setDragging] = useState<string | null>(null);
  // AI changes waiting for a decision are reviewed in Approvals; this page only points there.
  const [changesWaiting, setChangesWaiting] = useState(0);
  useEffect(() => { api<unknown[]>(`/proposals?state=pending${whose === 'all' ? '&all=1' : ''}`).then(l => setChangesWaiting(l.length)).catch(() => setChangesWaiting(0)); }, [store.tick, whose]);
  const [over, setOver] = useState<string | null>(null);
  useEffect(() => { api<{itemId: string}[]>('/approvals?pending=true').then(l => setWaiting(new Set(l.map(a => a.itemId)))).catch(() => {}); }, [store.tick]);
  const admin = store.settings.admin;
  const myAgents = new Set(store.people.filter(p => p.kind === 'ai' && p.owner === store.me).map(p => p.id));
  // Your agents' work by default; admins can look at every agent or one agent.
  const shown = whose === 'mine' ? myAgents : whose === 'all' ? null : new Set([whose]);
  const ownedBy = (i: Item) => !shown || (!!reviewOf(i)?.agent && shown.has(reviewOf(i)!.agent!)) || i.assignees.some(a => shown.has(a))
    || (whose === 'mine' && !reviewOf(i) && i.fields.worker === 'ai' && i.assignees.includes(store.me));
  const items = [...store.items.values()].filter(i => (!project || i.projectId === project) && ownedBy(i));
  const ais = new Set(store.people.filter(p => p.kind === 'ai').map(p => p.id));
  const r = (i: Item) => reviewOf(i);
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
  const cols: {id: string; title: string; hint: string; list: Item[]}[] = [
    {id: 'open', title: 'Ready for AI', hint: 'Marked for AI, nobody on it yet', list: items.filter(i => !i.completed && !waiting.has(i.id) && i.fields.worker === 'ai' && (!r(i) || ['declined', 'discarded'].includes(r(i)!.state)) && !i.assignees.some(a => ais.has(a)))},
    {id: 'claimed', title: 'Claims to approve', hint: 'An agent asked to take these', list: items.filter(i => r(i)?.state === 'claimed')},
    {id: 'working', title: 'AI working', hint: 'Accepted, sent back with changes, or starting over', list: items.filter(i => !i.completed && !waiting.has(i.id) && (['accepted', 'changes', 'redo'].includes(r(i)?.state ?? '') || (!r(i) && i.assignees.some(a => ais.has(a)))))},
    {id: 'review', title: 'Ready for review', hint: 'Check the report: approve, send back, redo or discard', list: items.filter(i => r(i)?.state === 'submitted' || (!i.completed && waiting.has(i.id) && (!r(i) || ['accepted', 'changes', 'redo'].includes(r(i)!.state))))},
    {id: 'done', title: 'Approved this week', hint: '', list: items.filter(i => r(i)?.state === 'approved' && r(i)!.at > weekAgo)},
    {id: 'discarded', title: 'Discarded this week', hint: 'Rejected work. Open one to see what is left to clean up.', list: items.filter(i => r(i)?.state === 'discarded' && r(i)!.at > weekAgo)},
  ];
  useEffect(() => {
    const ids = [...cols[3].list, ...cols[2].list].map(i => i.id).slice(0, 40);
    Promise.all(ids.map(id => api<LogEntry[]>(`/items/${id}/log`).then(l => [id, l.filter(e => e.kind !== 'review').at(-1)] as const).catch(() => [id, undefined] as const)))
      .then(rows => setLastLog(Object.fromEntries(rows)));
  }, [store.tick, project]);
  return (
    <div className="page" style={{maxWidth: 'none'}}>
      <h1 className="ai-h1"><Bot size={20} /> AI work <span className="spacer" /><AddAIButton store={store} small /></h1>
      <p className="muted">Tasks marked for AI flow left to right. Agents claim work, you accept, they log every step and submit a report with links and screenshots, you approve, send it back with a comment, ask for a redo, or discard it. Mark tasks Human, AI or Either in any item. Drag a card to another column to move it yourself.</p>
      <div className="toolbar" style={{padding: '0 0 10px', border: 0}}>
        <select className="plain-select" value={whose} onChange={e => setWhose(e.target.value)}>
          {admin && <option value="all">All agents ({store.people.filter(p => p.kind === 'ai').length})</option>}
          <option value="mine">Agents I own ({myAgents.size})</option>
          {store.people.filter(p => p.kind === 'ai' && (admin || p.owner === store.me)).map(p => <option key={p.id} value={p.id}>{p.name}{p.owner && p.owner !== store.me ? `, owned by ${store.people.find(x => x.id === p.owner)?.name ?? 'someone'}` : ''}</option>)}
        </select>
        <select className="plain-select" value={project} onChange={e => setProject(e.target.value)}><option value="">All spaces</option>{store.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <span className="muted small">{whose === 'mine' && !myAgents.size ? 'You own no agents yet. Agents owned by others are under All agents. ' : ''}An agent's owner approves its claims and changes in Approvals. Add or connect agents in Settings, AI.</span>
      </div>
      {changesWaiting > 0 && <a className="aq-banner" href="#/approvals"><ThumbsUp size={13} /> {changesWaiting} change{changesWaiting === 1 ? '' : 's'} waiting. Review in Approvals</a>}
      <div className="board" style={{padding: 0}}>
        {cols.map(c => (
          <div key={c.id} className={'column ai-col' + (over === c.id && dragging ? ' drop-on' : '')}
            onDragOver={e => { if (dragging && MOVABLE.has(c.id)) { e.preventDefault(); setOver(c.id); } }} onDragLeave={() => setOver(o => o === c.id ? null : o)}
            onDrop={async e => { e.preventDefault(); const id = dragging; setDragging(null); setOver(null); if (!id || !MOVABLE.has(c.id)) return;
              const to = c.id;
              if (to === 'discarded' && !(await uiConfirm('Discard this work? Files the agent made in this attempt are hidden and its changes undone.'))) return;
              try { await api('/ai/move', {method: 'POST', body: {itemId: id, to}}); store.flash(`Moved to ${c.title}`); } catch (err) { store.fail(err); } }}>
            <div className="col-head">{c.title}<span className="muted">{c.list.length}</span></div>
            {c.hint && <div className="muted small" style={{padding: '0 6px 8px'}}>{c.hint}</div>}
            {c.list.map(i => {
              const rv = r(i), agent = store.people.find(p => p.id === (rv?.agent ?? i.assignees.find(a => ais.has(a))));
              const last = lastLog[i.id];
              return (
                <div key={i.id} className={'card' + (dragging === i.id ? ' dragging' : '')} onClick={() => open(i.id)} draggable={!!rv || !!agent} onDragStart={e => { e.dataTransfer.effectAllowed = 'move'; setDragging(i.id); }} onDragEnd={() => { setDragging(null); setOver(null); }}
                  title={rv ? 'Drag to another column to move it: working, review, approved or discarded' : undefined}>
                  <div className="card-top"><span className="muted small">{itemKey(i, store.projects)}</span><span className="spacer" />{agent && <><Avatar person={agent} size={18} /><span className="small muted">{agent.name}</span></>}</div>
                  <div className="card-title">{i.title}</div>
                  {last && <div className="small muted ai-last">{last.kind === 'result' ? 'Report: ' : ''}{last.text.slice(0, 140)}</div>}
                  {(c.id === 'claimed' || c.id === 'review') && <ReviewActions item={i} store={store} compact />}
                  {(rv?.state === 'changes' || rv?.state === 'redo') && <div className="small" style={{color: 'var(--danger)'}}><RotateCcw size={11} /> {rv.state === 'redo' ? 'Redo: ' : ''}{rv.note}</div>}
                </div>
              );
            })}
            {!c.list.length && <div className="muted small" style={{padding: 8}}>Nothing here.</div>}
          </div>
        ))}
      </div>
      {!items.some(i => i.fields.worker === 'ai' || r(i)) && <Empty title="No AI work yet">Open a task and set Who does it to AI, or use a template pack with AI steps.</Empty>}
    </div>
  );
}

