// Settings registry: every simple setting in one list (id, label, help, type, who changes it), read and changed the
// same way by the Settings page search, REST (/api/settings) and MCP (list_settings, set_setting). Bigger setups
// (people, job roles, permission levels, agents, webhooks, Google) have their own pages and tools; their entries
// here are links (type 'page') so a search still finds them.
// Every change is kept (last 200 per person) so it can be undone.
import type {Tasks} from './service.ts';
import {Invalid, NotFound} from './errors.ts';
import {getWorkspace, saveWorkspace} from './auth.ts';
import {EMAIL_GROUPS, getEmailAlerts as emailAlerts} from './alerts.ts';
import {FEATURE_LABELS} from '../src/types.ts';

export type SettingType = 'bool' | 'choice' | 'multi' | 'page';
export type Ctx = {tasks: Tasks; person: string | null; admin: boolean};
type Entry = {
  id: string; group: string; label: string; help: string; type: SettingType; options?: {value: string; label: string}[];
  /** me: your own setting. workspace: everyone's (admins change it). */
  scope: 'me' | 'workspace';
  /** Where it lives in the app (Settings section id), so search can open it. */
  section: string;
  keywords?: string;
  get?: (c: Ctx) => unknown; set?: (c: Ctx, v: unknown) => void;
};

const prefs = (c: Ctx) => c.person ? c.tasks.prefs(c.person) : {};
const focus = (c: Ctx) => ({onStart: 'none', bar: true, popOut: false, ...(prefs(c).focus as object | undefined)}) as {onStart: string; bar: boolean; popOut: boolean};
const setFocus = (c: Ctx, patch: object) => c.tasks.setPref(c.person!, 'focus', {...focus(c), ...patch});
const POLICY = [{value: 'personal', label: 'Each person, saved for them'}, {value: 'shared', label: 'Changes apply to everyone'}, {value: 'locked', label: 'Admins only'}];
const bool = (v: unknown) => { if (typeof v !== 'boolean') throw new Invalid('Send true or false'); return v; };

