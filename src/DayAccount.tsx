// Accountability: a pull-out column beside the day, on the same time cells, for what you actually did.
// Dragging a box from the day copies it here (the plan stays). Each entry can say what really got done.
import {useEffect, useRef, useState} from 'react';
import {ChevronLeft, ChevronRight, Palette, Plus, Timer, X} from 'lucide-react';
import type {TimeEntry} from './types.ts';
import type {Store} from './store.ts';

export type Actual = {id: string; text: string; itemId?: string | null; start: string; minutes: number; note?: string; from?: string | null; label?: string | null};
export type TimeLabel = {id: string; name: string; color: string};
const STANDARD: TimeLabel[] = [{id: 'done', name: 'Done', color: '#16a34a'}, {id: 'partial', name: "Didn't finish", color: '#d97706'}, {id: 'wasted', name: 'Wasted time', color: '#dc2626'}, {id: 'interrupted', name: 'Interrupted', color: '#7c3aed'}];
type Drag = {from: string; id: string; itemId?: string | null; text: string; grab?: number};
type Box = {id: string; text: string; itemId?: string | null; start: string; minutes: number};

const rid = () => Math.random().toString(36).slice(2, 10);
const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export function AccountTab({open, count, onToggle}: {open: boolean; count: number; onToggle: () => void}) {
  return <button className={'dp-acc-tab' + (open ? ' on' : '')} onClick={onToggle} title={open ? 'Hide Accountability' : 'Accountability: what you actually did'}>
    {open ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}<span>Accountability{count ? ` (${count})` : ''}</span>
  </button>;
}

