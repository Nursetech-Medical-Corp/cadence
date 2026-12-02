// Settings: one page with a side list of sections (You, Team, AI, Workspace) and one section at a time, like an editor's
// settings. Search finds sections and single settings; simple settings change right in the results. Simple settings
// come from the server's registry (server/settingsRegistry.ts), the same list MCP list_settings and set_setting use.
import {Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState} from 'react';
import {BarChart3, Bell, Bot, Building2, CircleUser, Clock4, Database, FileSignature, Focus as FocusIcon, Globe, History as HistoryIcon, KeyRound, Link2, Mail, Puzzle, Search, ShieldCheck, SlidersHorizontal, Undo2, Users, Webhook, X} from 'lucide-react';
import {api, type Store} from './store.ts';
import type {Me} from './Team.tsx';
import {NotifySettings} from './NotifySettings.tsx';
import {DataPage} from './DataPage.tsx';
const HistoryPage = lazy(() => import('./History.tsx').then(m => ({default: m.HistoryPage})));
const InsightsPage = lazy(() => import('./Insights.tsx').then(m => ({default: m.InsightsPage})));

const TeamPage = lazy(() => import('./Team.tsx').then(m => ({default: m.TeamPage})));

export type SettingEntry = {id: string; group: string; section: string; label: string; help: string; type: 'bool' | 'choice' | 'multi' | 'page'; scope: 'me' | 'workspace';
  options?: {value: string; label: string}[]; keywords?: string; canChange: boolean; value?: unknown};
type Change = {id: number; setting: string; label: string; before: unknown; after: unknown; at: string};

