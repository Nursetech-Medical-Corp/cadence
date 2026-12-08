// Day planner Repeats: things to do every day (or some weekdays) that stay on the side from day to day.
// Check one off for the day; it stays listed. Streaks, a 14-day strip, perfect days and milestones keep score.
// Server: server/repeats.ts. Drag a brain dump line, a top 3 line or a task here to make it a repeat;
// drag a repeat onto the day to box it.
import {useEffect, useState} from 'react';
import {Flame, GripVertical, Link2, Plus, RotateCcw, Trophy, X, CalendarDays} from 'lucide-react';
import {api, type Store} from './store.ts';
import {itemKey, Popover} from './components.tsx';
import {uiConfirm} from './dialogs.tsx';

type Mark = {date: string; state: 'done' | 'missed' | 'off' | 'today' | 'before'};
export type RepeatRow = {id: string; text: string; title: string; itemId: string | null; days: number[]; untilDone: boolean; finished: string | null;
  dueToday: boolean; doneToday: boolean; streak: number; best: number; total: number; last14: Mark[]; nextMilestone: number | null; itemDone: boolean};
type List = {date: string; repeats: RepeatRow[]; finished: RepeatRow[]; today: {due: number; done: number}; perfectDays: number};
type Dropped = {from: string; id: string; itemId?: string | null; text: string};

const DAY = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const daysLabel = (d: number[]) => d.length === 7 ? 'Every day' : d.join() === '1,2,3,4,5' ? 'Weekdays' : d.join() === '0,6' ? 'Weekends' : d.map(x => DAY[x]).join(' ');
const STATE_LABEL: Record<Mark['state'], string> = {done: 'done', missed: 'missed', off: 'not scheduled', today: 'today, not done yet', before: 'before it started'};

