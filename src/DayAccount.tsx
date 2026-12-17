// Accountability: a pull-out column beside the day, on the same time cells, for what you actually did.
// Dragging a box from the day copies it here (the plan stays). Each entry can say what really got done.
import {useEffect, useRef, useState} from 'react';
import {ChevronLeft, ChevronRight, Timer, X} from 'lucide-react';
import type {TimeEntry} from './types.ts';
import type {Store} from './store.ts';

export type Actual = {id: string; text: string; itemId?: string | null; start: string; minutes: number; note?: string; from?: string | null};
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

export function AccountColumn(p: {store: Store; actual: Actual[]; startM: number; endM: number; px: number; slot: number; snap: number; nowM: number | null;
  label: (m: number) => string; blocks: Box[]; logged: TimeEntry[]; minuteOfTime: (iso: string) => number;
  readDrag: (e: React.DragEvent) => Drag | null; dragLen: (d: Drag) => number; dragging: React.MutableRefObject<Drag | null>;
  onChange: (fn: (a: Actual[]) => Actual[]) => void; openItem: (id: string) => void}) {
  const {store, actual, startM, endM, px, snap, label} = p;
  const [editing, setEditing] = useState<string | null>(null);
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
    const add = p.logged.filter(t => t.end && !have.has('t:' + t.id)).map(t => {
      const s = p.minuteOfTime(t.start), e = p.minuteOfTime(t.end!);
      return {id: rid(), text: store.items.get(t.itemId)?.title ?? 'Timer', itemId: t.itemId, start: hhmm(Math.max(0, s)), minutes: Math.max(5, (e > s ? e : 24 * 60) - s), ...(t.note ? {note: t.note} : {}), from: 't:' + t.id} as Actual;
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
    </div>
    <div ref={colRef} className="dp-acc-grid" style={{height: (endM - startM) * px}} onMouseDown={onMouseDown}>
      {Array.from({length: (endM - startM) / p.slot}, (_, k) => { const m = startM + k * p.slot; return <div key={m} className={'dp-acc-slot' + (m % 60 === 0 ? ' hour' : '')} style={{top: (m - startM) * px, height: p.slot * px}} />; })}
      {p.nowM !== null && p.nowM >= startM && p.nowM <= endM && <div className="dp-acc-now" style={{top: (p.nowM - startM) * px}} />}
      {ghost && <div className="dp-ghost drop" style={{top: (ghost.m - startM) * px, height: ghost.len * px}}>{label(ghost.m)} to {label(ghost.m + ghost.len)}</div>}
      {actual.filter(a => mins(a.start) + a.minutes > startM).map(a => {
        const s = Math.max(startM, mins(a.start)), h = Math.max(snap, a.minutes - (s - mins(a.start))) * px, it = a.itemId ? store.items.get(a.itemId) : undefined;
        const on = editing === a.id;
        return <div key={a.id} className={'dp-acc-entry' + (on ? ' on' : '') + (a.from ? ' copied' : '')} style={{top: (s - startM) * px, minHeight: h, height: on ? undefined : h}}
          draggable={!on} onDragStart={e => { const r = e.currentTarget.getBoundingClientRect(); const d = {from: 'actual', id: a.id, text: a.text, grab: e.clientY - r.top}; p.dragging.current = d; e.dataTransfer.setData('application/x-plan', JSON.stringify(d)); e.dataTransfer.effectAllowed = 'move'; }}
          onDragEnd={() => { p.dragging.current = null; setGhost(null); }}
          onClick={e => { if ((e.target as HTMLElement).closest('button, input, textarea, a')) return; setEditing(a.id); }}>
          <div className="dp-acc-row">
            {on && !it ? <input autoFocus className="dp-acc-title" value={a.text} placeholder="What did you do?" onChange={e => patch(a.id, {text: e.target.value})} onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') setEditing(null); }} />
              : <span className="dp-acc-title">{it ? <a onClick={() => p.openItem(it.id)}>{title(a)}</a> : title(a) || <i className="muted">What did you do?</i>}</span>}
            <span className="dp-acc-time">{label(mins(a.start))} to {label(mins(a.start) + a.minutes)}</span>
            <button className="icon" title="Remove" onClick={() => { if (editing === a.id) setEditing(null); remove(a.id); }}><X size={12} /></button>
          </div>
          {on ? <textarea className="dp-acc-note" autoFocus={!!it} value={a.note ?? ''} placeholder="What actually got done" rows={2} onChange={e => patch(a.id, {note: e.target.value})} onKeyDown={e => { if (e.key === 'Escape') setEditing(null); }} />
            : a.note ? <div className="dp-acc-notetext">{a.note}</div> : null}
          <span className="dp-resize" title="Drag to change the length" onMouseDown={e => resize(e, a)} onClick={e => e.stopPropagation()} />
        </div>;
      })}
    </div>
  </div>;
}
