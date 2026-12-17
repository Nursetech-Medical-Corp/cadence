// Day planner: one page per person per day to get out of overwhelm.
// Top 3 priorities, a brain dump, and time boxes laid on the day like a calendar. Entries can be plain text or
// real tasks. Time boxes can carry a reminder that goes to the person's phone and desktop at its start.
import {randomBytes} from 'node:crypto';
import type {Tasks} from './service.ts';
import {Invalid, NotFound} from './errors.ts';
import type {Item} from '../src/types.ts';
import {checkEntries, entryDone, sameEntries, type TaskInfo} from '../src/daycheck.ts';
import {calendarSettings, listEvents, localDay, localTime, validTz, zoned} from './events.ts';
import {markBoxedToday, personDay} from './todaystatus.ts';

/** A line of the plan: plain text, or a task (itemId). done is only used for plain text; tasks are done when completed. */
export type Entry = {id: string; text: string; itemId?: string | null; done?: boolean};
/** A time box: start "HH:MM" on the plan's day, minutes long. at is the same moment as an ISO time (set by the app, which knows the time zone). */
export type Block = Entry & {start: string; minutes: number; at?: string | null; remind?: boolean; notified?: boolean;
  /** With remind: how many minutes before the start the reminder comes (0 at the start, up to a day). */
  remindBefore?: number;
  /** Tasks tied to this box: done in it or to discuss in it (a meeting, a call). */
  links?: string[];
  /** The calendar event this box stands for (Cadence or synced Google event). */
  eventId?: string | null;
  note?: string;
  /** Where the box was planned before it was fitted to logged time, so the plan stays visible and can come back. */
  planned?: {start: string; minutes: number} | null;
  /** Fitted to time logged with timers. */
  fitted?: boolean;
  /** Box color: a Google Calendar color id, 1 to 11 (kept when the box becomes a calendar event). */
  color?: string | null};
/** Accountability: what was actually done, on the same time grid. A copy of a box (from) or typed in, with a note of what got done. */
export type Actual = {id: string; text: string; itemId?: string | null; start: string; minutes: number; note?: string; from?: string | null; label?: string | null};
/** Time labels for Accountability entries (Done, Wasted time...): a person setting, editable, each with a color. */
export type TimeLabel = {id: string; name: string; color: string};
export const DEFAULT_LABELS: TimeLabel[] = [
  {id: 'done', name: 'Done', color: '#16a34a'}, {id: 'partial', name: "Didn't finish", color: '#d97706'},
  {id: 'wasted', name: 'Wasted time', color: '#dc2626'}, {id: 'interrupted', name: 'Interrupted', color: '#7c3aed'}];
export const timeLabels = (tasks: Tasks, person: string): TimeLabel[] => { const v = tasks.prefs(person).accLabels; return Array.isArray(v) ? v as TimeLabel[] : DEFAULT_LABELS; };
function cleanLabels(v: unknown): TimeLabel[] {
  if (!Array.isArray(v) || v.length > 20) throw new Invalid('Up to 20 time labels');
  const seen = new Set<string>();
  return v.map((l: any) => {
    const name = String(l?.name ?? '').trim().slice(0, 40); if (!name) throw new Invalid('Each time label needs a name');
    const color = String(l?.color ?? ''); if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new Invalid('Colors look like #16a34a');
    let id = String(l?.id ?? '').slice(0, 40) || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || rid();
    while (seen.has(id)) id = rid(); seen.add(id);
    return {id, name, color};
  });
}
/** tz: the time zone the day is planned in (IANA, like America/Denver). Box times are wall-clock times there. */
export type DayPlan = {person: string; date: string; top: Entry[]; dump: Entry[]; blocks: Block[]; actual: Actual[]; dayStart: number; dayEnd: number; slot: number; tz: string; updated: string | null;
  /** Your setting (not per day): every time box reminds you, on every day, until you turn it off. */
  remindAll: boolean;
  /** Your setting (not per day): the labels you tag Accountability entries with. */
  labels: TimeLabel[]};

