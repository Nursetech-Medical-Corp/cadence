// AI agents: the one way to add an AI (Add an AI wizard) and the pane that lists and configures them.
// Every AI added here is its own agent owned by you; it never acts as you. Server: server/onboard.ts, server/agents.ts.
import {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Bot, Check, ChevronDown, ChevronRight, Copy, Pause, Play, Plus, Trash2, X} from 'lucide-react';
import {api, type Store} from './store.ts';
import {uiConfirm} from './dialogs.tsx';
import {BUILT_IN_AGENT_RULES, DEFAULT_AGENT_GUIDE} from './agentRules.ts';
import {FREEDOM, JOB_PRESETS, PROVIDERS, provider, type Step} from './aiProviders.ts';
import type {Project} from './types.ts';
import './aiagents.css';

type Policy = 'review' | 'safe' | 'direct';
export type AgentSettings = {provider: string; spaces: string[] | null; workTypes: 'ai' | 'ai+either'; watchAssignments: boolean; checkFrequency: string; maxClaims: number;
  writePolicy: Policy; autoApprove: string[]; allowOps: string[]; webhook: string | null; instructions?: string};
export type AgentRow = {id: string; name: string; owner: string | null; ownerName: string | null; email: string | null; settings: AgentSettings;
  status: {connected: boolean; lastSeen: string | null; keys: number; paused: boolean}; pending: number};
type Made = {agent: {id: string; name: string; provider: string}; steps: Step[]};

const err = (e: unknown) => e instanceof Error ? e.message : String(e);
const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const freedomShort = (p: Policy) => FREEDOM.find(f => f.id === p)?.short ?? p;

function Steps({steps}: {steps: Step[]}) {
  const [copied, setCopied] = useState(-1);
  return <ol className="ai-steps">
    {steps.map((s, i) => <li key={i}>
      <span>{s.text}</span>
      {s.copy !== undefined && <div className="ai-copy"><code>{s.copy}</code>
        <button className="btn small" onClick={() => { void navigator.clipboard?.writeText(s.copy!); setCopied(i); }}>{copied === i ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy</>}</button></div>}
    </li>)}
  </ol>;
}

/** Polls the agent list until this agent checks in. */
function LiveStatus({id, name}: {id: string; name: string}) {
  const [seen, setSeen] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    const tick = async () => { try { const l = await api<AgentRow[]>('/agents'); const a = l.find(x => x.id === id); if (!stop && a?.status.lastSeen) setSeen(a.status.lastSeen); } catch { /* keep trying */ } };
    void tick(); const t = setInterval(tick, 3000);
    return () => { stop = true; clearInterval(t); };
  }, [id]);
  return seen ? <div className="ai-live ok" role="status"><Check size={14} /> Connected. {name} checked in {ago(seen)}.</div>
    : <div className="ai-live" role="status"><span className="ai-dot wait" /> Waiting for {name} to check in...</div>;
}