type Section = {id: string; group: 'You' | 'Team' | 'AI' | 'Workspace'; label: string; icon: React.ReactNode; about: string; keywords: string; admin?: boolean; account?: boolean; link?: string; page?: boolean; feature?: 'insights'};
export const SECTIONS: Section[] = [
  {id: 'account', group: 'You', label: 'Account', icon: <CircleUser size={15} />, about: 'Your sign-in, password and linked accounts.', keywords: 'password email login profile name'},
  {id: 'notifications', group: 'You', label: 'Notifications', icon: <Bell size={15} />, about: 'What reaches you outside the Inbox: email, and alerts on this computer or phone.', keywords: 'email push alerts chrome popup inbox'},
  {id: 'focus', group: 'You', label: 'Focus, timer and day', icon: <FocusIcon size={15} />, about: 'What starting a timer does, the focus bar, and day planner reminders.', keywords: 'timer focus bar pop out day planner remind'},
  {id: 'google', group: 'You', label: 'Google and calendar', icon: <Globe size={15} />, about: 'Your Google calendars and Gmail next to your tasks.', keywords: 'calendar gmail google sync'},
  {id: 'connected', group: 'You', label: 'Connected apps', icon: <Link2 size={15} />, about: 'Apps you signed in to Cadence with. Disconnect any of them here.', keywords: 'oauth claude connector apps', account: true},
  {id: 'data', group: 'You', label: 'My data', icon: <Database size={15} />, about: 'Download everything you can see, or restore it.', keywords: 'export backup download restore'},
  {id: 'history', group: 'You', label: 'My setting changes', icon: <Undo2 size={15} />, about: 'Settings you changed lately. Undo any of them. Every change to work is under Workspace, History.', keywords: 'undo history changes'},
  {id: 'people', group: 'Team', label: 'People and invites', icon: <Users size={15} />, about: 'Who is on the team, who has not joined yet, their level and job roles.', keywords: 'invite member user join accepted status pending', admin: true},
  {id: 'jobroles', group: 'Team', label: 'Job roles', icon: <Building2 size={15} />, about: 'Which spaces each job role opens, and at which level. Domain join.', keywords: 'roles spaces access domain', admin: true},
  {id: 'levels', group: 'Team', label: 'Permission levels', icon: <ShieldCheck size={15} />, about: 'What each level may do. Job roles and spaces pick a level.', keywords: 'permissions caps admin editor viewer', admin: true},
  {id: 'ai', group: 'AI', label: 'AI agents', icon: <Bot size={15} />, about: 'Add an AI in a few steps, see if it is connected, and set what it may do.', keywords: 'claude chatgpt muse meta agent connect key mcp bot add'},
  {id: 'ai-rules', group: 'AI', label: 'AI rules and approvals', icon: <FileSignature size={15} />, about: 'How approvals work, and the rules every AI follows.', keywords: 'approve approval rules sign password review'},
  {id: 'customize', group: 'Workspace', label: 'Customization and features', icon: <SlidersHorizontal size={15} />, about: 'Who changes views and orders, and which features are on.', keywords: 'personal team view features turn off', admin: true},
  {id: 'signin', group: 'Workspace', label: 'Sign in and server', icon: <KeyRound size={15} />, about: 'Require sign in, and who can create an account.', keywords: 'login security password server signup', admin: true},
  {id: 'gmail', group: 'Workspace', label: 'Google and Gmail sender', icon: <Mail size={15} />, about: 'The Google client, and the Gmail account that sends notification emails.', keywords: 'oauth google gmail email smtp sender', admin: true},
  {id: 'webhooks', group: 'Workspace', label: 'Webhooks', icon: <Webhook size={15} />, about: 'Send events to other apps.', keywords: 'zapier n8n integration post', admin: true},
  {id: 'keys', group: 'Workspace', label: 'Keys for scripts', icon: <KeyRound size={15} />, about: 'Advanced. A key acts as the person it belongs to, for scripts. AIs get their own key under AI agents instead.', keywords: 'api token key script developer'},
  {id: 'plugins', group: 'Workspace', label: 'Plugins', icon: <Puzzle size={15} />, about: 'Themes, pages and setups.', keywords: 'extensions store themes', link: '#/plugins'},
  {id: 'activity', group: 'Workspace', label: 'History', icon: <HistoryIcon size={15} />, about: 'Every change in the workspace, by anyone. Undo from here.', keywords: 'history audit log changes undo revert who', page: true},
  {id: 'insights', group: 'Workspace', label: 'Team insights', icon: <BarChart3 size={15} />, about: 'How the team spends time and finishes work.', keywords: 'insights report stats velocity', page: true, feature: 'insights'},
  {id: 'backups', group: 'Workspace', label: 'Data and backups', icon: <Clock4 size={15} />, about: 'Exports, imports and scheduled backups.', keywords: 'backup export import restore csv', page: true},
];
const GROUPS = ['You', 'Team', 'AI', 'Workspace'] as const;
/** Sections that come from the Team page (src/Team.tsx), shown with its section prop. */
const FROM_TEAM = new Set(['account', 'google', 'connected', 'data', 'people', 'jobroles', 'levels', 'ai', 'signin', 'gmail', 'webhooks', 'keys']);

