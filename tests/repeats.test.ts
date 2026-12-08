import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDb} from '../server/db.ts';
import {Tasks} from '../server/service.ts';
import {streakOf, type Repeat} from '../server/repeats.ts';

const rep = (days: number[], created: string): Repeat => ({id: 'r', text: 'x', itemId: null, days, untilDone: false, sort: 0, created, finished: null});

test('streaks count scheduled days in a row; days off and an unfinished today do not break them', () => {
  // 2026-12-07 is a Monday. Weekdays only.
  const r = rep([1, 2, 3, 4, 5], '2026-11-30');
  const checks = new Set(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07']);
  assert.equal(streakOf(r, checks, '2026-12-07').streak, 5, 'the weekend is skipped');
  assert.equal(streakOf(r, checks, '2026-12-08').streak, 5, 'today not done yet keeps the streak');
  assert.equal(streakOf(r, checks, '2026-12-09').streak, 0, 'a missed day breaks it');
  const s = streakOf(r, checks, '2026-12-07');
  assert.equal(s.best, 5);
  assert.equal(s.nextMilestone, 7);
  assert.equal(s.last14.at(-1)!.state, 'done');
  assert.equal(s.last14.find(d => d.date === '2026-12-05')!.state, 'off');
  assert.equal(s.last14.find(d => d.date === '2026-11-30')!.state, 'missed');
  assert.equal(s.last14[0].state, 'before');
});

test('repeats: add, check, perfect days, until done, and only your own', () => {
  let today = '2026-12-07';
  const t = new Tasks(openDb(':memory:'), () => today);
  const me = t.createPerson({name: 'Me'}), other = t.createPerson({name: 'Other'});
  const p = t.createProject({name: 'Fit', key: 'FIT'});
  const proj = t.createItem({projectId: p.id, title: 'Ship the site', type: 'Project'}, me.id);
  const a = t.addRepeat(me.id, {text: 'Walk 20 min'});
  const b = t.addRepeat(me.id, {itemId: proj.id, days: [0, 1, 2, 3, 4, 5, 6]});
  assert.equal(b.text, 'Ship the site');
  assert.equal(b.untilDone, true, 'tied to an item: until done by default');
  assert.throws(() => t.addRepeat(me.id, {text: 'walk 20 MIN'}), /already/);
  assert.throws(() => t.addRepeat(me.id, {text: 'x', untilDone: true}), /needs a task/);
  assert.throws(() => t.addRepeat(me.id, {text: 'x', days: [9]}), /weekdays/);
  assert.throws(() => t.checkRepeat(other.id, a.id), /No such repeat/);

  let l = t.listRepeats(me.id);
  assert.deepEqual(l.today, {due: 2, done: 0});
  const c1 = t.checkRepeat(me.id, a.id);
  assert.equal(c1.repeat.streak, 1);
  assert.equal(c1.repeat.doneToday, true);
  t.checkRepeat(me.id, b.id);
  assert.equal(t.listRepeats(me.id).perfectDays, 1);
  assert.throws(() => t.checkRepeat(me.id, a.id, '2026-12-09'), /today or earlier/);
  // Flip off and on.
  assert.equal(t.checkRepeat(me.id, a.id).repeat.doneToday, false);
  t.checkRepeat(me.id, a.id, undefined, true);

  // Next days: a 3-day run hits a milestone.
  today = '2026-12-08'; t.checkRepeat(me.id, a.id); t.checkRepeat(me.id, b.id);
  today = '2026-12-09'; const hit = t.checkRepeat(me.id, a.id);
  assert.equal(hit.repeat.streak, 3);
  assert.equal(hit.hitMilestone, 3);

  // Until done: completing the project retires the repeat, keeping its run.
  t.updateItem(proj.id, {status: t.project(p.id).statuses.find(s => s.category === 'done')!.id}, me.id);
  l = t.listRepeats(me.id);
  assert.equal(l.repeats.length, 1);
  assert.equal(l.finished[0].id, b.id);
  assert.equal(l.finished[0].best, 2);
  // Bring it back, change days, then remove.
  t.updateRepeat(me.id, b.id, {finished: false, untilDone: false});
  assert.equal(t.listRepeats(me.id).repeats.length, 2);
  t.updateRepeat(me.id, a.id, {days: [1, 3, 5]});
  assert.deepEqual(t.listRepeats(me.id).repeats.find(r => r.id === a.id)!.days, [1, 3, 5]);
  t.removeRepeat(me.id, b.id);
  assert.equal(t.listRepeats(me.id).repeats.length, 1);
});