export function AddAIWizard({store, onClose, onDone}: {store: Store; onClose: () => void; onDone?: () => void}) {
  const first = (store.people.find(p => p.id === store.me)?.name ?? 'My').split(' ')[0];
  const [step, setStep] = useState(0);
  const [pid, setPid] = useState('claude');
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [job, setJob] = useState('assistant');
  const [text, setText] = useState(JOB_PRESETS[0].text);
  const [allSpaces, setAllSpaces] = useState(true);
  const [spaces, setSpaces] = useState<string[]>([]);
  const [policy, setPolicy] = useState<Policy>('review');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [made, setMade] = useState<Made | null>(null);
  const p = provider(pid);
  const shownName = nameTouched ? name : `${first}'s ${p.id === 'email' ? 'Assistant' : p.id === 'other' ? 'Agent' : p.name.split(' ')[0]}`;
  const projects = store.projects.filter((x: Project) => !x.settings.rollup);
  const create = async () => {
    setBusy(true); setMsg('');
    try {
      const r = await api<Made>('/agents', {method: 'POST', body: {name: shownName, provider: pid, instructions: text, spaces: allSpaces ? null : spaces, writePolicy: policy, ...(pid === 'email' ? {email} : {})}});
      setMade(r); setStep(3); onDone?.();
    } catch (e) { setMsg(err(e)); }
    setBusy(false);
  };
  const canNext = step === 0 ? !!pid : step === 1 ? !!shownName.trim() && (allSpaces || spaces.length > 0) && (pid !== 'email' || /\S+@\S+\.\S+/.test(email)) : true;
  const titles = ['Which AI?', 'What should it do?', 'How much freedom?', 'Connect it'];
  return createPortal(<div className="overlay dlg-back" onMouseDown={e => { if (e.target === e.currentTarget && !made) onClose(); }} onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
    <div className="dlg ai-wizard" role="dialog" aria-modal="true" aria-label="Add an AI">
      <header className="ai-wiz-head">
        <b><Bot size={16} /> Add an AI</b><span className="muted small">Step {step + 1} of 4: {titles[step]}</span>
        <span className="spacer" />
        <div className="ai-dots" aria-hidden>{titles.map((_, i) => <span key={i} className={i <= step ? 'on' : ''} />)}</div>
        <button className="icon" aria-label="Close" onClick={onClose}><X size={16} /></button>
      </header>
      {step === 0 && <div className="ai-cards">
        {PROVIDERS.map(x => <button key={x.id} className={'ai-card' + (pid === x.id ? ' on' : '')} onClick={() => setPid(x.id)} aria-pressed={pid === x.id}>
          <b>{x.name}</b><span className="small">{x.pitch}</span><span className={'ai-chip' + (x.live ? ' live' : '')}>{x.hears}</span>
        </button>)}
      </div>}
      {step === 1 && <div className="ai-form">
        <label>Name <input className="plain-input" value={shownName} onChange={e => { setNameTouched(true); setName(e.target.value); }} /></label>
        {pid === 'email' && <label>Its email address <input className="plain-input" type="email" placeholder="assistant@yourcompany.com" value={email} onChange={e => setEmail(e.target.value)} /></label>}
        <div className="ai-label">Its job</div>
        <div className="ai-chips">{JOB_PRESETS.map(j => <button key={j.id} className={'chip-toggle' + (job === j.id ? ' on' : '')} onClick={() => { setJob(j.id); if (j.text || j.id === 'custom') setText(j.text); }}>{j.label}</button>)}</div>
        <label>Its role and rules (sent to it every run, edit freely)<textarea className="plain-input" rows={4} value={text} onChange={e => { setText(e.target.value); setJob('custom'); }} placeholder="What it does, what it never does" /></label>
        <div className="ai-label">Spaces it works in</div>
        <label className="small"><input type="checkbox" checked={allSpaces} onChange={e => setAllSpaces(e.target.checked)} /> All spaces I can see</label>
        {!allSpaces && <div className="ai-chips">{projects.map(x => <label key={x.id} className={'chip-toggle' + (spaces.includes(x.id) ? ' on' : '')}>
          <input type="checkbox" checked={spaces.includes(x.id)} onChange={e => setSpaces(e.target.checked ? [...spaces, x.id] : spaces.filter(s => s !== x.id))} /> {x.name}</label>)}</div>}
      </div>}
      {step === 2 && <div className="ai-form">
        {FREEDOM.map(f => <label key={f.id} className={'ai-radio' + (policy === f.id ? ' on' : '')}>
          <input type="radio" name="freedom" checked={policy === f.id} onChange={() => setPolicy(f.id)} />
          <span><b>{f.label}</b>{f.id === 'review' && <span className="ai-chip">Recommended</span>}<br /><span className="small muted">{f.detail}</span></span>
        </label>)}
        <details className="small"><summary>It can never, whatever you pick</summary><ul>{BUILT_IN_AGENT_RULES.slice(0, 6).map(r => <li key={r}>{r}</li>)}</ul></details>
        <div className="small muted">How it hears about work: {p.hears}. {p.limits[0]}.</div>
      </div>}
      {step === 3 && made && <div className="ai-form">
        <p className="small"><b>{made.agent.name}</b> is added, owned by you. {p.connect === 'key-url' ? <b>The key below is shown once. Anyone with it acts as {made.agent.name}.</b> : 'The invite link works once.'}</p>
        <Steps steps={made.steps} />
        <LiveStatus id={made.agent.id} name={made.agent.name} />
      </div>}
      {msg && <div className="small" style={{color: 'var(--danger)'}} role="alert">{msg}</div>}
      <footer className="ai-wiz-foot">
        {step > 0 && step < 3 && <button className="btn" onClick={() => setStep(step - 1)}>Back</button>}
        <span className="spacer" />
        {step < 2 && <button className="btn primary" disabled={!canNext} onClick={() => setStep(step + 1)}>Next</button>}
        {step === 2 && <button className="btn primary" disabled={busy} onClick={create}>{busy ? 'Adding...' : `Add ${shownName}`}</button>}
        {step === 3 && <button className="btn primary" onClick={onClose}>Done</button>}
      </footer>
    </div>
  </div>, document.body);
}