export const SETTINGS: Entry[] = [
  // ---- You ----
  {id: 'notify.email', group: 'Notifications', section: 'notifications', scope: 'me', type: 'bool', label: 'Email me notifications', help: 'Every notification is in the Inbox. On: it is also emailed to you.',
    get: c => c.person ? emailAlerts(c.tasks.db, c.person).on : false, set: (c, v) => { c.tasks.setEmailAlerts(c.person!, {on: bool(v)}); }},
  {id: 'notify.kinds', group: 'Notifications', section: 'notifications', scope: 'me', type: 'multi', label: 'Email me about', help: 'Which kinds of notification are emailed. All when none are picked.',
    options: EMAIL_GROUPS.map(g => ({value: g, label: g[0].toUpperCase() + g.slice(1)})),
    get: c => c.person ? emailAlerts(c.tasks.db, c.person).kinds ?? [...EMAIL_GROUPS] : [], set: (c, v) => { if (!Array.isArray(v)) throw new Invalid('Send a list'); c.tasks.setEmailAlerts(c.person!, {kinds: v.length && v.length < EMAIL_GROUPS.length ? v : null}); }},
  {id: 'notify.device', group: 'Notifications', section: 'notifications', scope: 'me', type: 'page', label: 'Alerts on this computer or phone', help: 'Pop-up alerts from the browser, per device. Turned on in the browser, so it is not set here.', keywords: 'push chrome popup desktop phone browser'},
  {id: 'focus.onStart', group: 'Focus and timer', section: 'focus', scope: 'me', type: 'choice', label: 'When I start a timer', help: 'Open the full-screen focus view, or keep working where you are.',
    options: [{value: 'none', label: 'Stay where I am'}, {value: 'focus', label: 'Open the focus view'}], get: c => focus(c).onStart,
    set: (c, v) => { if (v !== 'none' && v !== 'focus') throw new Invalid('none or focus'); setFocus(c, {onStart: v}); }},
  {id: 'focus.popOut', group: 'Focus and timer', section: 'focus', scope: 'me', type: 'bool', label: 'Pop out the timer when it starts', help: 'A small timer that stays on top of every window.', get: c => focus(c).popOut, set: (c, v) => setFocus(c, {popOut: bool(v)})},
  {id: 'focus.bar', group: 'Focus and timer', section: 'focus', scope: 'me', type: 'bool', label: 'Show the focus bar on every page', help: 'The bar with the tasks you focus on and the running timer.', get: c => focus(c).bar, set: (c, v) => setFocus(c, {bar: bool(v)})},
  {id: 'day.remindAll', group: 'Day planner', section: 'focus', scope: 'me', type: 'bool', label: 'Remind me of every time box', help: 'Every box on your day sends an alert when it starts, every day. Off: only boxes with their bell on.', keywords: 'reminder alert day planner',
    get: c => prefs(c).dayRemindAll === true, set: (c, v) => c.tasks.setPref(c.person!, 'dayRemindAll', bool(v) ? true : null)},
  {id: 'day.shade', group: 'Day planner', section: 'focus', scope: 'me', type: 'bool', label: 'Shade the hours outside my planning hours', help: 'Hatched hours before and after Plan between on the day planner. Off: every hour looks the same. Per workspace.', keywords: 'shading hatched evening morning work hours day planner',
    get: c => prefs(c).dayShadeOff !== true, set: (c, v) => c.tasks.setPref(c.person!, 'dayShadeOff', bool(v) ? null : true)},
  {id: 'me.account', group: 'Account', section: 'account', scope: 'me', type: 'page', label: 'Name, email, password and linked accounts', help: 'Your sign-in and the accounts linked to it.', keywords: 'password login email profile'},
  {id: 'me.google', group: 'Account', section: 'google', scope: 'me', type: 'page', label: 'My Google calendars and Gmail', help: 'Connect Google accounts to see calendars beside your tasks.', keywords: 'calendar gmail google sync'},
  {id: 'me.data', group: 'Account', section: 'data', scope: 'me', type: 'page', label: 'Download or restore my data', help: 'Everything you can see, your time, views and layouts.', keywords: 'export backup download restore'},
  // ---- Team ----
  {id: 'team.people', group: 'Team', section: 'people', scope: 'workspace', type: 'page', label: 'People and invites', help: 'Who is on the team, who has not joined yet, their level and job roles.', keywords: 'invite member user join accepted'},
  {id: 'team.jobRoles', group: 'Team', section: 'jobroles', scope: 'workspace', type: 'page', label: 'Job roles', help: 'Which spaces each job role opens, at which level.', keywords: 'roles access spaces'},
  {id: 'team.levels', group: 'Team', section: 'levels', scope: 'workspace', type: 'page', label: 'Permission levels', help: 'What each level (admin, editor, viewer...) may do.', keywords: 'permissions roles access caps'},
  // ---- AI ----
  {id: 'ai.agents', group: 'AI', section: 'ai', scope: 'me', type: 'page', label: 'AI agents', help: 'Add an AI, connect it, and set what it may do.', keywords: 'claude chatgpt muse meta agent connect key mcp bot'},
  {id: 'ai.rules', group: 'AI', section: 'ai-rules', scope: 'workspace', type: 'page', label: 'Rules every AI follows', help: 'Base rules, workspace rules and the onboarding guide agents read.', keywords: 'instructions prompt guide'},
  {id: 'approvals.password', group: 'Approvals', section: 'ai-rules', scope: 'workspace', type: 'choice', label: 'Ask for the password when signing', help: 'For signatures on the Approvals page.',
    options: [{value: 'every', label: 'Every signature'}, {value: 'session', label: 'Once per sign-in session'}, {value: 'never', label: 'Never'}],
    get: c => getWorkspace(c.tasks.db).signPassword, set: (c, v) => { if (!['every', 'session', 'never'].includes(String(v))) throw new Invalid('every, session or never'); saveWorkspace(c.tasks.db, {signPassword: v as 'every'}); }},
  // ---- Workspace ----
  ...([['viewSettings', 'Who changes view settings', 'Filters, sort, grouping, columns, colors and row layout'], ['viewOrder', 'Who changes the order of view tabs', 'Which tab comes first in a space'],
    ['projectOrder', 'Who changes the order of spaces', 'The space list in the sidebar']] as const).map(([k, label, help]): Entry => ({
    id: `customize.${k}`, group: 'Customization', section: 'customize', scope: 'workspace', type: 'choice', label, help, options: POLICY, keywords: 'personal team view',
    get: c => getWorkspace(c.tasks.db).custom[k], set: (c, v) => { if (!POLICY.some(p => p.value === v)) throw new Invalid('personal, shared or locked'); saveWorkspace(c.tasks.db, {custom: {...getWorkspace(c.tasks.db).custom, [k]: v}}); }})),
  ...(Object.keys(FEATURE_LABELS) as (keyof typeof FEATURE_LABELS)[]).map((k): Entry => ({
    id: `features.${k}`, group: 'Features', section: 'customize', scope: 'workspace', type: 'bool', label: FEATURE_LABELS[k], help: 'Off hides it for everyone.', keywords: 'feature turn off hide',
    get: c => getWorkspace(c.tasks.db).features[k], set: (c, v) => { saveWorkspace(c.tasks.db, {features: {...getWorkspace(c.tasks.db).features, [k]: bool(v)}}); }})),
  {id: 'workspace.signin', group: 'Workspace', section: 'signin', scope: 'workspace', type: 'page', label: 'Require sign in', help: 'Changed on the page, so nobody is locked out by mistake.', keywords: 'login password security'},
  {id: 'workspace.google', group: 'Workspace', section: 'gmail', scope: 'workspace', type: 'page', label: 'Google sign-in and Gmail sender', help: 'Client ID and the Gmail account that sends notification emails.', keywords: 'oauth email smtp'},
  {id: 'workspace.webhooks', group: 'Workspace', section: 'webhooks', scope: 'workspace', type: 'page', label: 'Webhooks', help: 'Send events to other apps.', keywords: 'zapier n8n integration'},
  {id: 'workspace.keys', group: 'Workspace', section: 'keys', scope: 'workspace', type: 'page', label: 'Keys for scripts', help: 'Advanced: a key that acts as you, for scripts. AIs get their own key under AI agents.', keywords: 'api token key script'},
  {id: 'workspace.plugins', group: 'Workspace', section: 'plugins', scope: 'workspace', type: 'page', label: 'Plugins', help: 'Install plugins for you or everyone.', keywords: 'extensions store'},
];