const rid = () => randomBytes(5).toString('hex');
const migrated = new WeakSet<object>();
export function migrateDayPlans(tasks: Tasks) {
  if (migrated.has(tasks.db)) return;
  tasks.db.exec('create table if not exists day_plans (person text not null, date text not null, data text not null, updated text not null, primary key (person, date))');
  migrated.add(tasks.db);
}
const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** A time written in a line, like "2PM meeting", "call at 9:30am" or "14:00 standup", in minutes from midnight. */
export function timeIn(text: string): number | null {
  const m = /\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(am|pm)\b/i.exec(text);
  if (m) return (Number(m[1]) % 12 + (m[3].toLowerCase() === 'pm' ? 12 : 0)) * 60 + Number(m[2] ?? 0);
  const h = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(text);
  return h ? Number(h[1]) * 60 + Number(h[2]) : null;
}
const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** hintTz: where the person is now (their browser); a day not saved yet takes it, before the calendar settings' zone. */
export function getDayPlan(tasks: Tasks, person: string, date: string, hintTz?: string): DayPlan {
  migrateDayPlans(tasks);
  if (!DATE.test(date)) throw new Invalid('Date must look like 2026-11-14');
  tasks.person(person);
  const r = tasks.db.prepare('select data, updated from day_plans where person = ? and date = ?').get(person, date) as {data: string; updated: string} | undefined;
  const d = r ? JSON.parse(r.data) : {};
  // New days start from the person's working hours and time zone (Team page, calendar settings).
  let cs: {workStart: string; workEnd: string; tz: string};
  try { cs = calendarSettings(tasks, person); } catch { cs = {workStart: '09:00', workEnd: '17:00', tz: 'UTC'}; }
  const hour = (t: string, up = false) => { const m = mins(t); return Math.min(24, Math.max(0, up ? Math.ceil(m / 60) : Math.floor(m / 60))); };
  return {person, date, top: d.top ?? [], dump: d.dump ?? [], blocks: d.blocks ?? [], actual: d.actual ?? [], dayStart: d.dayStart ?? hour(cs.workStart), dayEnd: d.dayEnd ?? Math.max(hour(cs.workStart) + 1, hour(cs.workEnd, true)),
    slot: d.slot ?? 30, tz: d.tz ?? (hintTz && validTz(hintTz) ? hintTz : cs.tz), updated: r?.updated ?? null, remindAll: remindsAll(tasks, person), labels: timeLabels(tasks, person)};
}