export function AddAIButton({store, onDone, small}: {store: Store; onDone?: () => void; small?: boolean}) {
  const [open, setOpen] = useState(false);
  return <>
    <button className={'btn primary' + (small ? ' small' : '')} onClick={() => setOpen(true)}><Plus size={13} /> Add an AI</button>
    {open && <AddAIWizard store={store} onClose={() => setOpen(false)} onDone={onDone} />}
  </>;
}

/** Admins: every rule text agents get, in one place. Empty means the built-in text. */
function AgentRulesEditor({ws, setMsg}: {ws: {aiRules: string; agentBaseRules: string; agentGuide: string}; setMsg: (m: string) => void}) {
  const defaults: Record<string, string> = {agentBaseRules: BUILT_IN_AGENT_RULES.map(r => `- ${r}`).join('\n'), agentGuide: DEFAULT_AGENT_GUIDE, aiRules: ''};
  const save = (key: string, label: string) => async (e: React.FocusEvent<HTMLTextAreaElement>) => {
    try { await api('/workspace', {method: 'PUT', body: {[key]: e.target.value === defaults[key] ? '' : e.target.value}}); setMsg(`Saved ${label}.`); } catch (x) { setMsg(err(x)); }
  };
  return <details className="agent-rules-all small">
    <summary><b>Rules for every AI agent</b> (admins edit; agents read these)</summary>
    <label className="agent-rules">1. Base rules, sent every run. Cadence enforces these in code; rewording changes what agents read, not what is enforced.
      <textarea className="plain-input" rows={8} defaultValue={ws.agentBaseRules || defaults.agentBaseRules} onBlur={save('agentBaseRules', 'the base rules')} /></label>
    <label className="agent-rules">2. Workspace rules for every agent, sent every run. Your business rules: what agents never do, how to report.
      <textarea className="plain-input" rows={6} placeholder="Like: Never pay, send, sign or delete. Kickoff comment first." defaultValue={ws.aiRules} onBlur={save('aiRules', 'the workspace rules')} /></label>
    <label className="agent-rules">3. Onboarding guide, read once when an agent is set up.
      <textarea className="plain-input" rows={10} defaultValue={ws.agentGuide || defaults.agentGuide} onBlur={save('agentGuide', 'the onboarding guide')} /></label>
    <div className="muted">4. Each agent's own role and rules: open the agent above.</div>
  </details>;
}

