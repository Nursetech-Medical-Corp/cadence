import type {Tasks} from './service.ts';

/** Marks a person (or an agent's key) as seen now, at most every 5 minutes. People shows it as last active. */
const seenAt = new WeakMap<object, Map<string, number>>();
export function seen(tasks: Tasks, person: string) {
  const m = seenAt.get(tasks.db) ?? new Map<string, number>(), t = Date.now();
  seenAt.set(tasks.db, m);
  if (t - (m.get(person) ?? 0) < 300_000) return;
  m.set(person, t);
  try { tasks.db.prepare('update people set last_seen = ? where id = ?').run(new Date(t).toISOString(), person); } catch { /* old database */ }
}