/** One registry setting with its control. Saves right away; the value shown comes back from the server. */
export function SettingRow({entry, onChanged, open}: {entry: SettingEntry; onChanged: (e: SettingEntry) => void; open?: (section: string) => void}) {
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (value: unknown) => {
    setBusy(true); setErr('');
    try { onChanged(await api<SettingEntry>(`/settings/${entry.id}`, {method: 'PUT', body: {value}})); } catch (x) { setErr(x instanceof Error ? x.message : String(x)); }
    setBusy(false);
  };
  const v = entry.value;
  const locked = !entry.canChange;
  return <div className={'set-row' + (locked ? ' locked' : '')} data-setting={entry.id}>
    <div className="set-row-text">
      <div className="set-row-label">{entry.label}{entry.scope === 'workspace' && <span className="scope-tag" title="Changes it for everyone in the workspace">Everyone</span>}</div>
      <div className="muted small">{entry.help}</div>
      {locked && entry.type !== 'page' && <div className="muted small">{entry.scope === 'workspace' ? 'Only an admin changes this.' : 'Pick who you are first.'}</div>}
      {err && <div className="small" style={{color: 'var(--danger)'}}>{err}</div>}
    </div>
    <div className="set-row-ctl">
      {entry.type === 'bool' && <label className="tgl" aria-label={entry.label}><input type="checkbox" checked={!!v} disabled={locked || busy} onChange={e => save(e.target.checked)} /><span /></label>}
      {entry.type === 'choice' && <select className="plain-select" value={String(v ?? '')} disabled={locked || busy} onChange={e => save(e.target.value)} aria-label={entry.label}>
        {entry.options!.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>}
      {entry.type === 'multi' && <div className="chip-set">{entry.options!.map(o => { const list = Array.isArray(v) ? v as string[] : []; const on = list.includes(o.value);
        return <label key={o.value} className={'chip-toggle' + (on ? ' on' : '')}><input type="checkbox" checked={on} disabled={locked || busy} onChange={() => save(on ? list.filter(x => x !== o.value) : [...list, o.value])} /> {o.label}</label>; })}</div>}
      {entry.type === 'page' && open && <button className="btn small" onClick={() => open(entry.section)}>Open</button>}
    </div>
  </div>;
}

export function SettingsPage({store, me, section: asked, open: openItem}: {store: Store; me: Me; section?: string; open: (id: string) => void}) {
  const admin = me.admin;
  const visible = SECTIONS.filter(s => (!s.admin || admin) && (!s.account || me.account) && (!s.feature || store.settings.features[s.feature]));
  const first = admin ? 'people' : 'account';
  const section = visible.some(s => s.id === asked) ? asked! : visible.some(s => s.id === localStorage.getItem('settings-last')) ? localStorage.getItem('settings-last')! : first;
  const [q, setQ] = useState('');
  const [entries, setEntries] = useState<SettingEntry[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => { try { localStorage.setItem('settings-last', section); } catch { /* private mode */ } }, [section]);
  useEffect(() => { api<SettingEntry[]>('/settings').then(setEntries).catch(() => setEntries([])); }, [store.tick]);
  // "/" jumps to the search box, like other settings pages.
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === '/' && !(e.target as HTMLElement).closest('input,textarea,select,[contenteditable=true]')) { e.preventDefault(); searchRef.current?.focus(); } };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, []);
  const open = (id: string) => { const s = SECTIONS.find(x => x.id === id); setQ(''); if (s?.link) location.hash = s.link.slice(1); else location.hash = `/settings/${id}`; };
  const changed = (e: SettingEntry) => setEntries(list => list.map(x => x.id === e.id ? e : x));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const match = (text: string) => words.every(w => text.toLowerCase().includes(w));
  const hitsSections = q ? visible.filter(s => match(`${s.label} ${s.about} ${s.keywords} ${s.group}`)) : [];
  const hitsSettings = q ? entries.filter(e => (e.scope === 'me' || admin || e.type !== 'page') && match(`${e.id} ${e.label} ${e.help} ${e.group} ${e.keywords ?? ''}`)) : [];
  const cur = SECTIONS.find(s => s.id === section)!;
  const here = entries.filter(e => e.section === section && e.type !== 'page');
  const counts = useMemo(() => Object.fromEntries(visible.map(s => [s.id, entries.filter(e => e.section === s.id && e.type !== 'page').length])), [entries, visible.length]);
  return <div className="settings-shell">
    <aside className="settings-side" aria-label="Settings sections">
      <label className="settings-search"><Search size={14} /><input ref={searchRef} placeholder="Search settings  /" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setQ(''); if (e.key === 'Enter' && hitsSections[0]) open(hitsSections[0].id); }} aria-label="Search settings" />
        {q && <button className="icon" aria-label="Clear search" onClick={() => setQ('')}><X size={13} /></button>}</label>
      {GROUPS.map(g => { const list = visible.filter(s => s.group === g); return !list.length ? null : <Fragment key={g}>
        <div className="settings-group">{g}</div>
        {list.map(s => <a key={s.id} href={s.link ?? `#/settings/${s.id}`} className={'settings-link' + (!q && s.id === section ? ' active' : '') + (q && !hitsSections.includes(s) ? ' dim' : '')} onClick={() => setQ('')}>
          {s.icon}<span className="grow">{s.label}</span>{counts[s.id] ? <span className="muted small">{counts[s.id]}</span> : null}{s.link && <span className="muted small">↗</span>}</a>)}
      </Fragment>; })}
    </aside>
    <main className="settings-main">
      {q ? <div className="settings-results">
        <h2>Results for "{q}"</h2>
        {!hitsSections.length && !hitsSettings.length && <p className="muted">Nothing matches. Try another word, like email, password or agent.</p>}
        {hitsSections.length > 0 && <section className="set-card"><div className="set-card-head"><h3>Sections</h3></div>
          {hitsSections.map(s => <button key={s.id} className="settings-hit" onClick={() => open(s.id)}>{s.icon}<b>{s.label}</b><span className="muted small grow">{s.about}</span><span className="muted small">{s.group}</span></button>)}</section>}
        {hitsSettings.length > 0 && <section className="set-card"><div className="set-card-head"><h3>Settings</h3></div>
          {hitsSettings.map(e => <SettingRow key={e.id} entry={e} onChanged={changed} open={open} />)}</section>}
      </div> : <>
        {cur.page ? <Suspense fallback={<p className="muted">Loading</p>}>
          {section === 'activity' && <HistoryPage store={store} open={openItem} />}
          {section === 'insights' && <InsightsPage store={store} open={openItem} />}
          {section === 'backups' && <DataPage store={store} />}
        </Suspense> : <>
        <header className="settings-head"><div className="muted small">{cur.group}</div><h1>{cur.icon} {cur.label}</h1><p className="muted">{cur.about}</p></header>
        {here.length > 0 && <section className="set-card">{here.map(e => <SettingRow key={e.id} entry={e} onChanged={changed} />)}</section>}
        {section === 'notifications' && <NotifySettings />}
        {section === 'history' && <RecentChanges onUndone={changed} />}
        {section === 'ai-rules' && <section className="set-card"><div className="set-card-head"><h3>How approvals work</h3></div>
          <ol className="small steps">
            <li>Each AI has a freedom level (under AI agents): ask before every change, small changes on its own, or just do it.</li>
            <li>What it asks for waits on the <a className="link" href="#/approvals">Approvals</a> page: changes, tasks it wants to take, work it hands in, and signatures.</li>
            <li>Each request shows its risk, what approving does, and before and after. Approve or reject one, or many at once.</li>
            <li>Always allow a kind of change from one AI right from its request, so it stops asking for that.</li>
            <li>Rules every AI reads on each run (base rules, workspace rules, onboarding guide) are under <a className="link" href="#/settings/ai">AI agents</a>, Rules for every AI agent. Each AI's own rules: open it there.</li>
          </ol></section>}
        {FROM_TEAM.has(section) && <Suspense fallback={<p className="muted">Loading</p>}><TeamPage store={store} me={me} section={section} /></Suspense>}
        </>}
      </>}
    </main>
  </div>;
}

const plain = (v: unknown) => v === true ? 'On' : v === false ? 'Off' : Array.isArray(v) ? v.join(', ') || 'None' : v === null || v === undefined ? 'Not set' : String(v);
function RecentChanges({onUndone}: {onUndone: (e: SettingEntry) => void}) {
  const [list, setList] = useState<Change[] | null>(null);
  const load = () => api<Change[]>('/settings/history').then(setList).catch(() => setList([]));
  useEffect(() => { load(); }, []);
  if (!list) return null;
  if (!list.length) return <p className="muted">No changes yet. Settings you change show here, so you can undo them.</p>;
  return <section className="set-card">{list.map(c => <div key={c.id} className="set-item">
    <span className="grow"><b>{c.label}</b> <span className="muted small">{plain(c.before)} to {plain(c.after)}, {new Date(c.at).toLocaleString()}</span></span>
    <button className="btn ghost small" onClick={async () => { onUndone(await api<SettingEntry>(`/settings/history/${c.id}/undo`, {method: 'POST'})); load(); }}><Undo2 size={12} /> Undo</button>
  </div>)}</section>;
}
