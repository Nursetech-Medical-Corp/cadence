// Day planner Repeats: things a person wants on every day (or some weekdays), checked off day by day.
// A repeat can be plain text or tied to a task or project; tied ones can stay until that item is done.
// Streaks count scheduled days in a row that were checked off; a day that is not scheduled never breaks one,
// and today does not break one until it is over.
import {randomBytes} from 'node:crypto';
import type {Tasks} from './service.ts';
import {Invalid, NotFound} from './errors.ts';

export type Repeat = {id: string; text: string; itemId: string | null; days: number[]; untilDone: boolean; sort: number; created: string; finished: string | null};
export type DayMark = {date: string; state: 'done' | 'missed' | 'off' | 'today' | 'before'};
export type RepeatOut = Repeat & {title: string; dueToday: boolean; doneToday: boolean; streak: number; best: number; total: number;
  last14: DayMark[]; nextMilestone: number | null; itemDone: boolean};
export const MILESTONES = [3, 7, 14, 21, 30, 50, 75, 100, 150, 200, 365];
const WEEKDAYS = [1, 2, 3, 4, 5];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const rid = () => randomBytes(5).toString('hex');
const done = new WeakSet<object>();

export function migrateRepeats(tasks: Tasks) {
  if (done.has(tasks.db)) return;
  tasks.db.exec(`create table if not exists day_repeats (id text primary key, person text not null, text text not null, item_id text, days text not null,
    until_done integer not null default 0, sort integer not null default 0, created text not null, finished text);
    create table if not exists day_repeat_checks (repeat_id text not null, date text not null, primary key (repeat_id, date));`);
  done.add(tasks.db);
}