export {STANDARD as STANDARD_LABELS};
export function AccountColumn(p: {store: Store; actual: Actual[]; startM: number; endM: number; px: number; slot: number; snap: number; nowM: number | null;
  label: (m: number) => string; blocks: Box[]; logged: TimeEntry[]; minuteOfTime: (iso: string) => number;
  readDrag: (e: React.DragEvent) => Drag | null; dragLen: (d: Drag) => number; dragging: React.MutableRefObject<Drag | null>;
  onChange: (fn: (a: Actual[]) => Actual[]) => void; openItem: (id: string) => void;
  labels: TimeLabel[]; onLabels: (l: TimeLabel[] | null) => void}) {
  const {store, actual, startM, endM, px, snap, label} = p;
  const [editing, setEditing] = useState<string | null>(null);
  const [labelsOpen, setLabelsOpen] = useState(false);
  const labelOf = (a: Actual) => a.label ? p.labels.find(l => l.id === a.label) : undefined;
  const [ghost, setGhost] = useState<{m: number; len: number} | null>(null);
  const colRef = useRef<HTMLDivElement>(null);
  const title = (a: Actual) => (a.itemId && store.items.get(a.itemId)?.title) || a.text;
  const clamp = (m: number) => Math.max(startM, Math.min(endM - snap, m));
  const at = (y: number) => { const r = colRef.current!.getBoundingClientRect(); return clamp(startM + Math.round((y - r.top) / px / snap) * snap); };
  const patch = (id: string, ch: Partial<Actual>) => p.onChange(list => list.map(a => a.id === id ? {...a, ...ch} : a));
  const remove = (id: string) => p.onChange(list => list.filter(a => a.id !== id));

  // An entry left with nothing in it goes away when you click off it, like a blank time box.
  const prev = useRef<string | null>(null);
  useEffect(() => {
    const was = prev.current; prev.current = editing;
    if (was && was !== editing) { const a = actual.find(x => x.id === was); if (a && !a.text.trim() && !a.itemId && !a.note?.trim()) remove(was); }
  }, [editing]);
  // Clicking anywhere outside the open entry (the day, the lists) closes it.
  useEffect(() => {
    if (!editing) return;
    const down = (e: MouseEvent) => { const t = e.target as HTMLElement; if (t.closest(`[data-acc="${editing}"]`)) return; setEditing(null);
      // On an empty time cell the click only closes the entry, it does not also start a new box.
      if (t.matches('.dp-grid, .dp-slot, .dp-hour, .dp-half, .dp-plan, .dp-acc-grid, .dp-acc-slot')) { e.stopPropagation(); e.preventDefault(); } };
    document.addEventListener('mousedown', down, true);
    return () => document.removeEventListener('mousedown', down, true);
  }, [editing]);
  // Entries that overlap split the width, like boxes on the day.
  const lanes = new Map<string, {i: number; n: number}>();
  { const sorted = [...actual].sort((a, b) => mins(a.start) - mins(b.start) || b.minutes - a.minutes);
    let group: Actual[] = [], end = -1, cols: number[] = [];
    const flush = () => { const n = Math.max(1, cols.length); group.forEach(a => { const l = lanes.get(a.id)!; lanes.set(a.id, {i: l.i, n}); }); group = []; cols = []; };
    for (const a of sorted) {
      const s = mins(a.start);
      if (s >= end) { flush(); end = -1; }
      let i = cols.findIndex(c => c <= s); if (i < 0) { i = cols.length; cols.push(0); }
      cols[i] = s + a.minutes; lanes.set(a.id, {i, n: 1}); group.push(a); end = Math.max(end, s + a.minutes);
    }
    flush(); }

  const dropMinute = (e: React.DragEvent, d: Drag) => at(e.clientY - (d.grab ?? 0));
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); e.stopPropagation(); setGhost(null);
    const d = p.readDrag(e); p.dragging.current = null;
    if (!d) return;
    const m = dropMinute(e, d);
    if (d.from === 'actual') { const a = actual.find(x => x.id === d.id); if (a) patch(a.id, {start: hhmm(m)}); return; }
    const b = d.from === 'block' ? p.blocks.find(x => x.id === d.id) : undefined;
    const len = b?.minutes ?? p.dragLen(d);
    p.onChange(list => [...list, {id: rid(), text: b?.text ?? d.text, ...((b?.itemId ?? d.itemId) ? {itemId: b?.itemId ?? d.itemId} : {}), start: hhmm(m), minutes: Math.max(snap, Math.min(len, endM - m)), ...(b ? {from: b.id} : {})}]);
  };
  const fromTimers = () => {
    const have = new Set(actual.map(a => a.from));
    const add = p.logged.filter(t => t.end && p.minuteOfTime(t.start) < 24 * 60 && !have.has('t:' + t.id)).map(t => {
      // Length is the time the timer logged (not the clock gap), cut at midnight; start rounds to 5 minutes.
      const s = Math.min(24 * 60 - 5, Math.round(p.minuteOfTime(t.start) / 5) * 5);
      const logged = t.minutes ?? (Date.parse(t.end!) - Date.parse(t.start)) / 60000;
      return {id: rid(), text: store.items.get(t.itemId)?.title ?? 'Timer', itemId: t.itemId, start: hhmm(s), minutes: Math.max(5, Math.min(24 * 60 - s, Math.round(logged / 5) * 5)), ...(t.note ? {note: t.note} : {}), from: 't:' + t.id} as Actual;
    });
    if (!add.length) { store.flash(p.logged.length ? 'Timers already copied' : 'No timers stopped on this day'); return; }
    p.onChange(list => [...list, ...add]);
    store.flash(`Added ${add.length} from timers`);
  };
  // Press on an empty cell and drag down to add what you did; a plain click adds 30 minutes.
  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || !(e.target as HTMLElement).matches('.dp-acc-grid, .dp-acc-slot')) return;
    if (editing) { setEditing(null); return; }
    e.preventDefault();
    const a = at(e.clientY); let from = a, to = a + 30, moved = false;
    setGhost({m: from, len: 30});
    const move = (ev: MouseEvent) => { const m = at(ev.clientY); if (Math.abs(m - a) >= snap) moved = true; if (!moved) return; from = Math.min(a, m); to = Math.max(a + snap, m); setGhost({m: from, len: to - from}); };
    const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); setGhost(null);
      const id = rid(); p.onChange(list => [...list, {id, text: '', start: hhmm(from), minutes: Math.max(snap, Math.min(to, endM) - from)}]); setEditing(id); };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  };
  const resize = (e: React.MouseEvent, a: Actual) => {
    e.preventDefault(); e.stopPropagation();
    const y0 = e.clientY, m0 = a.minutes;
    const move = (ev: MouseEvent) => patch(a.id, {minutes: Math.max(snap, Math.min(endM - mins(a.start), m0 + Math.round((ev.clientY - y0) / px / snap) * snap))});
    const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  };
  const total = actual.reduce((s, a) => s + a.minutes, 0);

  return <div className="dp-acc"
      onDragOver={e => { const d = p.dragging.current; if (!d) return; e.preventDefault(); const m = dropMinute(e, d); const b = d.from === 'block' ? p.blocks.find(x => x.id === d.id) : undefined;
        const len = d.from === 'actual' ? actual.find(x => x.id === d.id)?.minutes ?? 30 : b?.minutes ?? p.dragLen(d); if (ghost?.m !== m || ghost.len !== len) setGhost({m, len}); }}
      onDragLeave={e => { const r = e.currentTarget.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) setGhost(null); }}
      onDrop={onDrop}>
    <div className="dp-acc-head">
      <b>Accountability</b><span className="muted small">{total ? `${Math.floor(total / 60)}h ${total % 60}m` : 'What you did'}</span>
      <button className="icon" title="Add what your timers logged on this day" onClick={fromTimers}><Timer size={13} /></button>
      <button className={'icon' + (labelsOpen ? ' on' : '')} title="Time labels: names and colors" onClick={() => setLabelsOpen(v => !v)}><Palette size={13} /></button>
    </div>
    {labelsOpen && <div className="dp-acc-lwrap"><div className="dp-acc-labels">
      <div className="dp-acc-lhead"><b>Time labels</b><span className="muted small">click an entry to tag it</span><button className="icon" title="Close" onClick={() => setLabelsOpen(false)}><X size={12} /></button></div>
      {p.labels.map((l, i) => { const used = actual.filter(a => a.label === l.id).reduce((s, a) => s + a.minutes, 0);
        return <div key={l.id} className="dp-acc-lrow">
          <input type="color" value={l.color} title="Color" onChange={e => p.onLabels(p.labels.map((x, j) => j === i ? {...x, color: e.target.value} : x))} />
          <input className="dp-acc-lname" value={l.name} onChange={e => p.onLabels(p.labels.map((x, j) => j === i ? {...x, name: e.target.value} : x))} onBlur={e => { if (!e.target.value.trim()) p.onLabels(p.labels.map((x, j) => j === i ? {...x, name: 'Label'} : x)); }} />
          <span className="muted small">{used ? `${Math.floor(used / 60) ? Math.floor(used / 60) + 'h ' : ''}${used % 60}m` : ''}</span>
          <button className="icon" title="Delete label" onClick={() => p.onLabels(p.labels.filter((_, j) => j !== i))}><X size={12} /></button>
        </div>; })}
      <div className="dp-acc-lfoot">
        {p.labels.length < 20 && <button className="btn ghost small" onClick={() => p.onLabels([...p.labels, {id: 'l' + rid(), name: 'New label', color: '#0ea5e9'}])}><Plus size={12} /> Add label</button>}
        <button className="btn ghost small" title="Go back to Done, Didn't finish, Wasted time, Interrupted" onClick={() => p.onLabels(null)}>Standard labels</button>
      </div>
    </div></div>}
    <div ref={colRef} className="dp-acc-grid" style={{height: (endM - startM) * px}} onMouseDown={onMouseDown}>
      {Array.from({length: (endM - startM) / p.slot}, (_, k) => { const m = startM + k * p.slot; return <div key={m} className={'dp-acc-slot' + (m % 60 === 0 ? ' hour' : '')} style={{top: (m - startM) * px, height: p.slot * px}} />; })}
      {p.nowM !== null && p.nowM >= startM && p.nowM <= endM && <div className="dp-acc-now" style={{top: (p.nowM - startM) * px}} />}
      {ghost && <div className="dp-ghost drop" style={{top: (ghost.m - startM) * px, height: ghost.len * px}}>{label(ghost.m)} to {label(ghost.m + ghost.len)}</div>}
      {actual.filter(a => mins(a.start) + a.minutes > startM).map(a => {
        const s = Math.max(startM, mins(a.start)), h = Math.max(snap, a.minutes - (s - mins(a.start))) * px, it = a.itemId ? store.items.get(a.itemId) : undefined;
        const on = editing === a.id;
        const ln = lanes.get(a.id) ?? {i: 0, n: 1}, w = on ? {left: 4, right: 4} : {left: `calc(4px + ${ln.i} * (100% - 8px) / ${ln.n})`, right: 'auto', width: `calc((100% - 8px) / ${ln.n} - 2px)`};
        return <div key={a.id} data-acc={a.id} title={on ? undefined : `${title(a) || 'What did you do?'}, ${label(mins(a.start))} to ${label(mins(a.start) + a.minutes)}${labelOf(a) ? ' · ' + labelOf(a)!.name : ''}${a.note ? '\n\n' + a.note : ''}`} className={'dp-acc-entry' + (on ? ' on' : '') + (a.from ? ' copied' : '') + (labelOf(a) ? ' labeled' : '')} style={{...w, top: (s - startM) * px, minHeight: h, height: on ? undefined : h, ...(labelOf(a) ? {'--lc': labelOf(a)!.color} as React.CSSProperties : {})}}
          draggable={!on} onDragStart={e => { const r = e.currentTarget.getBoundingClientRect(); const d = {from: 'actual', id: a.id, text: a.text, grab: e.clientY - r.top}; p.dragging.current = d; e.dataTransfer.setData('application/x-plan', JSON.stringify(d)); e.dataTransfer.effectAllowed = 'move'; }}
          onDragEnd={() => { p.dragging.current = null; setGhost(null); }}
          onClick={e => { if ((e.target as HTMLElement).closest('button, input, textarea, a')) return; setEditing(a.id); }}>
          <div className="dp-acc-row">
            {on && !it ? <input autoFocus className="dp-acc-title" value={a.text} placeholder="What did you do?" onChange={e => patch(a.id, {text: e.target.value})} onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') setEditing(null); }} />
              : <span className="dp-acc-title">{it ? <a onClick={() => p.openItem(it.id)}>{title(a)}</a> : title(a) || <i className="muted">What did you do?</i>}</span>}
            {labelOf(a) && !on && <span className="dp-acc-ltag">{labelOf(a)!.name}</span>}
            <span className="dp-acc-time">{label(mins(a.start))} to {label(mins(a.start) + a.minutes)}</span>
            <button className="icon" title="Remove" onClick={() => { if (editing === a.id) setEditing(null); remove(a.id); }}><X size={12} /></button>
          </div>
          {on ? <textarea className="dp-acc-note" autoFocus={!!it} value={a.note ?? ''} placeholder="What actually got done" rows={2} onChange={e => patch(a.id, {note: e.target.value})} onKeyDown={e => { if (e.key === 'Escape') setEditing(null); }} />
            : a.note ? <div className="dp-acc-notetext">{a.note}</div> : null}
          {on && <div className="dp-acc-chips">{p.labels.map(l => <button key={l.id} className={'dp-acc-chip' + (a.label === l.id ? ' on' : '')} style={{'--lc': l.color} as React.CSSProperties}
            onClick={() => patch(a.id, {label: a.label === l.id ? null : l.id})}>{l.name}</button>)}
            <button className="dp-acc-chip edit" title="Edit names and colors" onClick={() => setLabelsOpen(true)}><Palette size={11} /></button></div>}
          <span className="dp-resize" title="Drag to change the length" onMouseDown={e => resize(e, a)} onClick={e => e.stopPropagation()} />
        </div>;
      })}
    </div>
  </div>;
}