function AgentDetails({a, store, projects, save, reload, setMsg}: {a: AgentRow; store: Store; projects: Project[]; save: (p: Partial<AgentSettings>) => void; reload: () => void; setMsg: (m: string) => void}) {
  const [keySteps, setKeySteps] = useState<Step[] | null>(null);
  const s = a.settings;
  return <div className="ai-details small">
    <label className="agent-rules">Its role and rules (sent every run)
      <textarea className="plain-input" rows={3} defaultValue={s.instructions ?? ''} onBlur={e => e.target.value !== (s.instructions ?? '') && save({instructions: e.target.value})} /></label>
    <div className="ai-label">Freedom</div>
    <div className="ai-chips">{FREEDOM.map(f => <button key={f.id} title={f.detail} className={'chip-toggle' + (s.writePolicy === f.id ? ' on' : '')} onClick={() => save({writePolicy: f.id})}>{f.label}</button>)}</div>
    {s.allowOps.length > 0 && <div>Always allowed: {s.allowOps.map(op => <span key={op} className="chip-toggle on">{op} <button className="icon" aria-label={`Stop always allowing ${op}`} onClick={() => save({allowOps: s.allowOps.filter(x => x !== op)})}><X size={10} /></button></span>)}</div>}
    <div>Spaces: <label><input type="checkbox" checked={!s.spaces} onChange={e => save({spaces: e.target.checked ? null : []})} /> All</label>
      {s.spaces && projects.map(x => <label key={x.id}> <input type="checkbox" checked={s.spaces!.includes(x.id)} onChange={e => save({spaces: e.target.checked ? [...s.spaces!, x.id] : s.spaces!.filter(y => y !== x.id)})} /> {x.name}</label>)}</div>
    <details><summary>Advanced</summary>
      <div className="agent-grid">
        <label>Work it may take <select className="plain-select" value={s.workTypes} onChange={e => save({workTypes: e.target.value as AgentSettings['workTypes']})}><option value="ai+either">Marked AI or Either</option><option value="ai">Marked AI only</option></select></label>
        <label><input type="checkbox" checked={s.watchAssignments} onChange={e => save({watchAssignments: e.target.checked})} /> Tell it when I get new tasks</label>
        <label>Most open claims <input className="plain-input" type="number" min={0} max={100} style={{width: 60}} defaultValue={s.maxClaims} onBlur={e => save({maxClaims: Number(e.target.value)})} /></label>
        <label>Checks for work <input className="plain-input" defaultValue={s.checkFrequency} onBlur={e => e.target.value !== s.checkFrequency && save({checkFrequency: e.target.value})} /></label>
        <label>Approved AI SOPs (no approval needed) <input className="plain-input" placeholder="SOP-07.26, SOP-FIN.1" defaultValue={s.autoApprove.join(', ')} onBlur={e => save({autoApprove: e.target.value.split(/[,\s]+/).filter(Boolean)})} /></label>
        <label>Webhook when I get new tasks <input className="plain-input" placeholder="https://... (Zapier, n8n)" defaultValue={s.webhook ?? ''} onBlur={e => save({webhook: e.target.value.trim() || null})} /></label>
      </div>
    </details>
    <div className="ai-actions">
      <button className="btn small" onClick={async () => { try { const r = await api<{steps: Step[]}>(`/agents/${a.id}/token`, {method: 'POST', body: {}}); setKeySteps(r.steps); reload(); } catch (e) { setMsg(err(e)); } }}>New key and steps</button>
      <button className="btn small" onClick={async () => { try { await api(`/agents/${a.id}/pause`, {method: 'POST', body: {paused: !a.status.paused}}); reload(); } catch (e) { setMsg(err(e)); } }}>{a.status.paused ? <><Play size={12} /> Resume</> : <><Pause size={12} /> Pause</>}</button>
      <button className="btn small ghost danger" onClick={async () => { if (!(await uiConfirm(`Remove ${a.name}? Its keys stop working and its waiting changes are rejected. Its past work stays.`))) return; try { await api(`/agents/${a.id}`, {method: 'DELETE'}); reload(); store.flash?.(`${a.name} removed`); } catch (e) { setMsg(err(e)); } }}><Trash2 size={12} /> Remove</button>
    </div>
    {keySteps && <div className="g-out"><b>Shown once. Anyone with this key acts as {a.name}.</b><Steps steps={keySteps} /></div>}
  </div>;
}