function cleanEntry(tasks: Tasks, e: Partial<Entry>, allowEmpty = false): Entry {
  if (!e || typeof e !== 'object') throw new Invalid('Each entry must be an object');
  const out: Entry = {id: typeof e.id === 'string' && e.id ? e.id.slice(0, 40) : rid(), text: String(e.text ?? '').slice(0, 500)};
  if (e.itemId) { const it = tasks.findItem(e.itemId); out.itemId = it.id; if (!out.text) out.text = it.title; }
  if (!out.text && !out.itemId && !allowEmpty) throw new Invalid('An entry needs text or a task');
  if (e.done) out.done = true;
  return out;
}
/** Remind all: a person setting kept in prefs (dayRemindAll), so it carries over from day to day. */
export const remindsAll = (tasks: Tasks, person: string) => tasks.prefs(person).dayRemindAll === true;
export type DayPatch = Partial<Pick<DayPlan, 'top' | 'dump' | 'blocks' | 'actual' | 'dayStart' | 'dayEnd' | 'slot' | 'tz' | 'remindAll' | 'labels'>>;
export function updateDayPlan(tasks: Tasks, person: string, date: string, patch: DayPatch): DayPlan {
  if (patch.remindAll !== undefined) tasks.setPref(person, 'dayRemindAll', patch.remindAll ? true : null);
  if (patch.labels !== undefined) tasks.setPref(person, 'accLabels', patch.labels === null ? null : cleanLabels(patch.labels));
  const cur = getDayPlan(tasks, person, date);
  const next = {...cur};
  if (patch.tz !== undefined) { if (!validTz(String(patch.tz))) throw new Invalid(`Unknown time zone ${patch.tz}`); next.tz = String(patch.tz); }
  // The moment each box starts, from its wall-clock time in the plan's zone (daylight saving included).
  const [y, mo, da] = date.split('-').map(Number);
  const momentOf = (start: string) => zoned(y, mo, da, Number(start.slice(0, 2)), Number(start.slice(3, 5)), next.tz).toISOString();
  if (patch.top !== undefined) { if (!Array.isArray(patch.top) || patch.top.length > 3) throw new Invalid('Top priorities hold up to 3'); next.top = patch.top.map(e => cleanEntry(tasks, e)); }
  if (patch.dump !== undefined) { if (!Array.isArray(patch.dump) || patch.dump.length > 300) throw new Invalid('The brain dump holds up to 300 lines'); next.dump = patch.dump.map(e => cleanEntry(tasks, e)); }
  if (patch.blocks !== undefined) {
    if (!Array.isArray(patch.blocks) || patch.blocks.length > 200) throw new Invalid('A day holds up to 200 time boxes');
    next.blocks = patch.blocks.map(b => {
      const e = cleanEntry(tasks, b, true);
      if (!TIME.test(String(b.start))) throw new Invalid('Time boxes start at a time like 09:30');
      const minutes = Math.round(Number(b.minutes));
      if (!(minutes >= 5 && minutes <= 24 * 60)) throw new Invalid('A time box is 5 minutes to 24 hours');
      if (b.at && Number.isNaN(Date.parse(b.at))) throw new Invalid('at must be an ISO time');
      const old = cur.blocks.find(x => x.id === e.id);
      // Moving a box or changing its reminder arms the reminder again.
      const before = Math.max(0, Math.min(1440, Math.round(Number(b.remindBefore ?? 0)) || 0));
      const notified = !!old?.notified && old.start === b.start && old.at === momentOf(b.start) && (!!b.remind || cur.remindAll) && (old.remindBefore ?? 0) === before;
      const links = Array.isArray(b.links) ? [...new Set(b.links.slice(0, 50).map(x => tasks.findItem(String(x)).id))] : [];
      return {...e, start: b.start, minutes, at: momentOf(b.start), remind: !!b.remind, ...(b.remind && before ? {remindBefore: before} : {}), ...(notified ? {notified: true} : {}),
        ...(links.length ? {links} : {}), ...(b.eventId ? {eventId: String(b.eventId).slice(0, 200)} : {}), ...(b.note ? {note: String(b.note).slice(0, 5000)} : {}),
        ...(b.planned && TIME.test(String(b.planned.start)) && Number(b.planned.minutes) > 0 ? {planned: {start: b.planned.start, minutes: Math.round(Number(b.planned.minutes))}} : {}), ...(b.fitted ? {fitted: true} : {}), ...(b.color && /^([1-9]|1[01])$/.test(String(b.color)) ? {color: String(b.color)} : {})};
    });
  }
  if (patch.actual !== undefined) {
    if (!Array.isArray(patch.actual) || patch.actual.length > 200) throw new Invalid('Accountability holds up to 200 entries a day');
    next.actual = patch.actual.map(a => {
      const e = cleanEntry(tasks, a, true);
      if (!TIME.test(String(a.start))) throw new Invalid('Accountability entries start at a time like 09:30');
      const minutes = Math.round(Number(a.minutes));
      if (!(minutes >= 5 && minutes <= 24 * 60)) throw new Invalid('An accountability entry is 5 minutes to 24 hours');
      return {id: e.id, text: e.text, ...(e.itemId ? {itemId: e.itemId} : {}), start: a.start, minutes, ...(a.note ? {note: String(a.note).slice(0, 5000)} : {}), ...(a.from ? {from: String(a.from).slice(0, 40)} : {}), ...(a.label ? {label: String(a.label).slice(0, 40)} : {})};
    });
  }
  if (patch.dayStart !== undefined || patch.dayEnd !== undefined) {
    const s = Math.round(Number(patch.dayStart ?? cur.dayStart)), e = Math.round(Number(patch.dayEnd ?? cur.dayEnd));
    if (!(s >= 0 && e <= 24 && s < e)) throw new Invalid('The day runs from an hour 0 to 23 to a later hour up to 24');
    next.dayStart = s; next.dayEnd = e;
  }
  if (patch.slot !== undefined) { if (![15, 30, 60].includes(Number(patch.slot))) throw new Invalid('Slots are 15, 30 or 60 minutes'); next.slot = Number(patch.slot); }
  const updated = new Date().toISOString();
  tasks.db.prepare('insert into day_plans (person, date, data, updated) values (?,?,?,?) on conflict(person, date) do update set data = excluded.data, updated = excluded.updated')
    .run(person, date, JSON.stringify({top: next.top, dump: next.dump, blocks: next.blocks.map(b => ({...b, at: momentOf(b.start)})), actual: next.actual, dayStart: next.dayStart, dayEnd: next.dayEnd, slot: next.slot, tz: next.tz}), updated);
  // Tasks just put in a box on the person's current day move to Today (in spaces that have that status).
  if (patch.blocks !== undefined && date === personDay(tasks, person)) {
    const had = new Set(cur.blocks.map(b => b.itemId).filter(Boolean));
    markBoxedToday(tasks, next.blocks.map(b => b.itemId).filter((x): x is string => !!x && !had.has(x)), person);
  }
  tasks.emit({kind: 'dayplan', person});
  return {...next, blocks: next.blocks.map(b => ({...b, at: momentOf(b.start)})), updated};
}