export function RepeatsSection({store, date, open, dragProps, readDrop, onMovedIn}: {store: Store; date: string; open: (id: string) => void;
  dragProps: (d: {from: 'repeat'; id: string; itemId?: string | null; text: string}) => object;
  readDrop: (e: React.DragEvent) => Dropped | null; onMovedIn: (d: Dropped) => void}) {
  const [list, setList] = useState<List | null>(null);
  const [text, setText] = useState('');
  const [edit, setEdit] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [err, setErr] = useState('');
  const load = () => api<List>(`/day/repeats?date=${date}`).then(setList).catch(e => setErr(String(e?.message ?? e)));
  useEffect(() => { void load(); }, [date, store.tick]);
  const future = date > store.today;
  const fail = (e: unknown) => setErr(e instanceof Error ? e.message : String(e));
  const add = async (body: {text?: string; itemId?: string | null}) => {
    setErr('');
    try { await api('/day/repeats', {method: 'POST', body}); setText(''); await load(); return true; } catch (e) { fail(e); return false; }
  };
  const check = async (r: RepeatRow) => {
    // Show the tick at once; the server's answer (streak, score) follows.
    setList(l => l && {...l, repeats: l.repeats.map(x => x.id === r.id ? {...x, doneToday: !x.doneToday} : x)});
    try {
      const res = await api<{hitMilestone: number | null; today: {due: number; done: number}}>(`/day/repeats/${r.id}/check`, {method: 'POST', body: {date}});
      if (res.hitMilestone) store.flash(`${res.hitMilestone} in a row: ${r.title}. Keep it going.`);
      else if (res.today.due && res.today.done === res.today.due && !r.doneToday) store.flash('Every repeat done today. Perfect day.');
      await load();
    } catch (e) { fail(e); await load(); }
  };
  const patch = async (r: RepeatRow, body: object) => { try { await api(`/day/repeats/${r.id}`, {method: 'PATCH', body}); await load(); } catch (e) { fail(e); } };
  const remove = async (r: RepeatRow) => {
    if (r.total > 0 && !(await uiConfirm(`Delete "${r.title}" and its history (${r.total} day${r.total === 1 ? '' : 's'} done, best run ${r.best})? To keep the record, use Finish instead.`))) return;
    try { await api(`/day/repeats/${r.id}`, {method: 'DELETE'}); await load(); } catch (e) { fail(e); }
  };
  // Tasks that match what is typed, to tie the new repeat to a task or project.
  const q = text.trim().toLowerCase();
  const found = q.length < 2 ? [] : [...store.items.values()].filter(i => !i.completed && !i.recur?.spawned &&
    (itemKey(i, store.projects).toLowerCase() === q || i.title.toLowerCase().includes(q))).slice(0, 5);
  const drop = async (e: React.DragEvent) => {
    e.preventDefault(); e.stopPropagation(); setOver(false);
    const d = readDrop(e);
    if (!d || d.from === 'repeat') return;
    if (await add({text: d.text, itemId: d.itemId ?? null})) onMovedIn(d);
  };
  if (!list) return <section className="dp-sec dp-repeats"><span className="muted small">{err || 'Loading'}</span></section>;
  const {today} = list;
  return <section className={'dp-sec dp-repeats' + (over ? ' drop-on' : '')} onDragOver={e => { e.preventDefault(); if (!over) setOver(true); }}
    onDragLeave={e => { const r = e.currentTarget.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) setOver(false); }} onDrop={drop}>
    {list.repeats.length > 0 && <div className="rp-score small">
      <span title="Repeats due today that you checked off"><b>{today.done}/{today.due}</b> today</span>
      <span title="Days in a row with every repeat done"><Trophy size={12} /> <b>{list.perfectDays}</b> perfect day{list.perfectDays === 1 ? '' : 's'} in a row</span>
    </div>}
    {list.repeats.map(r => {
      const key = r.itemId ? store.items.get(r.itemId) : undefined;
      return <div key={r.id} className={'rp-row' + (r.doneToday ? ' done' : '') + (r.dueToday ? '' : ' off')} {...dragProps({from: 'repeat', id: r.id, itemId: r.itemId, text: r.title})}>
        <GripVertical size={12} className="rp-grip" aria-hidden />
        <input type="checkbox" checked={r.doneToday} disabled={future} onChange={() => void check(r)}
          aria-label={`${r.title}: ${r.doneToday ? 'done' : 'not done'} for this day`} title={future ? 'You can check off today or earlier' : r.dueToday ? 'Done for this day' : 'Not scheduled this day; checking still counts'} />
        <span className="rp-main">
          <span className="rp-title">
            {key ? <button className="link" onClick={() => open(key.id)} title="Open the task"><span className="dp-key">{itemKey(key, store.projects)}</span> {r.title}</button> : r.title}
            {r.untilDone && <span className="rp-until" title="Leaves Repeats when this task or project is done"><Link2 size={10} /> until done</span>}
          </span>
          <span className="rp-strip" aria-label={`Last 14 days: ${r.last14.filter(m => m.state === 'done').length} done`}>
            {r.last14.map(m => <i key={m.date} className={'rp-dot ' + m.state} title={`${m.date}: ${STATE_LABEL[m.state]}`} />)}
          </span>
        </span>
        <span className={'rp-streak' + (r.streak ? ' hot' : '')} title={`Streak ${r.streak} (scheduled days in a row). Best ${r.best}. ${r.total} done in all.${r.nextMilestone ? ` ${r.nextMilestone - r.streak} more for ${r.nextMilestone}.` : ''}`}>
          <Flame size={12} /> {r.streak}
        </span>
        <span className="rp-tools">
          <button data-pop-trigger className="icon" aria-label={`When ${r.title} repeats`} title={daysLabel(r.days)} onClick={() => setEdit(edit === r.id ? null : r.id)}><CalendarDays size={12} /></button>
          <Popover open={edit === r.id} onClose={() => setEdit(null)}>
            <div className="rp-edit">
              <div className="small muted">Repeats on</div>
              <div className="rp-days">{DAY.map((d, n) => { const on = r.days.includes(n); return <button key={d} className={'chip-toggle' + (on ? ' on' : '')} aria-pressed={on}
                onClick={() => { const next = on ? r.days.filter(x => x !== n) : [...r.days, n]; if (next.length) void patch(r, {days: next}); }}>{d}</button>; })}</div>
              <div className="rp-days"><button className="btn ghost small" onClick={() => void patch(r, {days: [1, 2, 3, 4, 5]})}>Weekdays</button><button className="btn ghost small" onClick={() => void patch(r, {days: [0, 1, 2, 3, 4, 5, 6]})}>Every day</button></div>
              {r.itemId && <label className="small"><input type="checkbox" checked={r.untilDone} onChange={e => void patch(r, {untilDone: e.target.checked})} /> Until the task is done</label>}
              <button className="btn ghost small" onClick={() => { setEdit(null); void patch(r, {finished: true}); }} title="Stop it and keep its record under Finished">Finish it</button>
            </div>
          </Popover>
          <button className="icon" aria-label={`Delete ${r.title}`} title="Delete" onClick={() => void remove(r)}><X size={12} /></button>
        </span>
      </div>;
    })}
    {!list.repeats.length && <p className="small muted rp-empty">Things to do every day, like a workout or a sprint goal. Check them off each day and build a streak. Type one below, or drag a line or task here.</p>}
    <div className="rp-add">
      <Plus size={13} className="muted" />
      <input className="plain-input" placeholder="Add a repeat, Enter" value={text} onChange={e => setText(e.target.value)} aria-label="Add a repeat"
        onKeyDown={e => { if (e.key === 'Enter' && text.trim()) void add({text: text.trim()}); }} />
    </div>
    {found.length > 0 && <div className="rp-found">
      <span className="small muted">Or tie it to a task or project (stays until it is done):</span>
      {found.map(i => <button key={i.id} className="pop-row small" onClick={() => void add({itemId: i.id})}><Link2 size={11} /> <span className="dp-key">{itemKey(i, store.projects)}</span> {i.title}</button>)}
    </div>}
    {err && <div className="small" style={{color: 'var(--danger)'}} role="alert">{err}</div>}
    {list.finished.length > 0 && <details className="rp-finished small">
      <summary>Finished ({list.finished.length})</summary>
      {list.finished.map(r => <div key={r.id} className="rp-fin-row"><Trophy size={12} /> <span className="grow">{r.title}</span>
        <span className="muted">best run {r.best}, {r.total} days</span>
        <button className="icon" aria-label={`Bring back ${r.title}`} title="Bring it back" onClick={() => void patch(r, {finished: false, untilDone: false})}><RotateCcw size={12} /></button></div>)}
    </details>}
  </section>;
}