const out = (c: Ctx, e: Entry) => ({id: e.id, group: e.group, section: e.section, label: e.label, help: e.help, type: e.type, scope: e.scope, ...(e.options ? {options: e.options} : {}),
  ...(e.keywords ? {keywords: e.keywords} : {}), canChange: e.type !== 'page' && (e.scope === 'me' ? !!c.person : c.admin), ...(e.get && (e.scope === 'workspace' || c.person) ? {value: e.get(c)} : {})});

export function migrateSettings(tasks: Tasks) {
  tasks.db.exec('create table if not exists settings_history (id integer primary key autoincrement, person text, setting text not null, before text, after text, at text not null)');
}
export function listSettings(c: Ctx, q = '') {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return SETTINGS.filter(e => words.every(w => `${e.id} ${e.label} ${e.help} ${e.group} ${e.keywords ?? ''}`.toLowerCase().includes(w))).map(e => out(c, e));
}
export function setSetting(c: Ctx, id: string, value: unknown) {
  migrateSettings(c.tasks);
  const e = SETTINGS.find(x => x.id === id);
  if (!e) throw new NotFound(`No setting ${id}. list_settings shows them all.`);
  if (e.type === 'page' || !e.set) throw new Invalid(`${e.label} is changed on its own page (Settings, ${e.group}), not here.`);
  if (e.scope === 'me' && !c.person) throw new Invalid('Pick who you are first');
  if (e.scope === 'workspace' && !c.admin) throw new Invalid(`Only an admin changes "${e.label}"`);
  if (e.type === 'choice' && !e.options!.some(o => o.value === value)) throw new Invalid(`${e.label}: one of ${e.options!.map(o => o.value).join(', ')}`);
  if (e.type === 'multi' && (!Array.isArray(value) || value.some(v => !e.options!.some(o => o.value === v)))) throw new Invalid(`${e.label}: a list of ${e.options!.map(o => o.value).join(', ')}`);
  const before = e.get?.(c);
  e.set(c, value);
  c.tasks.db.prepare('insert into settings_history (person, setting, before, after, at) values (?,?,?,?,?)').run(c.person, id, JSON.stringify(before ?? null), JSON.stringify(value), new Date().toISOString());
  c.tasks.db.prepare('delete from settings_history where person is ? and id not in (select id from settings_history where person is ? order by id desc limit 200)').run(c.person, c.person);
  return out(c, e);
}
/** Your recent setting changes, newest first, each with what it was before (to undo). */
export function settingsHistory(c: Ctx, limit = 20) {
  migrateSettings(c.tasks);
  return (c.tasks.db.prepare('select id, setting, before, after, at from settings_history where person is ? order by id desc limit ?').all(c.person, limit) as {id: number; setting: string; before: string; after: string; at: string}[])
    .map(r => ({id: r.id, setting: r.setting, label: SETTINGS.find(e => e.id === r.setting)?.label ?? r.setting, before: JSON.parse(r.before), after: JSON.parse(r.after), at: r.at}));
}
/** Puts a setting back to what it was before one of your changes. */
export function undoSetting(c: Ctx, historyId: number) {
  migrateSettings(c.tasks);
  const r = c.tasks.db.prepare('select setting, before from settings_history where id = ? and person is ?').get(historyId, c.person) as {setting: string; before: string} | undefined;
  if (!r) throw new NotFound('No such change of yours');
  return setSetting(c, r.setting, JSON.parse(r.before));
}