const taskInfo = (tasks: Tasks): TaskInfo => id => { try { const it = tasks.item(id); return {title: it.title, completed: !!it.completed}; } catch { return undefined; } };
/** The task a check-off of entry id would complete or reopen (the same task, or a task with the same text on the page), or null. */
export function dayEntryTask(tasks: Tasks, person: string, date: string, id: string): string | null {
  const plan = getDayPlan(tasks, person, date);
  return sameEntries(plan, id, taskInfo(tasks))?.itemId ?? null;
}
/**
 * Check a line of the day off (or back on, with done false) everywhere it shows: the top 3, the brain dump and the
 * time boxes (same task, or the same text). A line that is a task also completes or reopens the task.
 * Leave done out to flip it. The task changes as actor, so its rules apply (AI agents cannot complete work).
 */
export function checkDayEntry(tasks: Tasks, person: string, date: string, id: string, done?: boolean, actor: string | null = null): DayPlan {
  const plan = getDayPlan(tasks, person, date), info = taskInfo(tasks);
  const e = [...plan.top, ...plan.dump, ...plan.blocks].find(x => x.id === id);
  if (!e) throw new NotFound(`No line ${id} on ${date}`);
  const want = done ?? !entryDone(plan, e, info);
  const r = checkEntries(plan, id, want, info)!;
  if (r.itemId) {
    const it = tasks.item(r.itemId);
    if (!!it.completed !== want) {
      const p = tasks.project(it.projectId);
      const status = want ? p.statuses.find(s => s.category === 'done')?.id : p.statuses.find(s => s.category === 'todo')?.id ?? p.statuses[0].id;
      if (!status) throw new Invalid(`${p.name} has no Done status`);
      tasks.updateItem(it.id, {status}, actor);
    }
  }
  return updateDayPlan(tasks, person, date, {top: r.plan.top, dump: r.plan.dump, blocks: r.plan.blocks});
}

/**
 * Fill the day from a time on: top 3 first, then tasks due today and overdue, then the brain dump, each in the
 * next free gap. Uses each task's estimate (30 minutes when it has none). Things already boxed or done are skipped.
 * Without from: today starts now (in the plan's time zone), any other day at the start of the planning hours.
 * Meetings and other calendar events on the day are left free.
 */