const addDays = (date: string, n: number) => { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = (date: string) => new Date(date + 'T12:00:00Z').getUTCDay();
type Row = {id: string; person: string; text: string; item_id: string | null; days: string; until_done: number; sort: number; created: string; finished: string | null};
const fromRow = (r: Row): Repeat => ({id: r.id, text: r.text, itemId: r.item_id, days: JSON.parse(r.days), untilDone: !!r.until_done, sort: r.sort, created: r.created, finished: r.finished});

function cleanDays(v: unknown): number[] {
  if (v === undefined) return WEEKDAYS;
  if (!Array.isArray(v) || !v.length || v.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw new Invalid('days: a list of weekdays, 0 Sunday to 6 Saturday, at least one');
  return [...new Set(v as number[])].sort();
}
function own(tasks: Tasks, person: string, id: string): Row {
  migrateRepeats(tasks);
  const r = tasks.db.prepare('select * from day_repeats where id = ? and person = ?').get(id, person) as Row | undefined;
  if (!r) throw new NotFound('No such repeat of yours');
  return r;
}

/** Streak, best run, total and the last 14 days for one repeat, as of `today`. */
export function streakOf(r: Repeat, checks: Set<string>, today: string) {
  const start = r.created.slice(0, 10);
  const scheduled = (d: string) => r.days.includes(weekday(d));
  let streak = 0;
  for (let d = today; d >= start; d = addDays(d, -1)) {
    if (!scheduled(d)) continue;
    if (checks.has(d)) streak++;
    else if (d !== today) break;
  }
  let best = 0, run = 0;
  for (let d = start; d <= today; d = addDays(d, 1)) {
    if (!scheduled(d)) continue;
    if (checks.has(d)) { run++; best = Math.max(best, run); } else if (d !== today) run = 0;
  }
  const last14: DayMark[] = Array.from({length: 14}, (_, n) => addDays(today, n - 13)).map(d => ({date: d,
    state: d < start ? 'before' : checks.has(d) ? 'done' : !scheduled(d) ? 'off' : d === today ? 'today' : 'missed'}));
  return {streak, best, total: [...checks].filter(d => d <= today).length, last14, nextMilestone: MILESTONES.find(m => m > streak) ?? null};
}

/** Your repeats for a day, with streaks. Repeats tied to an item "until done" finish once it is done. */
export function listRepeats(tasks: Tasks, person: string, date = tasks.today()) {
  migrateRepeats(tasks);
  if (!DATE.test(date)) throw new Invalid('Date must look like 2026-11-14');
  const rows = (tasks.db.prepare('select * from day_repeats where person = ? order by sort, created').all(person) as Row[]).map(fromRow);
  const out: RepeatOut[] = [], finished: RepeatOut[] = [];
  for (const r of rows) {
    let it = null;
    if (r.itemId) { try { it = tasks.item(r.itemId); } catch { it = null; } }
    if (!r.finished && r.untilDone && it?.completed) {
      r.finished = it.completed.slice(0, 10);
      tasks.db.prepare('update day_repeats set finished = ? where id = ?').run(r.finished, r.id);
    }
    const checks = new Set((tasks.db.prepare('select date from day_repeat_checks where repeat_id = ?').all(r.id) as {date: string}[]).map(x => x.date));
    const asOf = r.finished && r.finished < date ? r.finished : date;
    const o: RepeatOut = {...r, title: it?.title ?? r.text, dueToday: r.days.includes(weekday(date)), doneToday: checks.has(date), ...streakOf(r, checks, asOf), itemDone: !!it?.completed};
    (r.finished ? finished : out).push(o);
  }
  const due = out.filter(r => r.dueToday);
  // Perfect days: scheduled days in a row on which every repeat due that day was checked off (today counts once done).
  let perfect = 0;
  if (out.length) {
    const firstDay = out.map(r => r.created.slice(0, 10)).sort()[0];
    const checksOf = new Map(out.map(r => [r.id, new Set((tasks.db.prepare('select date from day_repeat_checks where repeat_id = ?').all(r.id) as {date: string}[]).map(x => x.date))]));
    for (let d = date; d >= firstDay; d = addDays(d, -1)) {
      const dueThen = out.filter(r => r.days.includes(weekday(d)) && r.created.slice(0, 10) <= d);
      if (!dueThen.length) continue;
      const all = dueThen.every(r => checksOf.get(r.id)!.has(d));
      if (all) perfect++; else if (d !== date) break;
    }
  }
  return {date, repeats: out, finished: finished.slice(-10).reverse(), today: {due: due.length, done: due.filter(r => r.doneToday).length}, perfectDays: perfect};
}

export function addRepeat(tasks: Tasks, person: string, input: {text?: unknown; itemId?: unknown; days?: unknown; untilDone?: unknown}) {
  migrateRepeats(tasks);
  tasks.person(person);
  let text = String(input.text ?? '').trim().slice(0, 300), itemId: string | null = null;
  if (input.itemId) { const it = tasks.findItem(String(input.itemId)); itemId = it.id; if (!text) text = it.title; }
  if (!text) throw new Invalid('A repeat needs text or a task');
  const mine = (tasks.db.prepare('select * from day_repeats where person = ? and finished is null').all(person) as Row[]);
  if (mine.some(r => (itemId && r.item_id === itemId) || (!itemId && !r.item_id && r.text.toLowerCase() === text.toLowerCase()))) throw new Invalid('That is already one of your repeats');
  if (mine.length >= 30) throw new Invalid('Up to 30 repeats. Finish or remove one first');
  const r = {id: rid(), text, itemId, days: cleanDays(input.days), untilDone: input.untilDone === undefined ? !!itemId : !!input.untilDone,
    sort: mine.length, created: tasks.today(), finished: null};
  if (r.untilDone && !itemId) throw new Invalid('Until done needs a task or project to watch');
  tasks.db.prepare('insert into day_repeats (id, person, text, item_id, days, until_done, sort, created) values (?,?,?,?,?,?,?,?)')
    .run(r.id, person, r.text, r.itemId, JSON.stringify(r.days), r.untilDone ? 1 : 0, r.sort, r.created);
  return r as Repeat;
}

export function updateRepeat(tasks: Tasks, person: string, id: string, patch: {text?: unknown; days?: unknown; untilDone?: unknown; itemId?: unknown; finished?: unknown}) {
  const cur = fromRow(own(tasks, person, id));
  const next = {...cur};
  if (patch.text !== undefined) { const t = String(patch.text).trim().slice(0, 300); if (!t) throw new Invalid('Text cannot be empty'); next.text = t; }
  if (patch.itemId !== undefined) next.itemId = patch.itemId ? tasks.findItem(String(patch.itemId)).id : null;
  if (patch.days !== undefined) next.days = cleanDays(patch.days);
  if (patch.untilDone !== undefined) next.untilDone = !!patch.untilDone;
  if (next.untilDone && !next.itemId) throw new Invalid('Until done needs a task or project to watch');
  // Bring a finished repeat back (finished: false), or retire one by hand (finished: true).
  if (patch.finished !== undefined) next.finished = patch.finished ? tasks.today() : null;
  tasks.db.prepare('update day_repeats set text = ?, item_id = ?, days = ?, until_done = ?, finished = ? where id = ?')
    .run(next.text, next.itemId, JSON.stringify(next.days), next.untilDone ? 1 : 0, next.finished, id);
  return next;
}

export function removeRepeat(tasks: Tasks, person: string, id: string) {
  own(tasks, person, id);
  tasks.db.prepare('delete from day_repeat_checks where repeat_id = ?').run(id);
  tasks.db.prepare('delete from day_repeats where id = ?').run(id);
  return {ok: true};
}

export function reorderRepeats(tasks: Tasks, person: string, ids: string[]) {
  migrateRepeats(tasks);
  ids.forEach((id, n) => tasks.db.prepare('update day_repeats set sort = ? where id = ? and person = ?').run(n, id, person));
  return {ok: true};
}

/** Check a repeat off for a day (done true), or back on (false); leave done out to flip it. Returns its new streak. */
export function checkRepeat(tasks: Tasks, person: string, id: string, date = tasks.today(), done?: boolean) {
  own(tasks, person, id);
  if (!DATE.test(date)) throw new Invalid('Date must look like 2026-11-14');
  if (date > tasks.today()) throw new Invalid('You can only check off today or earlier');
  const has = !!tasks.db.prepare('select 1 from day_repeat_checks where repeat_id = ? and date = ?').get(id, date);
  const want = done ?? !has;
  if (want && !has) tasks.db.prepare('insert into day_repeat_checks (repeat_id, date) values (?, ?)').run(id, date);
  if (!want && has) tasks.db.prepare('delete from day_repeat_checks where repeat_id = ? and date = ?').run(id, date);
  const list = listRepeats(tasks, person, date);
  const r = [...list.repeats, ...list.finished].find(x => x.id === id)!;
  return {repeat: r, hitMilestone: want && !has && MILESTONES.includes(r.streak) ? r.streak : null, today: list.today, perfectDays: list.perfectDays};
}