export function AIAgentsPane({store, me}: {store: Store; me?: {admin?: boolean}}) {
  const admin = !!(me?.admin ?? store.settings.admin);
  const [list, setList] = useState<AgentRow[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [ws, setWs] = useState<{aiRules: string; agentBaseRules: string; agentGuide: string} | null>(null);
  const timer = useRef<number | null>(null);
  const load = () => api<AgentRow[]>(`/agents${admin ? '?all=1' : ''}`).then(setList).catch(e => setMsg(err(e)));
  useEffect(() => { void load(); }, [store.tick, admin]);
  useEffect(() => { if (admin) api<{aiRules?: string; agentBaseRules?: string; agentGuide?: string}>('/workspace').then(w => setWs({aiRules: w.aiRules ?? '', agentBaseRules: w.agentBaseRules ?? '', agentGuide: w.agentGuide ?? ''})).catch(() => {}); }, [admin]);
  const flashMsg = (m: string) => { setMsg(m); if (timer.current) clearTimeout(timer.current); timer.current = window.setTimeout(() => setMsg(''), 3000); };
  const save = async (a: AgentRow, patch: Partial<AgentSettings>) => {
    try { const r = await api<{settings: AgentSettings}>(`/agents/${a.id}`, {method: 'PATCH', body: patch}); setList(l => l.map(x => x.id === a.id ? {...x, settings: r.settings} : x)); flashMsg('Saved.'); }
    catch (e) { setMsg(err(e)); }
  };
  const projects = store.projects.filter(p => !p.settings.rollup);
  const mine = list.filter(a => a.owner === store.me), others = list.filter(a => a.owner !== store.me);
  const row = (a: AgentRow) => {
    const st = a.status, isOpen = open === a.id;
    const state = st.paused ? 'Paused' : st.lastSeen ? `Connected · last active ${ago(st.lastSeen)}` : 'Never connected';
    return <div key={a.id} className={'ai-row' + (isOpen ? ' open' : '')}>
      <button className="ai-row-head" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : a.id)}>
        {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span className={'ai-dot ' + (st.paused ? 'paused' : st.lastSeen ? 'ok' : 'never')} aria-hidden />
        <b>{a.name}</b>
        <span className="muted small">{provider(a.settings.provider).name}{a.owner !== store.me && a.ownerName ? `, owned by ${a.ownerName}` : ''}</span>
        <span className="small">{state}</span>
        <span className="spacer" />
        <span className="ai-chip">{freedomShort(a.settings.writePolicy)}</span>
        {a.pending > 0 && <a className="ai-chip warn" href="#/approvals" onClick={e => e.stopPropagation()}>{a.pending} waiting</a>}
      </button>
      {isOpen && <AgentDetails a={a} store={store} projects={projects} save={p => save(a, p)} reload={load} setMsg={setMsg} />}
    </div>;
  };
  return <section className="set-card ai-pane">
    <div className="set-card-head ai-pane-head">
      <div><h3><Bot size={15} /> AI agents</h3><span className="muted small">Each AI is its own teammate, owned by you, marked AI. You choose how much it may do on its own.</span></div>
      <span className="spacer" />
      <AddAIButton store={store} onDone={load} />
    </div>
    {!mine.length && <div className="ai-empty small">No AI yet. Add an AI takes about two minutes: pick the app, say what it does, pick its freedom, paste one address.</div>}
    {mine.map(row)}
    {admin && others.length > 0 && <><div className="pop-label">Other people's agents</div>{others.map(row)}</>}
    {admin && ws && <AgentRulesEditor ws={ws} setMsg={flashMsg} />}
    {!admin && <details className="agent-builtin small"><summary>Rules every agent works under</summary><ul>{BUILT_IN_AGENT_RULES.map(r => <li key={r}>{r}</li>)}</ul></details>}
    {msg && <div className="small" role="status">{msg}</div>}
  </section>;
}