export function autoSchedule(tasks: Tasks, person: string, date: string, opts: {from?: string; offsetMinutes?: number; include?: ('top' | 'due' | 'dump')[]} = {}): DayPlan {
  const plan = getDayPlan(tasks, person, date);
  const nowHere = localTime(new Date(), plan.tz);
  const from = opts.from && TIME.test(opts.from) ? mins(opts.from) : localDay(new Date(), plan.tz) === date ? nowHere.minutes : plan.dayStart * 60;
  const start = Math.max(plan.dayStart * 60, Math.ceil(from / plan.slot) * plan.slot), end = plan.dayEnd * 60;
  const include = new Set(opts.include ?? ['top', 'due', 'dump']);
  const isDone = (e: Entry) => { if (e.itemId) { try { return !!tasks.item(e.itemId).completed; } catch { return true; } } return entryDone(plan, e, taskInfo(tasks)); };
  const boxed = new Set(plan.blocks.flatMap(b => b.itemId ? [b.itemId, b.text.toLowerCase()] : [b.text.toLowerCase()]));
  const want: Entry[] = [];
  const addIf = (e: Entry) => { if (isDone(e) || (e.itemId ? boxed.has(e.itemId) : boxed.has(e.text.toLowerCase())) || want.some(w => (e.itemId && w.itemId === e.itemId) || w.text.toLowerCase() === e.text.toLowerCase())) return; want.push(e); };
  if (include.has('top')) plan.top.forEach(addIf);
  if (include.has('due')) { const w = tasks.myWork(person); [...w.overdue, ...w.today].forEach((i: Item) => addIf({id: rid(), text: i.title, itemId: i.id})); }
  if (include.has('dump')) plan.dump.forEach(addIf);
  const busy = plan.blocks.map(b => [mins(b.start), mins(b.start) + b.minutes] as const);
  // Calendar events that day (meetings, synced Google events) are busy too, unless a box already stands for them.
  try {
    const tied = new Set(plan.blocks.map(b => b.eventId).filter(Boolean));
    for (const ev of listEvents(tasks, {from: date, to: date, person, mine: true})) {
      if (ev.allDay || tied.has(ev.id) || localDay(ev.start, plan.tz) !== date) continue;
      const s = localTime(ev.start, plan.tz).minutes;
      busy.push([s, s + Math.round((Date.parse(ev.end) - Date.parse(ev.start)) / 60000)]);
    }
  } catch { /* no calendar */ }
  const free = (s: number, len: number) => s + len <= end && busy.every(([a, b]) => s + len <= a || s >= b);
  const blocks = [...plan.blocks];
  // Lines that name a time ("2PM meeting") go at that time first, if it is free and later than now.
  for (const e of [...want]) {
    const t = e.itemId ? null : timeIn(e.text);
    if (t === null || t < start || !free(t, 30)) continue;
    const at = null;
    blocks.push({id: rid(), text: e.text, start: hhmm(t), minutes: 30, at, remind: false});
    busy.push([t, t + 30]);
    want.splice(want.indexOf(e), 1);
  }
  for (const e of want) {
    let len = 30;
    if (e.itemId) { try { const est = tasks.item(e.itemId).estimate; if (est) len = Math.max(plan.slot, Math.min(240, Math.round(est * 60 / plan.slot) * plan.slot)); } catch { /* gone */ } }
    let s = start;
    while (s < end && !free(s, len)) s += plan.slot;
    if (s >= end) break;
    const at = null;
    blocks.push({id: rid(), text: e.text, ...(e.itemId ? {itemId: e.itemId} : {}), start: hhmm(s), minutes: len, at, remind: false});
    busy.push([s, s + len]);
  }
  return updateDayPlan(tasks, person, date, {blocks});
}

/** Every minute: time boxes with a reminder (or every box, for people with Remind all on) whose moment has come (its start, less remindBefore minutes; within the last 15 minutes) tell their person once. */
export function dayPlanReminders(tasks: Tasks, now = new Date()) {
  migrateDayPlans(tasks);
  const day = (d: number) => new Date(now.getTime() + d * 86400_000).toISOString().slice(0, 10);
  const rows = tasks.db.prepare('select person, date, data from day_plans where date between ? and ?').all(day(-1), day(1)) as {person: string; date: string; data: string}[];
  const all = new Map<string, boolean>();
  for (const r of rows) {
    const d = JSON.parse(r.data) as {blocks?: Block[]};
    if (!all.has(r.person)) all.set(r.person, remindsAll(tasks, r.person));
    let changed = false;
    for (const b of d.blocks ?? []) {
      if (!(b.remind || all.get(r.person)) || b.notified || !b.at || b.done) continue;
      const before = b.remindBefore ?? 0, t = Date.parse(b.at) - before * 60_000;
      if (t > now.getTime() || now.getTime() - t > 15 * 60_000) continue;
      b.notified = true; changed = true;
      const lead = before >= 60 && before % 60 === 0 ? `${before / 60} h` : `${before} min`;
      tasks.notifyPublic(r.person, null, b.itemId ?? null, 'reminder', `${before ? `In ${lead}` : 'Now'} (${b.start}, ${b.minutes} min): ${b.text}`);
    }
    if (changed) tasks.db.prepare('update day_plans set data = ? where person = ? and date = ?').run(JSON.stringify(d), r.person, r.date);
  }
}

/**
 * Fit the day to what was really done: each box for a task moves to the time logged on it (timers), up to a cutoff
 * (now, at midday, to see the morning) or the whole day. Separate sessions of one task become separate boxes. Work
 * logged with no box gets a box. The planned time is kept on the box (planned) so the plan still shows.
 * Logged times are read on the plan's clock (its time zone).
 */
export function fitToLogged(tasks: Tasks, person: string, date: string, opts: {upTo?: string | null; offsetMinutes?: number} = {}) {
  const plan = getDayPlan(tasks, person, date);
  const local = (iso: string) => ({day: localDay(iso, plan.tz), m: localTime(iso, plan.tz).minutes});
  const cut = opts.upTo ? Date.parse(opts.upTo) : Infinity;
  if (opts.upTo && Number.isNaN(cut)) throw new Invalid('upTo must be a time');
  const entries = tasks.listTime({person}).filter(e => e.kind !== 'review' && local(e.start).day === date && Date.parse(e.start) < cut);
  // Sessions per task: timed entries (start to end, a running one to now), joined when less than 10 minutes apart.
  const sessions = new Map<string, {s: number; e: number}[]>();
  const loggedOnly = new Map<string, number>();
  for (const e of entries) {
    const end = Math.min(e.end ? Date.parse(e.end) : Date.now(), cut);
    if (end - Date.parse(e.start) < 60_000) { if (e.minutes) loggedOnly.set(e.itemId, (loggedOnly.get(e.itemId) ?? 0) + e.minutes); continue; }
    const s = local(e.start).m, m = s + Math.round((end - Date.parse(e.start)) / 60_000);
    sessions.set(e.itemId, [...(sessions.get(e.itemId) ?? []), {s, e: Math.min(m, 24 * 60)}]);
  }
  for (const [k, list] of sessions) {
    list.sort((a, b) => a.s - b.s);
    const merged: {s: number; e: number}[] = [];
    for (const x of list) { const last = merged[merged.length - 1]; if (last && x.s - last.e < 10) last.e = Math.max(last.e, x.e); else merged.push({...x}); }
    sessions.set(k, merged);
  }
  const r5 = (m: number) => Math.round(m / 5) * 5;
  const atOf = (_m: number) => null;
  let blocks = [...plan.blocks];
  let moved = 0, added = 0;
  const ids = new Set([...sessions.keys(), ...loggedOnly.keys()]);
  for (const itemId of ids) {
    const mine = blocks.filter(b => b.itemId === itemId).sort((a, b) => mins(a.start) - mins(b.start));
    const ss = sessions.get(itemId) ?? [];
    const fit = (b: Block, s: number, len: number): Block => ({...b, planned: b.planned ?? {start: b.start, minutes: b.minutes}, start: hhmm(Math.min(r5(s), 24 * 60 - 5)), minutes: Math.max(5, r5(len)), at: atOf(r5(s)), fitted: true, notified: true});
    if (!ss.length) {
      // Logged as minutes only: the box keeps its time and takes the logged length.
      const total = loggedOnly.get(itemId)!;
      if (mine[0]) { blocks = blocks.map(b => b.id === mine[0].id ? fit(b, mins(b.start), total) : b); moved++; }
      continue;
    }
    ss.forEach((x, i) => {
      const b = mine[i];
      if (b) { blocks = blocks.map(y => y.id === b.id ? fit(y, x.s, x.e - x.s) : y); moved++; }
      else {
        let title = 'Logged work';
        try { title = tasks.item(itemId).title; } catch { /* task deleted */ }
        blocks.push({id: rid(), text: title, itemId, start: hhmm(Math.min(r5(x.s), 24 * 60 - 5)), minutes: Math.max(5, r5(x.e - x.s)), at: atOf(r5(x.s)), remind: false, notified: true, fitted: true, planned: null});
        added++;
      }
    });
  }
  const loggedMin = [...sessions.values()].flat().reduce((a, x) => a + x.e - x.s, 0) + [...loggedOnly.values()].reduce((a, x) => a + x, 0);
  const cutM = opts.upTo ? local(opts.upTo).m : 24 * 60;
  const plannedMin = plan.blocks.reduce((a, b) => { const s = mins((b.planned ?? b).start), e = s + (b.planned ?? b).minutes; return a + Math.max(0, Math.min(e, cutM) - s); }, 0);
  const next = updateDayPlan(tasks, person, date, {blocks});
  return {plan: next, summary: {plannedMinutes: plannedMin, loggedMinutes: loggedMin, moved, added, upTo: opts.upTo ?? null}};
}
