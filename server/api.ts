// REST API under /api, mounted as Vite middleware in dev.
// Who is acting: in open mode the `x-person` header; once sign-in is required, the person whose email matches
// the signed-in account (accounts.ts).
// Every write is checked against the actor's role in the item's project (see auth.ts).
import type {IncomingMessage, ServerResponse} from 'node:http';
import {listSopLinks, migrateSops, setSopLinks} from './sops.ts';
import {boardByKey, migrateBoards, startBoards} from './boards.ts';
import {dayEntryTask, dayPlanReminders, migrateDayPlans} from './dayplan.ts';
import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {openDb} from './db.ts';
import {Invalid, NotFound, Tasks} from './service.ts';
import {calendarFeed} from './integrations.ts';
import {startWebhooks} from './webhooks.ts';
import {backupDir, exportAll, getSettings, importAll, listSnapshots, maybeSnapshot, mirrorUploads, restoreSnapshotFile, retention, saveSettings, snapFromName, snapshot} from './backup.ts';
import {cleanPersonJobRoles, joinByDomain} from './jobroles.ts';
import {CAPS, CAP_LABELS, areaLocked, capsFor, checkPassword, getWorkspace, hashPassword, loginForced, mayChangeAccess, migrate, personalAccess, saveWorkspace, settingsChanged, type Access, type Cap} from './auth.ts';
import {PluginCatalog, listInstalls, migratePluginInstalls} from './plugins.ts';
import {ACCOUNT_COOKIE, Accounts, accountCookie, openAccounts, quietNow, type NotifyPrefs} from './accounts.ts';
import * as push from './push.ts';
import {NOTIFY_KINDS} from '../src/types.ts';
import {DatabaseSync} from 'node:sqlite';
import {exportMine, importMine} from './personal.ts';
import {cloudStatus, listCloud, restoreFromCloud, uploadSnapshot} from './cloudbackup.ts';
import {googleCallback, googleStart, publicOrigin, sendEmail, sendNotificationEmail} from './google.ts';
import {addEvent, calendars, events, gmailSearch, listLinks, migrateGoogleLinks, removeLink} from './googlelinks.ts';
import {busyHours, calendarSettings, createEvent, deleteEvent, freeSlots, getEvent, listEvents, migrateEvents, saveCalendarSettings, timeblockItem, updateEvent, canSeeEvent, type CalEvent} from './events.ts';
import {googleUrl, allBusy, createCadenceCalendar, flushGoogle, onPush, pullCalendar, pushAllItems, startCalendarSync} from './gcal.ts';
import {addAgent, pauseAgent, removeAgent, newAgentKey, suggestFollowUps, agentsOf, approvedSop, decideProposal, getProposal, listAgents, listProposals, needsReview, propose, saveAgentSettings, startAgents} from './agents.ts';
import {QUEUE_KINDS, type QueueKind} from './approvalqueue.ts';
import type {Risk} from './oprisk.ts';
import {safeTarget} from './integrations.ts';
import {acceptInvite, createInvite, findInvite, latestInvites, listInvites, migrateInvites, renewInvite, revokeInvite} from './invites.ts';
import {Forbidden, createToken, deleteToken, guarded, listTokens, migrateTokens, tokenPerson} from './tokens.ts';
import {buildMcp} from './mcp.ts';
import * as z from 'zod';
import {handleMcpHttp} from './mcp-http.ts';
import {seen} from './seen.ts';
import {listSettings, setSetting, settingsHistory, undoSetting} from './settingsRegistry.ts';
import {links, onboardAgent, stepsFor} from './onboard.ts';
import {accessGrant, connectionAs, disconnect, handleOAuth, isOAuthAccess, isOAuthPath, listConnections, mcpResource, migrateOAuth, resourceMetadataUrl, revokePerson, type Grant, type OAuthContext} from './oauth.ts';
import {devLogMode, googleSignInCallback, googleSignInReady, googleSignInStart, logSignIn, clientIp, publicUrl, sendSmtp, smtpReady, staffGoogleOnly, type SignInMethod} from './signin.ts';
import {migratePlanning, planningPeople} from './planner.ts';
import {migrateAiWork, readFile} from './aiwork.ts';
import {migrateApprovals} from './approvals.ts';
import {archiveWorkspace, createWorkspace, listWorkspaces, publicInfo, reorderWorkspaces, updateWorkspace, workspaceDir, type WorkspaceInfo} from './workspaces.ts';
import {dirname, join} from 'node:path';
import {decodeImage} from './images.ts';
import {seedSampleWorkspaces} from './demo.ts';
import type {ChangeEvent, Project} from '../src/types.ts';

type Next = (err?: unknown) => void;
const ITEM_FIELDS = new Set(['parentId', 'type', 'title', 'body', 'status', 'priority', 'assignees', 'start', 'due', 'estimate', 'tags', 'sprint', 'sort', 'recur', 'fields', 'projectId', 'deps', 'completed']);
const loginTries = new Map<string, number[]>();
class Denied extends Error {}

async function readJson(req: IncomingMessage, limit = 2_000_000): Promise<any> {
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > limit) throw new Invalid('Request body is too large'); }
  if (!body) return {};
  try { return JSON.parse(body); } catch { throw new Invalid('Body must be JSON'); }
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(data ?? null));
}

type Handler = (req: IncomingMessage, res: ServerResponse, next: Next) => Promise<void> | void;
const cookieValue = (cookie: string | undefined, name: string) => cookie?.split(';').map(c => c.trim().split('=')).find(([k]) => k === name)?.[1];

/**
 * Mounts the API. Each workspace gets its own handler and database, opened on first use. The workspace comes
 * from the x-workspace header, then ?ws=, then the tasks_ws cookie (set by the app's switcher), else "main".
 * Passing a Tasks instance (tests) serves just that one.
 */
/** What every workspace handler shares: the account store and a way to reach all workspaces. */
type Shared = {accounts: Accounts; all: () => {id: string; name: string; tasks: Tasks}[]; signInLog: string};

export function apiMiddleware(single?: Tasks): Handler {
  if (single) {
    const shared: Shared = {accounts: new Accounts(new DatabaseSync(':memory:')), all: () => [{id: 'main', name: 'Cadence', tasks: single}], signInLog: join(single.dataDir, 'signin-log.jsonl')};
    return workspaceApi(single, {id: 'main', dir: single.dataDir, main: true}, () => single, () => {}, shared);
  }
  // The sign-in log sits beside the account store, in the data volume.
  const shared: Shared = {accounts: openAccounts(), all: () => listWorkspaces().map(w => ({id: w.id, name: w.name, tasks: open(w).tasks})),
    signInLog: join(dirname(listWorkspaces().find(w => w.id === 'main')!.db), 'signin-log.jsonl')};
  const handlers = new Map<string, {h: Handler; tasks: Tasks}>();
  const close = (id: string) => { const x = handlers.get(id); if (x) { x.tasks.db.close(); handlers.delete(id); } };
  const open = (w: WorkspaceInfo): {h: Handler; tasks: Tasks} => {
    let x = handlers.get(w.id);
    if (!x) {
      const tasks = new Tasks(openDb(w.db));
      tasks.dataDir = workspaceDir(w);
      x = {tasks, h: workspaceApi(tasks, {id: w.id, dir: workspaceDir(w), main: w.id === 'main'}, (ww): Tasks => open(ww).tasks, close, shared)};
      handlers.set(w.id, x);
    }
    return x;
  };
  if (process.env.TASKS_DEMO === '1') seedSampleWorkspaces(w => open(w).tasks);
  return (req, res, next) => {
    const url = new URL(req.url ?? '/', 'http://local');
    if (url.pathname !== '/mcp' && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/auth/google/') && !isOAuthPath(url.pathname)) return next();
    const asked = String(req.headers['x-workspace'] ?? '') || url.searchParams.get('ws') || '';
    const list = listWorkspaces();
    const w = list.find(x => x.id === (asked || cookieValue(req.headers.cookie, 'tasks_ws') || 'main')) ?? (asked ? null : list[0]);
    if (!w) return send(res, 404, {error: 'Unknown workspace'});
    return open(w).h(req, res, next);
  };
}

function workspaceApi(tasks: Tasks, info: {id: string; dir: string; main: boolean}, openTasks: (w: WorkspaceInfo) => Tasks, closeWorkspace: (id: string) => void, {accounts, all, signInLog}: Shared): Handler {
  // The main workspace keeps backups in data/backups (or TASKS_BACKUPS); others in their own folder.
  const bdir = info.main ? undefined : join(info.dir, 'backups');
  // Agent status and removal need the app sign-ins (OAuth), which live in the accounts database.
  tasks.workspaceId = info.id;
  tasks.oauthSeen = people => people.length ? Object.fromEntries((accounts.db.prepare(`select person, max(last_used) as seen from oauth_tokens where workspace = ? and revoked is null and person in (${people.map(() => '?').join(',')}) group by person`)
    .all(info.id, ...people) as {person: string; seen: string | null}[]).filter(r => r.seen).map(r => [r.person, r.seen!])) : {};
  tasks.revokeOAuth = person => revokePerson(accounts.db, info.id, person);
  migrate(tasks.db);
  migrateTokens(tasks.db);
  migratePlanning(tasks);
  migrateAiWork(tasks);
  migrateApprovals(tasks);
  migrateInvites(tasks.db);
  migrateGoogleLinks(tasks.db);
  migrateEvents(tasks);
  migrateSops(tasks);
  migrateBoards(tasks);
  migrateDayPlans(tasks);
  migratePluginInstalls(tasks.db);
  // Plugins: one catalog for every workspace on this server; the server owner reviews what is shared with everyone.
  tasks.catalog = new PluginCatalog(accounts.db);
  tasks.isReviewer = pid => {
    if (!getWorkspace(tasks.db).requireLogin) return true;
    const email = pid ? (tasks.db.prepare('select email from people where id = ?').get(pid) as {email: string | null} | undefined)?.email : null;
    const owner = accounts.owner();
    return !!email && !!owner && accounts.group(owner).includes(email);
  };
  // Invite links: emailed only when PUBLIC_URL is set (never built from a request's Host for email). The page passes
  // the address in use as base, so an admin can still copy a link without PUBLIC_URL.
  const sendInvite = async (email: string, secret: string, by: string | null, base: string | null) => {
    if (!base) return {link: null, emailed: false};
    const link = `${base}/?ws=${info.id}#/invite/${secret}`;
    const who = by ? tasks.listPeople().find(p => p.id === by)?.name ?? 'Someone' : 'Someone';
    const wname = listWorkspaces().find(x => x.id === info.id)?.name ?? 'Cadence';
    const subject = `${who} invited you to ${wname} on Cadence`, text = `${who} invited you to the ${wname} workspace on Cadence.\n\nJoin here (the link works once and expires in 7 days):\n${link}`;
    let emailed = false;
    // SMTP, else this workspace's connected Gmail sender.
    if (publicUrl()) try { emailed = smtpReady() ? await sendSmtp(email, subject, text) : await sendEmail(tasks.db, email, subject, text); } catch (e) { console.error('Invite email failed', e); }
    return {link, emailed};
  };
  tasks.mailInvite = (email, secret, by) => sendInvite(email, secret, by, publicUrl());
  // Day planner reminders: checked every minute.
  setInterval(() => { try { dayPlanReminders(tasks); } catch (e) { console.error('Day planner reminders failed', e); } }, 60_000).unref();
  migrateOAuth(accounts.db);
  startCalendarSync(tasks, info.id, {poll: process.env.NODE_ENV !== 'test' && !process.env.TASKS_NO_SYNC});
  // AI agents hear when their owner gets new work; their webhook (Zapier, n8n, a Claude trigger) fires too.
  startAgents(tasks, {post: async (url, payload) => {
    if (!(await safeTarget(url))) throw new Error(`Webhook target not allowed: ${url}`);
    const r = await fetch(url, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(payload), signal: AbortSignal.timeout(10_000)});
    if (!r.ok) throw new Error(`Webhook answered ${r.status}`);
  }});
  if (info.main) tasks.seedIfEmpty();
  migrate(tasks.db); // marks the first person as admin once people exist
  // Every workspace gets an All projects rollup at the top, once. Deleting it is respected.
  if (!tasks.db.prepare("select 1 from workspace where key = 'rollup-added'").get()) {
    if (!tasks.listProjects().some(p => p.settings.rollup)) tasks.createRollup();
    tasks.db.prepare("insert into workspace (key, value) values ('rollup-added', '1') on conflict(key) do nothing").run();
  }
  // Built-in Routines and Archive and later spaces, in every workspace.
  tasks.ensureSystemSpaces();
  // Scheduled snapshots: checked on start and every 10 minutes against the saved interval.
  const auto = () => { try { const f = maybeSnapshot(tasks.db, bdir); mirrorUploads(tasks.dataDir, bdir); if (f) void uploadSnapshot(info.id, f, getSettings(bdir)); } catch (e) { console.error('Snapshot failed', e); } };
  auto();
  setInterval(auto, 10 * 60 * 1000).unref();
  // Due-date automations and sprint rollover, checked on start and hourly.
  const periodic = () => { try { tasks.periodic(); } catch (e) { console.error('Periodic check failed', e); } };
  periodic();
  setInterval(periodic, 3600 * 1000).unref();
  tasks.workspace = info.id;
  startWebhooks(tasks);
  startBoards(tasks);
  tasks.onNotify(n => { sendNotificationEmail(tasks.db, n, {smtp: sendSmtp, base: publicUrl()}).catch(e => console.error('Email notification failed', e.message)); });
  // Push to the person's phones and desktops (every device of their linked accounts), unless they turned that kind off or it is quiet time.
  const personEmail = (id: string) => (tasks.db.prepare('select email from people where id = ? and active = 1').get(id) as {email: string | null} | undefined)?.email?.trim().toLowerCase() || null;
  const pushTo = async (emails: string[], msg: push.PushMessage) => {
    const v = accounts.vapid(), subject = process.env.CADENCE_PUSH_CONTACT ?? `mailto:${accounts.owner() ?? 'admin@example.com'}`;
    let sent = 0;
    await Promise.all(accounts.subs(emails).map(async s => {
      try {
        const status = await push.send(s, msg, v, subject);
        if (status === 404 || status === 410) accounts.unsubscribe(s.endpoint); else if (status < 300) sent++;
      } catch (e) { console.error('Push failed', (e as Error).message); }
    }));
    return sent;
  };
  tasks.onNotify(n => {
    const email = personEmail(n.person);
    if (!email) return;
    const group = accounts.group(email), prefs = accounts.notifyPrefs(group);
    if (prefs.off.includes(n.kind) || quietNow(prefs)) return;
    const actorName = n.actor ? (tasks.db.prepare('select name from people where id = ?').get(n.actor) as {name: string} | undefined)?.name : undefined;
    const spaces = all(), wsName = spaces.length > 1 ? spaces.find(w => w.id === info.id)?.name : undefined;
    const unread = (tasks.db.prepare('select count(*) as n from notifications where person = ? and read = 0').get(n.person) as {n: number}).n + 1;
    void pushTo(group, {title: [actorName ?? 'Cadence', wsName].filter(Boolean).join(' in '), body: n.text, unread,
      url: n.itemId ? `/?ws=${info.id}#/open/${n.itemId}` : `/?ws=${info.id}#/inbox`, tag: n.itemId ?? undefined});
  });
  // Live updates go only to people who can see the project the change belongs to.
  const clients = new Map<ServerResponse, string | null>();
  const eventProject = (e: ChangeEvent): string | null =>
    e.kind === 'item' ? e.item.projectId : e.kind === 'item-deleted' || e.kind === 'sprint' || e.kind === 'view' ? e.projectId : e.kind === 'project' ? e.project.id : null;
  const broadcast = (e: ChangeEvent) => {
    const pid = eventProject(e), checkAccess = !!pid && getWorkspace(tasks.db).requireLogin;
    for (const [c, who] of clients) {
      if (checkAccess) {
        try { if (!capsFor(tasks.db, who, (tasks.project(pid).settings as {access?: Access}).access, false, pid).has('view')) continue; } catch { continue; }
      }
      c.write(`data: ${JSON.stringify(e)}\n\n`);
    }
  };
  tasks.on(broadcast);
  // A comment line every 25 seconds keeps the event stream open through proxies that close quiet connections
  // (a closed stream misses events: a timer stopped in one tab would still show running in another).
  const beat = setInterval(() => { for (const c of clients.keys()) { try { c.write(': ping\n\n'); } catch { /* closed */ } } }, 25000);
  beat.unref?.();

  // Writes from another process (the MCP server) bump data_version; tell clients to refetch.
  let version = (tasks.db.prepare('pragma data_version').get() as {data_version: number}).data_version;
  const timer = setInterval(() => {
    const v = (tasks.db.prepare('pragma data_version').get() as {data_version: number}).data_version;
    if (v !== version) { version = v; broadcast({kind: 'refresh'}); }
  }, 1000);
  timer.unref();

  const isAdmin = (pid: string | null) => !!pid && !!(tasks.db.prepare('select admin from people where id = ?').get(pid) as {admin: number} | undefined)?.admin;
  const access = (p: Project) => (p.settings as {access?: Access}).access;
  const caps = (actor: string | null, projectId: string, strict = false) => capsFor(tasks.db, actor, access(tasks.project(projectId)), strict, projectId);
  // System mail (sign-in links, invites): SMTP, else the main workspace's connected Gmail sender. False when neither is set up.
  const mainDb = () => (all().find(w => w.id === 'main') ?? all()[0])?.tasks.db;
  const gmailReady = () => { const db = mainDb(); if (!db) return false; const g = getWorkspace(db).google; return !!(g.refreshToken && g.senderEmail); };
  const systemMail = async (to: string, subject: string, text: string) => {
    if (smtpReady()) return sendSmtp(to, subject, text);
    const db = mainDb();
    return db ? sendEmail(db, to, subject, text) : false;
  };
  /** Email sign-in links are offered when PUBLIC_URL is set and mail can go out (or, on localhost, links go to the log). */
  const emailLinkReady = () => !!publicUrl() && (smtpReady() || gmailReady() || devLogMode());
  const logAttempt = (req: IncomingMessage, email: string, method: SignInMethod, result: string) => logSignIn(signInLog, req, email, method, result);
  const memberId = (t: Tasks, email: string) => (t.db.prepare('select id from people where lower(email) = ? and active = 1').get(email) as {id: string} | undefined)?.id ?? null;
  /** Workspaces where this account is an active member. */
  /** Who a set of linked accounts is in a workspace: the first of them (the signed-in one first) that is a member. */
  const memberIn = (t: Tasks, emails: string[]) => { for (const e of emails) { const id = memberId(t, e); if (id) return id; } return null; };
  /** Workspaces where any of these linked accounts is an active member, with the account used there. */
  const memberships = (emails: string[]) => all().map(w => ({id: w.id, name: w.name, as: emails.find(e => memberId(w.tasks, e))})).filter(w => w.as);
  /** Password hashes an older install kept per workspace (accounts.verify moves them to the account). */
  const legacyHashes = (email: string) => () => all().flatMap(w => w.tasks.db.prepare('select password from people where lower(email) = ? and active = 1 and password is not null').all(email).map(r => r.password as string));
  /** People rows keep a copy of the account's password hash, for re-checking it when signing approvals. */
  const syncHash = (email: string, hash: string | null) => { for (const w of all()) w.tasks.db.prepare('update people set password = ? where lower(email) = ?').run(hash, email); };
  // Sign-in for apps (OAuth, oauth.ts): a grant acts as one person in one workspace, while that person is active with that account.
  // A grant may also act as an AI agent the approving person owns (Connect Claude as its own agent).
  const grantAlive = (g: Grant) => {
    const w = all().find(x => x.id === g.workspace); if (!w) return false;
    const me = memberId(w.tasks, g.email); if (!me) return false;
    if (me === g.person) return true;
    const a = w.tasks.db.prepare("select owner from people where id = ? and kind = 'ai' and coalesce(active, 1) = 1").get(g.person) as {owner: string | null} | undefined;
    return !!a && a.owner === me;
  };
  const wsTasks = (id: string) => { const w = all().find(x => x.id === id); if (!w) throw new Invalid('No such workspace'); return w.tasks; };
  const oauthCtx = (): OAuthContext => ({accounts, alive: grantAlive, workspaceIds: () => all().map(w => w.id), signInOn: getWorkspace(tasks.db).requireLogin,
    agents: (wid, owner) => agentsOf(wsTasks(wid), owner).map(a => ({id: a.id, name: a.name})),
    newAgent: (wid, owner, name) => { const a = addAgent(wsTasks(wid), owner, {name: name.slice(0, 60), provider: /chatgpt|openai/i.test(name) ? 'chatgpt' : /claude/i.test(name) ? 'claude' : 'other'}); return {id: a.id, name: a.name}; },
    memberships: emails => all().flatMap(w => {
      const email = emails.find(e => memberId(w.tasks, e));
      if (!email) return [];
      const person = memberId(w.tasks, email)!;
      return [{id: w.id, name: w.name, email, person, personName: (w.tasks.db.prepare('select name from people where id = ?').get(person) as {name: string}).name}];
    })});
  const team = () => { const inv = latestInvites(tasks.db); return tasks.db.prepare('select id, name, email, color, role, admin, active, notify_email, notify_kinds, kind, job_roles, owner, last_seen, password is not null as has_password from people order by name').all()
    .map(r => ({lastSeen: (r.last_seen as string) ?? null, owner: (r.owner as string) ?? null, invite: (() => { const i = r.email ? inv.get(String(r.email).toLowerCase()) : undefined; return i ? {id: i.id, state: i.state, created: i.created, expires: i.expires, accepted: i.accepted} : null; })(), id: r.id, name: r.name, email: r.email ?? '', color: r.color, role: r.role, admin: !!r.admin, active: !!r.active, notifyEmail: !!r.notify_email, notifyKinds: (() => { try { return r.notify_kinds ? JSON.parse(String(r.notify_kinds)) : null; } catch { return null; } })(), hasPassword: !!r.has_password, kind: r.kind === 'ai' ? 'ai' : 'human',
      jobRoles: (() => { try { return JSON.parse(String(r.job_roles ?? '[]')); } catch { return []; } })()})); };
  // Domain join: a Google-verified address on a listed company domain joins every workspace that lists it (jobroles.ts).
  const joinDomains = (email: string) => {
    if (joinByDomain(all().map(w => w.tasks), email, db => getWorkspace(db).domainJoin) && !accounts.has(email)) accounts.setHash(email, null);
  };

  return async (req: IncomingMessage, res: ServerResponse, next: Next) => {
    const url = new URL(req.url ?? '/', 'http://local');
    // Google sign-in lives outside /api so its redirect URI is {PUBLIC_URL}/auth/google/callback.
    if (url.pathname === '/auth/google/start' && req.method === 'GET') return googleSignInStart(req, res);
    if (url.pathname === '/auth/google/callback' && req.method === 'GET') {
      const secureCb = req.headers['x-forwarded-proto'] === 'https' || 'encrypted' in req.socket;
      return googleSignInCallback(req, res, url, {hasAccount: e => { joinDomains(e); return accounts.has(e); }, log: (e, r) => logAttempt(req, e, 'google', r),
        signIn: e => accountCookie(accounts.startSession(e), secureCb)});
    }
    if (isOAuthPath(url.pathname)) return handleOAuth(req, res, url, oauthCtx());
    // MCP over HTTP for remote AI apps: a Team page token or an OAuth access token, every tool permission-checked.
    if (url.pathname === '/mcp') {
      const resourceMetadata = publicUrl() ? resourceMetadataUrl(url.searchParams.get('ws') ? info.id : null) : null;
      if (isOAuthAccess(req.headers.authorization)) {
        // The grant names its workspace; the person must still be an active member with the account that approved.
        const g = accessGrant(accounts.db, req.headers.authorization!.replace(/^Bearer\s+/i, ''));
        const w = g && grantAlive(g) ? all().find(x => x.id === g.workspace) : undefined;
        return handleMcpHttp(w?.tasks ?? tasks, req, res, {as: w ? g!.person : null, resourceMetadata});
      }
      return handleMcpHttp(tasks, req, res, {resourceMetadata});
    }
    if (!url.pathname.startsWith('/api/')) return next();
    const parts = url.pathname.slice(5).split('/').filter(Boolean);
    const m = req.method ?? 'GET';
    const q = (k: string) => url.searchParams.get(k) ?? undefined;
    const ws = getWorkspace(tasks.db);
    const token = cookieValue(req.headers.cookie, ACCOUNT_COOKIE);
    const account = ws.requireLogin ? accounts.sessionEmail(token) : null;
    const emails = account ? accounts.group(account) : [];
    const secure = req.headers['x-forwarded-proto'] === 'https' || 'encrypted' in req.socket;
    const signIn = (email: string) => accountCookie(accounts.startSession(email), secure);
    // A bearer token (AI agents, other systems) wins; then the session; then, in open mode, the x-person header.
    const bearer = tokenPerson(tasks.db, req.headers.authorization);
    if (req.headers.authorization && !bearer) return send(res, 401, {error: 'Invalid or revoked token'});
    const actor = bearer ?? (ws.requireLogin ? (account ? memberIn(tasks, emails) : null) : ((req.headers['x-person'] as string) || null));
    if (actor) seen(tasks, actor);
    const [a, b, c] = parts;
    // Google Calendar push notifications: no session, no JSON. The channel id, resource id and secret token must match.
    if (a === 'google' && b === 'push' && m === 'POST') { req.resume(); const ok = onPush(tasks, req.headers); return send(res, ok ? 200 : 404, {ok}); }
    try {
      // Cross-site protection: writes must be JSON from this app's own origin. Browsers cannot send
      // application/json cross-origin without a preflight, and the dev server answers no preflights.
      if (m !== 'GET' && m !== 'HEAD') {
        const origin = req.headers.origin, host = req.headers.host;
        if (!bearer && origin && origin !== `http://${host}` && origin !== `https://${host}`) return send(res, 403, {error: 'Cross-origin request refused'});
        const ct = String(req.headers['content-type'] ?? '');
        if (m !== 'DELETE' && !ct.startsWith('application/json') && !(a === 'auth' && b === 'logout') && a !== 'hooks') return send(res, 415, {error: 'Send JSON with content-type application/json'});
      }
      const body = m === 'GET' || m === 'DELETE' ? {} : a === 'hooks' && b?.startsWith('wb_') ? await readJson(req, 200_000).catch(() => ({})) : await readJson(req, a === 'import' || (a === 'me' && b === 'import') ? 100_000_000 : c === 'files' || c === 'file-tasks' || (a === 'hooks' && b === 'in') ? 15_000_000 : a === 'plugins' ? 4_000_000 : 2_000_000);
      const num = (v: string | undefined, d: number, max: number) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : d; };
      const need = (projectId: string, cap: Cap) => { if (!caps(actor, projectId, !!bearer).has(cap)) throw new Denied(`You need "${CAP_LABELS[cap]}" permission in this space`); };
      const needAdmin = () => { if ((ws.requireLogin || bearer) && !isAdmin(actor)) throw new Denied('Only workspace admins can do this'); };
      const canSee = (projectId: string) => caps(actor, projectId, !!bearer).has('view');
      // An AI agent on "review" (with a token): the change waits for its owner unless it follows an approved AI SOP.
      const held = (op: string, args: unknown[]) => !!bearer && needsReview(tasks, actor, op, args) && !approvedSop(tasks, actor!, op, args);
      const seesItem = (itemId: string) => { try { return canSee(tasks.item(itemId).projectId); } catch { return false; } };

      // ---- Sign-in (always reachable) ----
      if (a === 'auth') {
        if (b === 'me' && m === 'GET') {
          const me = actor ? tasks.listPeople().find(p => p.id === actor) ?? null : null;
          return send(res, 200, {required: ws.requireLogin, forced: loginForced(), account, setup: ws.requireLogin && !accounts.count(),
            signup: accounts.signup(), memberWorkspaces: accounts.setting('memberWorkspaces') === 'off' ? 'off' : 'on', owner: !!account && accounts.owner() === account,
            linked: emails.slice(1), memberOf: account && !me ? memberships(emails) : undefined, person: me, admin: !ws.requireLogin || isAdmin(actor), googleReady: !!(ws.google.clientId && ws.google.clientSecret),
            signInGoogle: googleSignInReady(), signInLink: emailLinkReady(),
            caps: Object.fromEntries(tasks.listProjects().map(p => [p.id, [...caps(actor, p.id)]]))});
        }
        // First run of a hosted server: the first account becomes admin of every workspace.
        if (b === 'setup' && m === 'POST') {
          if (!ws.requireLogin || accounts.count()) throw new Invalid('This server is already set up. Sign in instead.');
          const email = String(body.email ?? '').trim().toLowerCase(), name = String(body.name ?? '').trim().slice(0, 80);
          if (!/^[^\s@<>",;:]+@[^\s@<>",;:]+\.[a-z]{2,}$/i.test(email)) throw new Invalid('Enter a valid email address');
          const hash = hashPassword(String(body.password ?? ''));
          for (const w of all()) {
            // Claim the person with this email, else the first admin without an email, else a new admin.
            const t = w.tasks;
            const id = (t.db.prepare('select id from people where lower(email) = ?').get(email) as {id: string} | undefined)?.id
              ?? (t.db.prepare("select id from people where admin = 1 and (email is null or email = '') and kind != 'ai' order by rowid").get() as {id: string} | undefined)?.id
              ?? t.createPerson({name: name || email.split('@')[0], email}).id;
            t.db.prepare('update people set email = ?, admin = 1, active = 1 where id = ?').run(email, id);
            if (name) t.db.prepare('update people set name = ? where id = ?').run(name, id);
            t.emit({kind: 'people'});
          }
          accounts.setHash(email, hash);
          accounts.setSetting('owner', email);
          syncHash(email, hash);
          res.setHeader('set-cookie', signIn(email));
          return send(res, 200, {ok: true});
        }
        // Create an account on your own (only when the owner allows it): you get your own workspace to start in.
        if (b === 'signup' && m === 'POST') {
          if (!ws.requireLogin || accounts.signup() !== 'open') throw new Denied('Accounts on this server are by invitation. Ask a workspace admin to invite your email.');
          const key = `signup|${req.socket.remoteAddress}`, tries = (loginTries.get(key) ?? []).filter(t => Date.now() - t < 3600_000);
          if (tries.length >= 5) return send(res, 429, {error: 'Too many new accounts from here. Try again later.'});
          const email = String(body.email ?? '').trim().toLowerCase(), name = String(body.name ?? '').trim().slice(0, 80) || email.split('@')[0];
          if (!/^[^\s@<>",;:]+@[^\s@<>",;:]+\.[a-z]{2,}$/i.test(email)) throw new Invalid('Enter a valid email address');
          if (accounts.has(email)) throw new Invalid('That email already has an account. Sign in instead.');
          const hash = hashPassword(String(body.password ?? ''));
          loginTries.set(key, [...tries, Date.now()]);
          const w = createWorkspace({name: `${name.split(' ')[0]}'s workspace`});
          const t = openTasks(w);
          const p = t.createPerson({name, email});
          t.db.prepare('update people set admin = 1, password = ? where id = ?').run(hash, p.id);
          t.createProject({name: 'General'});
          accounts.setHash(email, hash);
          res.setHeader('set-cookie', signIn(email));
          return send(res, 201, {ok: true, workspace: w.id});
        }
        // Email me a sign-in link: the same answer whether or not the email has an account. The link opens a page
        // whose Sign in button posts the token, so mail scanners that fetch links do not use it up.
        if (b === 'email-link' && !c && m === 'POST') {
          const email = String(body.email ?? '').trim().toLowerCase().slice(0, 200), ip = clientIp(req), now = Date.now();
          const recent = (k: string) => (loginTries.get(k) ?? []).filter(t => now - t < 15 * 60_000);
          const byEmail = recent(`elink|${email}`), byIp = recent(`elink-ip|${ip}`);
          if (byEmail.length >= 5 || byIp.length >= 10) { logAttempt(req, email, 'link', 'rate limited'); return send(res, 429, {error: 'Too many sign-in links. Wait 15 minutes and try again.'}); }
          loginTries.set(`elink|${email}`, [...byEmail, now]); loginTries.set(`elink-ip|${ip}`, [...byIp, now]);
          const reply = {ok: true, message: 'If that email has an account, a sign-in link is on its way. It works once, for 15 minutes.'};
          const base = publicUrl();
          if (!accounts.has(email)) { logAttempt(req, email, 'link', 'no account'); return send(res, 200, reply); }
          if (staffGoogleOnly(email)) { logAttempt(req, email, 'link', 'refused: staff use Google'); return send(res, 200, reply); }
          if (!base) { logAttempt(req, email, 'link', 'refused: PUBLIC_URL not set'); return send(res, 200, reply); }
          const link = `${base}/#/signin-link/${accounts.startSignInLink(email)}`;
          const sent = await systemMail(email, 'Your Cadence sign-in link', `Use this link to sign in to Cadence as ${email}. It works once, for 15 minutes:
${link}

If you did not ask for it, ignore this email.`)
            .catch(e => { console.error('Sign-in link email failed', (e as Error).message); return false; });
          if (!sent) console.log(`[cadence] No email sender is set up. Sign-in link for ${email}: ${link}`);
          logAttempt(req, email, 'link', sent ? 'link sent' : 'link printed in server log');
          return send(res, 200, reply);
        }
        if (b === 'email-link' && c === 'use' && m === 'POST') {
          const email = accounts.useSignInLink(String(body.token ?? ''));
          if (!email) { logAttempt(req, '', 'link', 'invalid or expired'); throw new Invalid('This link has expired or was already used. Ask for a new one.'); }
          if (staffGoogleOnly(email)) { logAttempt(req, email, 'link', 'refused: staff use Google'); throw new Denied('Staff accounts sign in with Google.'); }
          logAttempt(req, email, 'link', 'ok');
          res.setHeader('set-cookie', signIn(email));
          return send(res, 200, {ok: true});
        }
        // The server owner decides who can create accounts.
        if (b === 'server' && m === 'PUT') {
          if (!account || accounts.owner() !== account) throw new Denied('Only the server owner changes this');
          if (body.signup === 'open' || body.signup === 'invite') accounts.setSetting('signup', body.signup);
          if (body.memberWorkspaces === 'on' || body.memberWorkspaces === 'off') accounts.setSetting('memberWorkspaces', body.memberWorkspaces);
          return send(res, 200, {signup: accounts.signup(), memberWorkspaces: accounts.setting('memberWorkspaces') === 'off' ? 'off' : 'on'});
        }
        if (b === 'login' && m === 'POST') {
          const email = String(body.email ?? '').trim().toLowerCase();
          const key = `${email}|${req.socket.remoteAddress}`;
          const tries = (loginTries.get(key) ?? []).filter(t => Date.now() - t < 15 * 60_000);
          if (tries.length >= 8) { logAttempt(req, email, 'password', 'rate limited'); return send(res, 429, {error: 'Too many attempts. Wait 15 minutes and try again.'}); }
          if (staffGoogleOnly(email)) { logAttempt(req, email, 'password', 'refused: staff use Google'); return send(res, 403, {error: 'Staff accounts sign in with Google.'}); }
          if (!accounts.verify(email, String(body.password ?? ''), legacyHashes(email))) { loginTries.set(key, [...tries, Date.now()]); logAttempt(req, email, 'password', 'wrong password'); return send(res, 401, {error: 'Email or password is wrong'}); }
          loginTries.delete(key);
          logAttempt(req, email, 'password', 'ok');
          res.setHeader('set-cookie', signIn(email));
          return send(res, 200, {ok: true, memberOf: memberships(accounts.group(email))});
        }
        // Link another of your accounts (its email and password), or unlink one.
        if (b === 'link' && account) {
          if (m === 'POST') {
            const other = String(body.email ?? '').trim().toLowerCase(), key = `link|${account}|${req.socket.remoteAddress}`;
            const tries = (loginTries.get(key) ?? []).filter(t => Date.now() - t < 15 * 60_000);
            if (tries.length >= 8) return send(res, 429, {error: 'Too many attempts. Wait 15 minutes and try again.'});
            if (emails.includes(other)) throw new Invalid('That account is already yours here');
            if (!accounts.verify(other, String(body.password ?? ''), legacyHashes(other))) { loginTries.set(key, [...tries, Date.now()]); return send(res, 401, {error: 'Email or password is wrong'}); }
            accounts.link(account, other);
            return send(res, 200, {linked: accounts.group(account).slice(1)});
          }
          if (m === 'DELETE' && c) { accounts.unlink(account, decodeURIComponent(c).toLowerCase()); return send(res, 200, {linked: accounts.group(account).slice(1)}); }
        }
        // Apps this account connected by signing in (claude.ai connectors), with Disconnect. mcpUrl is what people paste.
        if (b === 'apps' && account && !bearer) {
          if (!c && m === 'GET') {
            const names = new Map(all().map(w => [w.id, w.name]));
            const who = (x: {workspace: string; person: string}) => { try { const w = all().find(y => y.id === x.workspace); const r = w?.tasks.db.prepare('select name, kind from people where id = ?').get(x.person) as {name: string; kind: string | null} | undefined; return r ? {asName: r.name, asAgent: r.kind === 'ai'} : {}; } catch { return {}; } };
            return send(res, 200, {mcpUrl: publicUrl() ? mcpResource() : null, workspaceUrl: publicUrl() ? mcpResource(info.id) : null,
              apps: listConnections(accounts.db, emails).map(x => ({...x, ...who(x), workspaceName: names.get(x.workspace) ?? x.workspace,
                agents: (() => { try { const w = all().find(y => y.id === x.workspace)!; const me = emails.map(e => memberId(w.tasks, e)).find(Boolean); return me ? agentsOf(w.tasks, me).map(a => ({id: a.id, name: a.name})) : []; } catch { return []; } })()}))});
          }
          // Switch a connected app to one of your AI agents (or a new one), or back to you: {workspace, agent: id | 'new' | 'me', name?}.
          if (c && parts[3] === 'as' && m === 'POST') {
            const w = all().find(y => y.id === String(body.workspace)); if (!w) throw new NotFound('No such workspace');
            const me = emails.map(e => memberId(w.tasks, e)).find(Boolean); if (!me) throw new Denied('You are not in that workspace');
            if (body.agent === 'me') throw new Invalid('Apps work as one of your AI agents now, never as you. Pick an agent or a new one.');
            let person = me;
            {
              const mine = agentsOf(w.tasks, me), found = mine.find(a => a.id === body.agent);
              person = found ? found.id : addAgent(w.tasks, me, {name: String(body.name ?? 'Claude').slice(0, 60), provider: 'claude'}).id;
            }
            const n = connectionAs(accounts.db, emails, decodeURIComponent(c), w.id, person);
            return send(res, 200, {ok: true, changed: n, person});
          }
          if (c && m === 'DELETE') { disconnect(accounts.db, emails, decodeURIComponent(c), q('workspace')); return send(res, 200, {ok: true}); }
        }
        if (b === 'logout' && m === 'POST') { accounts.endSession(token); res.setHeader('set-cookie', accountCookie('', secure)); return send(res, 200, {ok: true}); }
        if (b === 'google' && c === 'start') {
          // Signing in with Google has its own route; this one is for connections (Gmail sender, calendars).
          if (q('mode') !== 'connect' && q('mode') !== 'link') { res.statusCode = 302; res.setHeader('location', '/auth/google/start'); res.end(); return; }
          const mode = q('mode') === 'connect' ? 'connect' : 'link';
          // A browser link cannot send x-person, so in open mode the app passes ?as=.
          const who = actor ?? (!ws.requireLogin ? q('as') ?? null : null);
          return googleStart(tasks.db, req, res, mode, who, (q('want') ?? 'calendar').split(',').filter((w): w is 'calendar' | 'gmail' | 'calendar-full' => w === 'calendar' || w === 'gmail' || w === 'calendar-full'), q('back'));
        }
        if (b === 'google' && c === 'callback') return googleCallback(tasks.db, req, res, url);
      }
      // ---- Invites: the link works while signed out; accepting signs you in ----
      if (a === 'invites' && b && b.length > 20) {
        if (!c && m === 'GET') {
          const inv = findInvite(tasks.db, b);
          const w = listWorkspaces().find(x => x.id === info.id);
          return send(res, 200, {email: inv.email, name: inv.name, role: ws.roles.find(r => r.id === inv.role)?.name ?? inv.role, workspace: w?.name ?? 'Tasks',
            invitedBy: inv.by ? tasks.listPeople().find(p => p.id === inv.by)?.name ?? null : null, hasAccount: accounts.has(inv.email), hasPassword: !!accounts.hash(inv.email), signedIn: account === inv.email, staff: staffGoogleOnly(inv.email), passwordless: googleSignInReady() || emailLinkReady()});
        }
        if (c === 'accept' && m === 'POST') {
          const key = `invite|${req.socket.remoteAddress}`;
          const tries = (loginTries.get(key) ?? []).filter(t => Date.now() - t < 15 * 60_000);
          if (tries.length >= 20) return send(res, 429, {error: 'Too many attempts. Wait 15 minutes and try again.'});
          loginTries.set(key, [...tries, Date.now()]);
          // Someone who already has an account joins signed in as it, or with its password; the password is not changed.
          // A new account needs only a name; a password is optional. Staff (STAFF_GOOGLE_DOMAIN) get no password and finish with Google.
          const inv = findInvite(tasks.db, b), existing = accounts.hash(inv.email), staff = staffGoogleOnly(inv.email);
          if (accounts.has(inv.email) && account !== inv.email && !(existing && !staff && checkPassword(String(body.password ?? ''), existing))) {
            logAttempt(req, inv.email, 'invite', 'refused: existing account not signed in');
            throw new Invalid(existing && !staff ? 'You already have an account. Enter its password to join.' : 'Sign in first, then open this link again.');
          }
          // Without Google or email links on this server, a new account needs a password to sign in again later.
          if (!accounts.has(inv.email) && !staff && !body.password && !googleSignInReady() && !emailLinkReady()) throw new Invalid('Choose a password (8 or more characters)');
          const pid = acceptInvite(tasks.db, b, staff || accounts.has(inv.email) ? {name: body.name} : body, (name, email) => tasks.createPerson({name, email}).id);
          if (!accounts.has(inv.email)) accounts.setHash(inv.email, (tasks.db.prepare('select password from people where id = ?').get(pid) as {password: string | null}).password);
          syncHash(inv.email, accounts.hash(inv.email));
          if (staff && account !== inv.email) { logAttempt(req, inv.email, 'invite', 'joined, Google sign-in required'); return send(res, 200, {ok: true, person: pid, google: true}); }
          logAttempt(req, inv.email, 'invite', 'ok');
          res.setHeader('set-cookie', signIn(inv.email));
          return send(res, 200, {ok: true, person: pid});
        }
      }
      if (ws.requireLogin && !actor) return account ? send(res, 403, {error: 'You are not a member of this workspace', notMember: true}) : send(res, 401, {error: 'Please sign in', signIn: true});

      // ---- API tokens for AI agents and integrations ----
      const isAgentPerson = (id: string) => (tasks.db.prepare('select kind from people where id = ?').get(id) as {kind?: string} | undefined)?.kind === 'ai';
      if (a === 'tokens') {
        if (!b && m === 'GET') {
          if (!ws.requireLogin || isAdmin(actor)) return send(res, 200, listTokens(tasks.db));
          const mine = new Set([actor ?? '', ...(actor ? agentsOf(tasks, actor).map(x => x.id) : [])]);
          return send(res, 200, listTokens(tasks.db).filter(t => mine.has(t.person)));
        }
        if (!b && m === 'POST') {
          const person = body.person ?? actor;
          if (!person) throw new Invalid('Pick who the token acts as');
          const ownAgent = !!actor && agentsOf(tasks, actor).some(x => x.id === person);
          if (person !== actor && !ownAgent) needAdmin();
          if (bearer) throw new Denied('Tokens cannot create tokens');
          // One way in for AIs: an agent's key comes from its row in Settings, AI agents (New key), never from here.
          if (isAgentPerson(person)) throw new Invalid('Keys for an AI agent come from Settings, AI agents: open the agent and press New key.');
          return send(res, 201, createToken(tasks.db, person, String(body.name ?? 'Script')));
        }
        if (b && m === 'DELETE') {
          const t = listTokens(tasks.db).find(x => x.id === b);
          if (!t) throw new NotFound('Token not found');
          if (t.person !== actor && !(actor && agentsOf(tasks, actor).some(x => x.id === t.person))) needAdmin();
          deleteToken(tasks.db, b); return send(res, 200, {ok: true});
        }
      }
      if (a === 'guide' && m === 'GET') {
        res.statusCode = 200; res.setHeader('content-type', 'text/markdown; charset=utf-8');
        res.end(readFileSync(new URL('../docs/AI-GUIDE.md', import.meta.url), 'utf8'));
        return;
      }

      // ---- Invites (admins) ----
      if (a === 'invites' && (!b || b.length <= 20)) {
        needAdmin();
        if (!b && m === 'GET') return send(res, 200, listInvites(tasks.db));
        // Without PUBLIC_URL the invite is not emailed; the admin copies the link (built from the address in use).
        const mailInvite = async ({invite, secret}: ReturnType<typeof createInvite>) =>
          ({...invite, ...(await sendInvite(invite.email, secret, actor, publicUrl() ?? `${secure ? 'https' : 'http'}://${req.headers.host}`))});
        if (!b && m === 'POST') return send(res, 201, await mailInvite(createInvite(tasks.db, body, actor, ws.roles.map(r => r.id), ws.jobRoles.map(j => j.id))));
        if (b && c === 'resend' && m === 'POST') return send(res, 201, await mailInvite(renewInvite(tasks.db, b, actor, ws.roles.map(r => r.id), ws.jobRoles.map(j => j.id))));
        if (b && m === 'DELETE') { revokeInvite(tasks.db, b); return send(res, 200, {ok: true}); }
      }
      // ---- Personal Google connections: calendars, events, Gmail ----
      if (a === 'google') {
        if (!actor) throw new Invalid('Pick who you are first');
        if (b === 'links' && !c && m === 'GET') return send(res, 200, listLinks(tasks.db, actor));
        if (b === 'links' && c && m === 'DELETE') { removeLink(tasks.db, actor, c); return send(res, 200, {ok: true}); }
        if (b === 'calendars' && m === 'GET') return send(res, 200, await calendars(tasks.db, actor, q('link') ?? ''));
        if (b === 'events' && m === 'GET') return send(res, 200, await events(tasks.db, actor, q('from') ?? '', q('to') ?? ''));
        if (b === 'events' && m === 'POST') return send(res, 201, await addEvent(tasks.db, actor, String(body.link ?? ''), String(body.calendar ?? 'primary'), {title: String(body.title ?? ''), date: String(body.date ?? ''), description: body.description}));
        if (b === 'gmail' && m === 'GET') return send(res, 200, await gmailSearch(tasks.db, actor, q('link') ?? '', q('q') ?? 'in:inbox', num(q('max'), 10, 25)));
      }
      // ---- Meetings and calendar events (Google Calendar sync in server/gcal.ts). /api/events is the live update stream. ----
      if (a === 'meetings') {
        if (!actor) throw new Invalid('Pick who you are first');
        const visible = (e: CalEvent) => canSeeEvent(e, actor, canSee);
        const withGoogle = async (e: CalEvent | {ok: boolean}) => {
          const google = await flushGoogle(tasks);
          const fresh = 'id' in e ? (() => { try { return getEvent(tasks, (e as CalEvent).id); } catch { return e; } })() : e;
          return {...fresh, google};
        };
        if (!b && m === 'GET') {
          const pid = q('project');
          const rollup = pid ? !!tasks.project(pid).settings.rollup : false;
          if (pid && !rollup) need(pid, 'view');
          return send(res, 200, listEvents(tasks, {from: q('from') ?? '', to: q('to') ?? '', person: actor, projectId: rollup ? undefined : pid, mine: q('mine') === '1'}, canSee).map(e => ({...e, googleUrl: googleUrl(tasks, e.occurrenceOf ?? e.id)})));
        }
        if (!b && m === 'POST') {
          if (body.projectId) need(body.projectId, 'edit');
          if (body.itemId) need(tasks.item(body.itemId).projectId, 'view');
          return send(res, 201, await withGoogle(createEvent(tasks, body, actor)));
        }
        if (b === 'free' && m === 'POST') {
          const people = tasks.listPeople();
          const ids: string[] = [], emails: string[] = [];
          for (const a0 of (Array.isArray(body.attendees) ? body.attendees : []).slice(0, 50)) {
            const p = people.find(x => x.id === a0 || x.name.toLowerCase() === String(a0).toLowerCase() || x.email?.toLowerCase() === String(a0).toLowerCase());
            if (p) ids.push(p.id); else if (/@/.test(String(a0))) emails.push(String(a0).toLowerCase());
          }
          if (!ids.includes(actor)) ids.unshift(actor);
          const from = String(body.from ?? tasks.today()), to = String(body.to ?? from);
          const s0 = calendarSettings(tasks, actor);
          const busy = await allBusy(tasks, ids, emails, actor, from, to);
          return send(res, 200, {slots: freeSlots(busy, {from, to, durationMin: Number(body.duration ?? 30), tz: s0.tz, workStart: s0.workStart, workEnd: s0.workEnd, max: num(String(body.max ?? ''), 5, 20)}), tz: s0.tz});
        }
        if (b === 'timeblock' && m === 'POST') {
          need(tasks.item(String(body.itemId ?? '')).projectId, 'edit');
          const r = timeblockItem(tasks, String(body.itemId), String(body.start ?? ''), String(body.end ?? ''), actor);
          return send(res, 201, {...r, event: await withGoogle(r.event)});
        }
        if (b === 'hours' && m === 'GET') return send(res, 200, Object.fromEntries([...busyHours(tasks, q('from') ?? '', q('to') ?? '', {timeblocks: q('timeblocks') === '1'})].map(([k, v]) => [k, Object.fromEntries(v)])));
        if (b) {
          const e = getEvent(tasks, b);
          if (!visible(e) && !isAdmin(actor)) throw new Denied('You cannot see this event');
          if (m === 'GET') return send(res, 200, {...e, googleUrl: googleUrl(tasks, e.id)});
          if (m === 'PATCH') {
            if (body.projectId) need(body.projectId, 'edit');
            const {scope, occurrence, ...patch} = body;
            return send(res, 200, await withGoogle(updateEvent(tasks, b, patch, actor, {scope: scope === 'one' ? 'one' : 'all', occurrence})));
          }
          if (m === 'DELETE') return send(res, 200, await withGoogle(deleteEvent(tasks, b, actor, {scope: q('scope') === 'one' ? 'one' : 'all', occurrence: q('occurrence')})));
        }
      }
      if (a === 'calendar') {
        if (!actor) throw new Invalid('Pick who you are first');
        if (b === 'settings' && m === 'GET') {
          const st = tasks.db.prepare('select calendar_id, last_sync, error, channel_expires from gcal_sync where link_id = ?').all(calendarSettings(tasks, actor).linkId ?? '');
          return send(res, 200, {...calendarSettings(tasks, actor), sync: st});
        }
        if (b === 'settings' && m === 'PUT') {
          const before = calendarSettings(tasks, actor);
          const next = saveCalendarSettings(tasks, actor, body);
          if (next.pushTasks !== before.pushTasks || next.tasksCalendarId !== before.tasksCalendarId || next.calendarId !== before.calendarId || next.doneRule !== before.doneRule)
            void pushAllItems(tasks, info.id, actor).catch(e => console.error('Due dates to Google failed', e.message));
          return send(res, 200, next);
        }
        if (b === 'sync' && m === 'POST') {
          const s0 = calendarSettings(tasks, actor);
          if (!s0.linkId) throw new Invalid('Connect Google Calendar first (My Google accounts on the Team page)');
          const out = [];
          for (const cal of s0.syncCalendars) out.push({calendar: cal, ...(await pullCalendar(tasks, actor, s0.linkId, cal))});
          return send(res, 200, out);
        }
        if (b === 'cadence-calendar' && m === 'POST') {
          const s1 = await createCadenceCalendar(tasks, actor);
          void pushAllItems(tasks, info.id, actor).catch(e => console.error('Due dates to Google failed', e.message));
          return send(res, 201, s1);
        }
      }
      // ---- Workspaces: list, create, rename, recolor, reorder ----
      if (a === 'workspaces') {
        if (!b && m === 'GET') {
          // Signed in, you see only the workspaces you belong to.
          const mine = ws.requireLogin && account ? new Set(memberships(emails).map(w => w.id)) : null;
          return send(res, 200, {current: info.id, list: listWorkspaces().filter(w => !mine || mine.has(w.id)).map(publicInfo)});
        }
        if (!b && m === 'POST') {
          // Admins add workspaces; any signed-in member may add one of their own (unless the server owner turned that off).
          // Either way the creator is its only member, so admins elsewhere never see into it.
          if (!isAdmin(actor)) {
            if (!ws.requireLogin || !account) needAdmin();
            if (accounts.setting('memberWorkspaces') === 'off') throw new Denied('On this server only admins add workspaces');
          }
          const w = createWorkspace(body);
          // The creator joins the new workspace as its admin, with a first project to start in.
          const t = openTasks(w);
          const me = actor ? tasks.listPeople().find(p => p.id === actor) : null;
          const p = t.createPerson({name: me?.name ?? (String(body.ownerName ?? '').trim() || 'Me'), email: me?.email || account || undefined});
          t.db.prepare('update people set admin = 1 where id = ?').run(p.id);
          t.createProject({name: String(body.firstProject ?? '').trim() || 'General'});
          return send(res, 201, {...publicInfo(w), me: p.id});
        }
        if (b === 'order' && m === 'PUT') { needAdmin(); if (!Array.isArray(body.ids)) throw new Invalid('ids must be a list'); return send(res, 200, reorderWorkspaces(body.ids.map(String).filter((x: string) => listWorkspaces().some(w => w.id === x))).map(publicInfo)); }
        if (b && m === 'DELETE') {
          if (b !== info.id) throw new Invalid('Open the workspace to delete it');
          if (b === 'main') throw new Invalid('The first workspace cannot be deleted');
          needAdmin();
          if (String(body.confirm ?? q('confirm') ?? '') !== listWorkspaces().find(x => x.id === b)?.name) throw new Invalid('Type the workspace name to confirm');
          closeWorkspace(b);
          return send(res, 200, {ok: true, movedTo: archiveWorkspace(b)});
        }
        if (b && m === 'PATCH') { if (b !== info.id) throw new Invalid('Open the workspace to change it'); needAdmin(); return send(res, 200, publicInfo(updateWorkspace(b, body))); }
      }
      if (a === 'events') {
        res.writeHead(200, {'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive'});
        res.write(': connected\n\n');
        clients.set(res, actor);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (a === 'bootstrap' && m === 'GET') {
        const projects = tasks.listProjects().filter(p => canSee(p.id)), ids = new Set(projects.map(p => p.id));
        const items = tasks.listItems().filter(i => ids.has(i.projectId)), seen = new Set(items.map(i => i.id));
        return send(res, 200, {
          people: tasks.listPeople(), projects, items, today: tasks.today(),
          time: Object.fromEntries(Object.entries(tasks.timeTotals()).filter(([iid]) => seen.has(iid))),
          sprints: tasks.listSprints().filter(s => ids.has(s.projectId)), views: projects.flatMap(p => tasks.listViews(p.id, actor)),
          prefs: actor && !bearer ? tasks.prefs(actor) : {}, plugins: listInstalls(tasks.db, actor), settings: {custom: ws.custom, features: ws.features, admin: !ws.requireLogin || isAdmin(actor)},
        });
      }

      // ---- Team, roles, workspace (admins) ----
      if (a === 'team') {
        if (!b && m === 'GET') {
          // Non-admins get only their own row and role names; the permission setup stays with admins.
          if ((ws.requireLogin || bearer) && !isAdmin(actor)) return send(res, 200, {people: team().filter(p => p.id === actor), roles: ws.roles.map(r => ({id: r.id, name: r.name})), caps: [], jobRoles: ws.jobRoles.map(j => ({id: j.id, name: j.name}))});
          return send(res, 200, {people: team(), roles: ws.roles, caps: CAPS.map(id => ({id, label: CAP_LABELS[id]})), jobRoles: ws.jobRoles, domainJoin: ws.domainJoin});
        }
        // Merge a duplicate row into another: {into}. Admins.
        if (b && c === 'merge' && m === 'POST') { needAdmin(); return send(res, 200, tasks.mergePeople(b, String(body.into ?? ''), actor)); }
        if (b && m === 'PATCH') {
          const self = b === actor;
          // People may change their own password and email preferences; everything else needs an admin.
          if (!self || body.role !== undefined || body.admin !== undefined || body.active !== undefined || body.jobRoles !== undefined) needAdmin();
          if (body.admin === false && b === actor && ws.requireLogin) throw new Invalid('You cannot remove your own admin rights');
          if (body.email !== undefined) {
            const email = String(body.email).trim().toLowerCase();
            if (email && !/^[^\s@<>",;:]+@[^\s@<>",;:]+\.[a-z]{2,}$/i.test(email)) throw new Invalid('That email address does not look valid');
            if (email && tasks.db.prepare('select 1 from people where lower(email) = ? and id != ?').get(email, b)) throw new Invalid('Another person already uses that email');
            const before = (tasks.db.prepare('select email from people where id = ?').get(b) as {email: string | null} | undefined)?.email?.toLowerCase() ?? '';
            tasks.db.prepare('update people set email = ? where id = ?').run(email || null, b);
            if (before !== email) revokePerson(accounts.db, info.id, b);
          }
          if (body.name !== undefined) {
            const name = String(body.name).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80);
            if (name) tasks.db.prepare('update people set name = ? where id = ?').run(name, b);
          }
          if (body.role !== undefined) tasks.db.prepare('update people set role = ? where id = ?').run(body.role, b);
          if (body.jobRoles !== undefined) tasks.db.prepare('update people set job_roles = ? where id = ?').run(JSON.stringify(cleanPersonJobRoles(body.jobRoles, ws.jobRoles)), b);
          if (body.admin !== undefined) tasks.db.prepare('update people set admin = ? where id = ?').run(body.admin ? 1 : 0, b);
          if (body.active !== undefined) tasks.db.prepare('update people set active = ? where id = ?').run(body.active ? 1 : 0, b);
          // Apps they connected by signing in stop working once they are deactivated (or, above, their email changes).
          if (body.active === false) revokePerson(accounts.db, info.id, b);
          // One way in for AIs: Add an AI. A person never becomes an agent, or back.
          if (body.kind !== undefined) throw new Invalid('A person cannot be turned into an AI agent. To add an AI, use Add an AI (Settings, AI agents). If this row is really an AI, turn it off and add the AI there.');
          if (body.notifyEmail !== undefined || body.notifyKinds !== undefined) tasks.setEmailAlerts(b, {on: body.notifyEmail, kinds: body.notifyKinds});
          if (body.password) {
            // Passwords belong to accounts, which can be used in other workspaces. An existing account's password
            // changes only from that account, with its current password (pnpm reset-password is the owner's way out).
            const email = (tasks.db.prepare('select email from people where id = ?').get(b) as {email: string | null} | undefined)?.email?.toLowerCase();
            if (!email) throw new Invalid('Add an email first, then set a password');
            if (accounts.has(email)) {
              const cur = accounts.hash(email);
              if (!emails.includes(email)) throw new Invalid('Only the account owner can change this password. The server owner can reset it with pnpm reset-password.');
              if (cur && !checkPassword(String(body.currentPassword ?? ''), cur)) throw new Invalid('Your current password is wrong');
            }
            const hash = hashPassword(String(body.password));
            accounts.setHash(email, hash, token);
            syncHash(email, hash);
          }
          tasks.emit({kind: 'people'});
          tasks.event('person.updated', {actor, details: {person: {id: b, changed: Object.keys(body).filter(k => !/password/i.test(k))}}});
          return send(res, 200, team().find(p => p.id === b));
        }
      }
      if (a === 'workspace') {
        if (m === 'GET') { needAdmin(); return send(res, 200, {...ws, forced: loginForced(), google: {clientId: ws.google.clientId, hasSecret: !!ws.google.clientSecret, senderEmail: ws.google.senderEmail ?? null, connected: !!ws.google.refreshToken}}); }
        if (m === 'PUT') {
          needAdmin();
          if (body.requireLogin && !ws.requireLogin) {
            const me = team().find(p => p.id === actor);
            if (!me?.admin || !me.email || !me.hasPassword) throw new Invalid('Before requiring sign in, give yourself an email and a password, and make sure you are an admin, so you can sign back in');
          }
          const patch: Record<string, unknown> = {};
          if (body.requireLogin !== undefined) patch.requireLogin = !!body.requireLogin;
          if (body.roles) patch.roles = body.roles;
          if (body.jobRoles !== undefined) patch.jobRoles = body.jobRoles;
          if (body.domainJoin !== undefined) patch.domainJoin = body.domainJoin;
          if (body.custom) patch.custom = body.custom;
          if (body.features) patch.features = body.features;
          if (body.aiRules !== undefined) patch.aiRules = body.aiRules;
          if (body.drawingRules !== undefined) patch.drawingRules = body.drawingRules;
          if (body.agentBaseRules !== undefined) patch.agentBaseRules = body.agentBaseRules;
          if (body.agentGuide !== undefined) patch.agentGuide = body.agentGuide;
          if (body.signPassword !== undefined) patch.signPassword = body.signPassword;
          if (body.google) patch.google = {...ws.google, clientId: body.google.clientId ?? ws.google.clientId, ...(body.google.clientSecret ? {clientSecret: body.google.clientSecret} : {})};
          try { saveWorkspace(tasks.db, patch); } catch (e) { throw new Invalid(e instanceof Error ? e.message : 'Bad settings'); }
          return send(res, 200, {ok: true});
        }
      }

      if (a === 'sprints') {
        if (!b && m === 'GET') return send(res, 200, tasks.listSprints(q('projectId')).filter(s => canSee(s.projectId)));
        if (!b && m === 'POST') { need(body.projectId, 'sprints'); return send(res, 201, tasks.createSprint(body)); }
        const s = b ? tasks.sprint(b) : null;
        if (s && c === 'burndown' && m === 'GET') { need(s.projectId, 'view'); return send(res, 200, tasks.burndown(s.id)); }
        if (s) need(s.projectId, 'sprints');
        if (s && c === 'rollover' && m === 'POST') return send(res, 200, tasks.rolloverSprint(s.id, actor));
        if (s && !c && m === 'PATCH') return send(res, 200, tasks.updateSprint(s.id, body));
        if (s && !c && m === 'DELETE') { tasks.deleteSprint(s.id); return send(res, 200, {ok: true}); }
      }

      if (a === 'views') {
        if (!b && m === 'GET') { need(q('projectId') ?? '', 'view'); return send(res, 200, tasks.listViews(q('projectId') ?? '', actor)); }
        // Anyone who can see a space may keep their own private views there; shared views need "views".
        const ownView = (cfg: {privateTo?: string} | undefined) => !!actor && cfg?.privateTo === actor;
        if (!b && m === 'POST') { need(body.projectId, ownView(body.config) ? 'view' : 'views'); return send(res, 201, tasks.createView(body)); }
        if (b === 'order' && m === 'PUT') { need(String(body.projectId ?? ''), 'views'); if (areaLocked(tasks.db, 'viewOrder')) needAdmin(); return send(res, 200, tasks.reorderViews(String(body.projectId), (body.ids ?? []).map(String))); }
        if (b) { const v = tasks.view(b); need(v.projectId, ownView(v.config) && (!body.config || ownView(body.config)) ? 'view' : 'views'); }
        // Only the owner can make a view private to themselves; nobody can make it private to someone else.
        if (b && m === 'PATCH') { if (body.config && areaLocked(tasks.db, 'viewSettings') && settingsChanged(tasks.view(b).config, body.config)) needAdmin(); if (body.config?.privateTo && body.config.privateTo !== actor) throw new Invalid('A view can only be made private to yourself'); return send(res, 200, tasks.updateView(b, body)); }
        if (b && m === 'DELETE') { tasks.deleteView(b); return send(res, 200, {ok: true}); }
      }

      if (a === 'calendar.ics' && m === 'GET') {
        if (q('project')) need(q('project')!, 'view');
        res.statusCode = 200;
        res.setHeader('content-type', 'text/calendar; charset=utf-8');
        const feed = calendarFeed(tasks, {person: q('person'), project: q('project'), baseUrl: publicOrigin(req), canSee});
        res.end(feed);
        return;
      }
      if (a === 'plugins') {
        const scope = (body.scope ?? q('scope') ?? 'me') as 'workspace' | 'me';
        // Workspace installs change what everyone sees, so they are for admins; anyone installs for themselves.
        const needScope = () => { if (scope === 'workspace') needAdmin(); };
        if (!b && m === 'GET') return send(res, 200, tasks.plugins(actor, q('q') ?? ''));
        if (b === 'check' && m === 'POST') return send(res, 200, tasks.checkPlugin(body.manifest));
        if (!b && m === 'POST') return send(res, 200, tasks.savePlugin(body.manifest, actor));
        if (b && !c && m === 'GET') return send(res, 200, tasks.pluginInfo(b, actor));
        if (b && !c && m === 'DELETE') return send(res, 200, tasks.deletePlugin(b, actor));
        if (b && c === 'submit' && m === 'POST') return send(res, 200, tasks.submitPlugin(b, actor));
        if (b && c === 'review' && m === 'POST') return send(res, 200, tasks.reviewPlugin(b, !!body.approve, String(body.note ?? ''), actor));
        if (b && c === 'install' && m === 'POST') { needScope(); return send(res, 200, tasks.installPlugin(b, scope, actor)); }
        if (b && c === 'install' && m === 'DELETE') { needScope(); return send(res, 200, tasks.uninstallPlugin(b, scope, actor)); }
        if (b && c === 'install' && m === 'PATCH') { needScope(); return send(res, 200, tasks.setPlugin(b, scope, actor, {enabled: body.enabled, settings: body.settings})); }
      }
      if (a === 'packs') {
        if (b === 'gallery' && m === 'GET') return send(res, 200, tasks.gallery());
        if (b === 'install' && m === 'POST') { if (body.projectId) need(body.projectId, 'settings'); else needAdmin(); return send(res, 200, tasks.installPack(body.pack ?? {gallery: body.gallery}, body.projectId, !!body.withAutomations)); }
        if (b === 'export' && m === 'POST') {
          res.setHeader('content-disposition', `attachment; filename="${String(body.name || 'templates').replace(/[^\w-]+/g, '-')}.tasks-pack.json"`);
          return send(res, 200, tasks.exportPack(body.ids ?? [], body.name ?? '', body.description ?? ''));
        }
      }
      if (a === 'templates') {
        if (!b && m === 'GET') return send(res, 200, tasks.listTemplates(q('kind') as 'item' | 'project' | undefined).filter(t => !t.projectId || !tasks.listProjects().some(p => p.id === t.projectId) || canSee(t.projectId)));
        // Who may change a template: its project's template managers, or admins for workspace-wide ones.
        const manage = (t: {projectId: string | null}) => { if (t.projectId && tasks.listProjects().some(p => p.id === t.projectId)) need(t.projectId, 'templates'); else needAdmin(); };
        if (!b && m === 'POST' && (body.data !== undefined || body.blank)) {
          manage({projectId: body.projectId ?? null});
          return send(res, 201, tasks.createTemplate({kind: body.kind, name: body.name ?? '', data: body.data, projectId: body.projectId ?? null}));
        }
        if (b && !c && m === 'GET') { const t = tasks.getTemplate(b); if (t.projectId && tasks.listProjects().some(p => p.id === t.projectId)) need(t.projectId, 'view'); return send(res, 200, t); }
        if (b && !c && m === 'PATCH') { manage(tasks.getTemplate(b)); return send(res, 200, tasks.updateTemplate(b, {name: body.name, data: body.data})); }
        if (b && c === 'duplicate' && m === 'POST') { manage(tasks.getTemplate(b)); return send(res, 201, tasks.duplicateTemplate(b)); }
        if (!b && m === 'POST') {
          if (body.kind === 'view') { const v = tasks.listViews(String(body.projectId ?? '')).find(x => x.id === body.viewId); if (!v) throw new NotFound('View not found'); need(v.projectId, 'templates'); return send(res, 201, tasks.saveViewTemplate(v.id, body.name ?? '', v.projectId)); }
          if (body.kind === 'project') { need(body.projectId, 'settings'); return send(res, 201, tasks.saveProjectTemplate(body.projectId, body.name ?? '', !!body.includeItems)); }
          need(tasks.findItem(body.itemId).projectId, 'templates');
          return send(res, 201, tasks.saveItemTemplate(body.itemId, body.name ?? ''));
        }
        if (b && c === 'use' && m === 'POST') {
          const t = tasks.listTemplates().find(x => x.id === b);
          if (!t) throw new NotFound('Template not found');
          if (t.projectId && tasks.listProjects().some(p => p.id === t.projectId)) need(t.projectId, 'view');
          if (t.kind === 'project') {
            if (!body.personal) { needAdmin(); return send(res, 201, tasks.createProjectFromTemplate(b, body.name ?? t.name, actor)); }
            if (!actor) throw new Denied('Sign in first');
            const p = tasks.createProjectFromTemplate(b, body.name ?? t.name, actor);
            return send(res, 201, tasks.updateProject(p.id, {settings: {...p.settings, access: personalAccess(actor)}}));
          }
          if (t.kind === 'view') { need(body.projectId, 'views'); return send(res, 201, tasks.useViewTemplate(b, body.projectId)); }
          need(body.projectId, 'create');
          return send(res, 201, tasks.useItemTemplate(b, body.projectId, body.parentId ?? null, actor, {title: body.title, due: body.due || undefined, start: body.start || undefined}));
        }
        if (b && m === 'DELETE') {
          const t = tasks.listTemplates().find(x => x.id === b);
          if (t?.projectId && tasks.listProjects().some(p => p.id === t.projectId)) need(t.projectId, 'templates'); else needAdmin();
          tasks.deleteTemplate(b); return send(res, 200, {ok: true});
        }
      }
      if (a === 'items' && b && c === 'apply-to-children' && m === 'POST') {
        const it = tasks.findItem(b);
        need(it.projectId, 'edit');
        return send(res, 200, tasks.applyToChildren(it.id, body.keys ?? [], actor));
      }

      if (a === 'export' && m === 'GET') {
        needAdmin();
        res.setHeader('content-disposition', `attachment; filename="tasks-export-${new Date().toISOString().slice(0, 10)}.json"`);
        return send(res, 200, exportAll(tasks.db, {skipPrivate: true}));
      }
      if (a === 'import' && m === 'POST') { if (bearer) throw new Denied('Restores are done by an admin in the app, not with a token'); needAdmin(); const r = importAll(tasks.db, body, bdir); migrate(tasks.db); tasks.emit({kind: 'refresh'}); void uploadSnapshot(info.id, r.snapshotBefore, getSettings(bdir)); return send(res, 200, r); }
      if (a === 'backup-settings') {
        if (m === 'GET') return send(res, 200, getSettings(bdir));
        if (m === 'PUT') { needAdmin(); try { return send(res, 200, saveSettings(body, bdir)); } catch (e) { throw new Invalid(e instanceof Error ? e.message : 'Bad settings'); } }
      }
      if (a === 'backups') {
        if (m === 'GET' && !b) return send(res, 200, retention(listSnapshots(bdir), getSettings(bdir)));
        if (m === 'POST' && !b) { needAdmin(); mirrorUploads(tasks.dataDir, bdir); const file = snapshot(tasks.db, 'manual', bdir); const cloud = await uploadSnapshot(info.id, file, getSettings(bdir)); return send(res, 201, {file, cloud, cloudStatus: cloudStatus(info.id)}); }
      }
      if (a === 'cloud-backup' && m === 'GET') { needAdmin(); return send(res, 200, cloudStatus(info.id)); }
      // Rolling back the whole workspace: signed-in admins only, never API tokens or AI agents.
      // A before-restore snapshot is taken first (and sent to the cloud), so every restore can be undone.
      const restoreGuard = () => { if (bearer) throw new Denied('Restores are done by an admin in the app, not with a token'); needAdmin(); };
      const afterRestore = (r: {snapshotBefore: string}) => { migrate(tasks.db); tasks.emit({kind: 'refresh'}); void uploadSnapshot(info.id, r.snapshotBefore, getSettings(bdir)); return r; };
      if (a === 'cloud-backups' && !b && m === 'GET') { needAdmin(); return send(res, 200, await listCloud(info.id, getSettings(bdir))); }
      if (a === 'cloud-backups' && b === 'restore' && m === 'POST') {
        restoreGuard();
        return send(res, 200, afterRestore(await restoreFromCloud(tasks.db, info.id, String(body.key ?? ''), bdir)));
      }
      if (a === 'backups' && b === 'restore' && m === 'POST') {
        restoreGuard();
        const name = String(body.name ?? '');
        if (!snapFromName(name) || /[\\/]/.test(name)) throw new Invalid('Pick a snapshot from the list');
        const file = join(backupDir(bdir), name);
        if (!existsSync(file)) throw new NotFound('Snapshot not found');
        return send(res, 200, afterRestore(restoreSnapshotFile(tasks.db, file, bdir)));
      }

      // My data: everything this person can see plus their layouts, and a merging restore of it.
      if (a === 'me' && b === 'export' && m === 'GET') {
        if (!actor) throw new Denied('Sign in first');
        res.setHeader('content-disposition', `attachment; filename="cadence-my-data-${new Date().toISOString().slice(0, 10)}.json"`);
        return send(res, 200, exportMine(tasks, actor, canSee));
      }
      if (a === 'me' && b === 'import' && m === 'POST') {
        if (!actor || bearer) throw new Denied('Sign in first');
        return send(res, 200, importMine(tasks, actor, body.data, body.what === 'prefs' ? 'prefs' : 'all'));
      }
      // Your own layout: view settings, tab order, project order (see src/customize.ts).
      // Settings registry (server/settingsRegistry.ts): the same list the Settings page search and MCP use.
      if (a === 'settings') {
        const ctx = {tasks, person: actor, admin: !((ws.requireLogin || bearer) && !isAdmin(actor))};
        if (!b && m === 'GET') return send(res, 200, listSettings(ctx, q('q') ?? ''));
        if (b === 'history' && !c && m === 'GET') return send(res, 200, settingsHistory(ctx));
        if (b === 'history' && c && parts[3] === 'undo' && m === 'POST') return send(res, 200, undoSetting(ctx, Number(c)));
        if (b && b !== 'history' && m === 'PUT') return send(res, 200, setSetting(ctx, b, body.value));
      }
      if (a === 'prefs' && m === 'PUT') {
        if (!actor || bearer) throw new Invalid('Pick who you are first');
        tasks.setPref(actor, String(body.key ?? ''), body.value ?? null);
        return send(res, 200, {ok: true});
      }
      if (a === 'people') {
        if (b === 'order' && m === 'PUT') { needAdmin(); return send(res, 200, tasks.reorderPeople((body.ids ?? []).map(String))); }
        if (m === 'GET') return send(res, 200, tasks.listPeople());
        if (m === 'POST') { needAdmin(); return send(res, 201, tasks.createPerson(body)); }
      }

      if (a === 'projects') {
        if (!b && m === 'GET') return send(res, 200, tasks.listProjects().filter(p => canSee(p.id)));
        if (b === 'rollup' && m === 'POST') { needAdmin(); return send(res, 201, tasks.createRollup(String(body.name ?? '').trim() || undefined)); }
        if (!b && m === 'POST') {
          // Anyone signed in can make a personal space (only they see it until they share it); shared spaces are for admins.
          if (body.personal) { if (!actor) throw new Denied('Sign in first'); return send(res, 201, tasks.createProject({...body, settings: {...body.settings, access: personalAccess(actor)}})); }
          needAdmin(); return send(res, 201, tasks.createProject(body));
        }
        // Sub-spaces: the parent's settings permission is enough; the new space starts with the parent's access.
        if (b && c === 'subspaces' && m === 'POST') { need(b, 'settings'); return send(res, 201, tasks.createSubspace(b, {name: String(body.name ?? ''), kind: body.kind, key: body.key})); }
        if (b && c === 'files' && m === 'GET') { need(b, 'view'); return send(res, 200, tasks.projectFiles(b)); }
        if (b && c === 'file-tasks' && m === 'POST') { need(b, 'create'); return send(res, 201, tasks.fileTask(b, actor, {name: String(body.name ?? 'file'), mime: String(body.mime ?? ''), data: String(body.data ?? ''), parentId: body.parentId ?? null, status: body.status})); }
        if (b && !c && m === 'GET') { need(b, 'view'); return send(res, 200, tasks.project(b)); }
        if (b && m === 'PATCH') {
          // Access rules decide who can do anything, so only admins may change them.
          const nextAccess = (body.settings as {access?: Access} | undefined)?.access;
          if (body.settings && JSON.stringify(nextAccess ?? null) !== JSON.stringify(access(tasks.project(b)) ?? null)) {
            const why = (ws.requireLogin || bearer) ? mayChangeAccess(tasks.db, actor, access(tasks.project(b)), nextAccess) : null;
            if (why) throw new Denied(why);
            if (bearer && !isAdmin(actor)) throw new Denied('Tokens cannot change access rules');
          }
          need(b, 'settings');
          if (body.sort !== undefined && areaLocked(tasks.db, 'projectOrder')) needAdmin();
          return send(res, 200, tasks.updateProject(b, body));
        }
        if (b && c === 'export' && m === 'GET') {
          need(b, 'export');
          const out = tasks.exportItems(b, q('format') === 'csv' ? 'csv' : 'json');
          if (typeof out === 'string') { res.statusCode = 200; res.setHeader('content-type', 'text/csv; charset=utf-8'); res.end(out); return; }
          return send(res, 200, out);
        }
        if (b && c === 'import' && m === 'POST') { need(b, 'create'); return send(res, 200, tasks.importItems(b, body.rows, actor)); }
        if (b && m === 'DELETE') { if (access(tasks.project(b))?.private) need(b, 'settings'); else needAdmin(); tasks.deleteProject(b); return send(res, 200, {ok: true}); }
      }

      if (a === 'items') {
        if (!b && m === 'GET') return send(res, 200, tasks.listItems({
          projectId: q('projectId'), assignee: q('assignee'), status: q('status'), text: q('text'),
          dueBefore: q('dueBefore'), open: q('open') === 'true',
        }).filter(i => canSee(i.projectId)));
        if (!b && m === 'POST') {
          need(body.projectId, 'create');
          for (const k of Object.keys(body)) if (!ITEM_FIELDS.has(k) && k !== 'projectId') delete body[k];
          for (const d of (body.deps ?? []) as string[]) need(tasks.item(d).projectId, 'view');
          if (held('createItem', [body, actor])) return send(res, 202, propose(tasks, actor!, 'createItem', [body, actor]));
          return send(res, 201, tasks.createItem(body, actor));
        }
        if (b === 'quick' && m === 'POST') { need(body.projectId, 'create'); if (held('quickAdd', [body, actor])) return send(res, 202, propose(tasks, actor!, 'quickAdd', [body, actor])); return send(res, 201, tasks.quickAdd(body, actor)); }
        const it = b ? tasks.findItem(b) : null;
        if (it) need(it.projectId, 'view');
        if (it && c === 'comments') {
          if (m === 'GET') return send(res, 200, tasks.listComments(it.id));
          if (m === 'POST') { need(it.projectId, 'comment'); if (!actor && !body.author) throw new Invalid('Pick who you are before commenting'); return send(res, 201, tasks.addComment(it.id, actor ?? body.author, body.body ?? '', body.assignee || null)); }
        }
        if (it && !c && m === 'GET') return send(res, 200, it);
        if (it && !c && m === 'PATCH') {
          need(it.projectId, 'edit');
          for (const k of Object.keys(body)) if (!ITEM_FIELDS.has(k)) delete body[k];
          for (const d of (body.deps ?? []) as string[]) need(tasks.item(d).projectId, 'view');
          if (body.parentId) need(tasks.item(body.parentId).projectId, 'view');
          if (body.projectId && body.projectId !== it.projectId) need(body.projectId, 'create');
          if (held('updateItem', [it.id, body, actor])) return send(res, 202, propose(tasks, actor!, 'updateItem', [it.id, body, actor]));
          return send(res, 200, tasks.updateItem(it.id, body, actor, {keep: q('keep') === '1'}));
        }
        if (it && !c && m === 'DELETE') { need(it.projectId, 'delete'); if (held('deleteItem', [it.id, actor])) return send(res, 202, propose(tasks, actor!, 'deleteItem', [it.id, actor])); return send(res, 200, tasks.deleteItem(it.id, actor)); }
      }

      if (a === 'timesheet') {
        // Your own week; admins can see and fill anyone's.
        const person = String((m === 'GET' ? q('person') : body.person) ?? actor ?? '');
        if (ws.requireLogin && person !== actor) needAdmin();
        if (m === 'GET') { const t = tasks.timesheet(person, q('week') ?? ''); return send(res, 200, {...t, rows: t.rows.filter(r => seesItem(r.itemId))}); }
        if (m === 'PUT') { need(tasks.findItem(String(body.itemId ?? '')).projectId, 'edit'); return send(res, 200, tasks.setDayMinutes(person, String(body.itemId), String(body.date ?? ''), Number(body.minutes))); }
      }
      if (a === 'time') {
        // Signed in, you can only log or time your own work.
        const person = ws.requireLogin ? actor : (actor ?? q('person') ?? body.person);
        if (!b && m === 'GET') return send(res, 200, tasks.listTime({itemId: q('itemId'), person: q('person')}).filter(t => seesItem(t.itemId)));
        if (!b && m === 'POST') { need(tasks.findItem(body.itemId).projectId, 'edit'); return send(res, 201, tasks.logTime({...body, person: ws.requireLogin ? actor : body.person ?? person})); }
        if (b === 'totals' && m === 'GET') { const iid = q('itemId') ?? ''; need(tasks.item(iid).projectId, 'view'); return send(res, 200, tasks.timeTotals(iid)[iid] ?? 0); }
        if (b === 'running' && m === 'GET') return send(res, 200, person ? tasks.runningTimer(person) : null);
        if (b === 'start' && m === 'POST') { need(tasks.findItem(body.itemId).projectId, 'edit'); return send(res, 201, tasks.startTimer(body.itemId, ws.requireLogin ? actor! : body.person ?? person, body.kind === 'review' ? 'review' : 'work')); }
        if (b === 'stop' && m === 'POST') return send(res, 200, tasks.stopTimer(ws.requireLogin ? actor! : body.person ?? person, body.note));
        if (b && m === 'PATCH') {
          const e = tasks.timeEntry(b);
          if (e.person !== actor) { need(tasks.item(e.itemId).projectId, 'edit'); needAdmin(); }
          const patch = Object.fromEntries(['start', 'end', 'minutes', 'note'].filter(k => body[k] !== undefined).map(k => [k, body[k]]));
          return send(res, 200, tasks.updateTime(b, patch));
        }
        if (b && m === 'DELETE') {
          const e = tasks.timeEntry(b);
          if (e.person !== actor) { need(tasks.item(e.itemId).projectId, 'edit'); needAdmin(); }
          tasks.deleteTime(b); return send(res, 200, {ok: true});
        }
      }

      if (a === 'notifications') {
        const person = ws.requireLogin ? actor : q('person') ?? actor;
        if (!person) throw new Invalid('person is required');
        if (!b && m === 'GET') return send(res, 200, tasks.listNotifications(person, q('unread') === 'true'));
        if (b === 'read' && m === 'POST') { tasks.markRead(person, body.ids); return send(res, 200, {ok: true}); }
      }

      // Phone and desktop notifications: this device's subscription, which kinds, quiet hours, a test.
      if (a === 'push') {
        if (bearer) throw new Denied('Device notifications belong to people, not tokens');
        const own = account ? emails : actor && personEmail(actor) ? accounts.group(personEmail(actor)!) : [];
        if (!own.length) throw new Invalid('Add an email to your person on the Team page to get notifications on your devices');
        if (!b && m === 'GET') return send(res, 200, {key: accounts.vapid().publicKey, prefs: accounts.notifyPrefs(own), devices: accounts.subs(own).length});
        if (b === 'subscribe' && m === 'POST') {
          const sb = (body.subscription ?? {}) as {endpoint?: unknown; keys?: {p256dh?: unknown; auth?: unknown}};
          const sub = {endpoint: String(sb.endpoint ?? ''), p256dh: String(sb.keys?.p256dh ?? ''), auth: String(sb.keys?.auth ?? '')};
          const key = Buffer.from(sub.p256dh, 'base64url');
          if (!push.isPushService(sub.endpoint) || key.length !== 65 || key[0] !== 4 || Buffer.from(sub.auth, 'base64url').length !== 16) throw new Invalid('That is not a browser push subscription');
          if (body.replaces) for (const e of own) accounts.unsubscribe(String(body.replaces), e);
          accounts.subscribe(own[0], sub);
          return send(res, 200, {devices: accounts.subs(own).length});
        }
        if (b === 'subscribe' && m === 'DELETE') { for (const e of own) accounts.unsubscribe(q('endpoint') ?? '', e); return send(res, 200, {devices: accounts.subs(own).length}); }
        if (b === 'prefs' && m === 'PUT') {
          const hm = (v: unknown) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
          const tz = String(body.tz ?? 'UTC');
          try { new Intl.DateTimeFormat('en', {timeZone: tz}); } catch { throw new Invalid('Unknown time zone'); }
          const quiet = body.quiet as {from?: unknown; to?: unknown} | null;
          const p: NotifyPrefs = {tz, off: Array.isArray(body.off) ? NOTIFY_KINDS.map(k => k.kind as string).filter(k => (body.off as unknown[]).includes(k)) : [],
            quiet: quiet && hm(quiet.from) && hm(quiet.to) ? {from: quiet.from as string, to: quiet.to as string} : null,
            pausedUntil: typeof body.pausedUntil === 'string' && !isNaN(Date.parse(body.pausedUntil)) ? new Date(body.pausedUntil).toISOString() : null};
          accounts.setNotifyPrefs(own[0], p);
          return send(res, 200, p);
        }
        if (b === 'test' && m === 'POST') return send(res, 200, {sent: await pushTo(own, {title: 'Cadence', body: 'Notifications work on this device.', url: `/?ws=${info.id}#/inbox`})});
      }

      if (a === 'activity') {
        if (!b && m === 'GET') return send(res, 200, tasks.listActivity({itemId: q('itemId'), projectId: q('projectId'), limit: num(q('limit'), 100, 500), before: q('before') ? num(q('before'), 0, Number.MAX_SAFE_INTEGER) : undefined}).filter(x => canSee(x.projectId)));
        if (b && c === 'revert' && m === 'POST') {
          const act = tasks.listActivity({before: Number(b) + 1, limit: 1})[0];
          if (!act || act.id !== Number(b)) throw new NotFound('Change not found');
          need(act.projectId, act.kind === 'delete' ? 'delete' : 'edit');
          return send(res, 200, tasks.revert(Number(b), actor));
        }
      }

      // ---- Planning: estimates, replan with approval, forecast ----
      if (a === 'plan') {
        const pid = q('projectId') ?? body.projectId;
        if (pid) need(pid, 'view');
        if (b === 'estimates' && m === 'GET') return send(res, 200, tasks.estimateMissing(pid).filter(e => canSee(tasks.item(e.itemId).projectId)));
        if (b === 'estimates' && m === 'POST') {
          let n = 0;
          for (const e of (body.estimates ?? []) as {itemId: string; hours: number}[]) { need(tasks.item(e.itemId).projectId, 'edit'); tasks.updateItem(e.itemId, {estimate: Number(e.hours)}, actor); n++; }
          return send(res, 200, {applied: n});
        }
        if (b === 'replan' && m === 'GET') {
          const r = tasks.replan({projectId: pid, reassign: q('reassign') === 'true'});
          return send(res, 200, {...r, changes: r.changes.filter(c => canSee(tasks.item(c.itemId).projectId))});
        }
        if (b === 'apply' && m === 'POST') {
          const changes = (body.changes ?? []) as {itemId: string}[];
          for (const c of changes) need(tasks.item(c.itemId).projectId, 'edit');
          let n = 0;
          for (const p of new Set(changes.map(c => tasks.item(c.itemId).projectId))) n += tasks.applyPlan(p, changes.filter(c => tasks.item(c.itemId).projectId === p) as never, actor).applied;
          return send(res, 200, {applied: n});
        }
        if (b === 'forecast' && m === 'GET') { if (!pid) needAdmin(); return send(res, 200, tasks.forecast({projectId: pid, months: num(q('months'), 6, 24)})); }
        if (b === 'people' && m === 'GET') return send(res, 200, planningPeople(tasks));
        if (b === 'people' && c && m === 'PATCH') {
          needAdmin();
          const map: Record<string, string> = {weeklyHours: 'weekly_hours', skill: 'skill', rate: 'rate', start: 'start_date', end: 'end_date', plannedHire: 'planned_hire'};
          for (const [k, col] of Object.entries(map)) if (body[k] !== undefined) tasks.db.prepare(`update people set ${col} = ? where id = ?`).run(k === 'plannedHire' ? (body[k] ? 1 : 0) : k === 'weeklyHours' || k === 'rate' ? Math.max(0, Number(body[k]) || 0) : (String(body[k] ?? '').slice(0, 60) || null), c);
          tasks.emit({kind: 'people'});
          tasks.event('person.updated', {actor, details: {person: {id: c, changed: Object.keys(body)}}});
          return send(res, 200, planningPeople(tasks).find(p => p.id === c));
        }
      }

      if (a === 'reports' && b === 'flow' && m === 'GET') { need(q('projectId') ?? '', 'view'); return send(res, 200, tasks.flow(q('projectId')!, num(q('days'), 30, 180))); }
      // Email to task: point a Gmail filter, Zapier, Make or a mail service at this with a token.
      if (a === 'inbound' && b === 'email' && m === 'POST') {
        if (!bearer) return send(res, 401, {error: 'Use an API token (Team page) for inbound email'});
        need(body.projectId, 'create');
        return send(res, 201, tasks.fromEmail(body, actor));
      }

      // ---- Webhooks: a space's endpoints (scope = space id) or the workspace's (scope = workspace), their deliveries, and inbound actions ----
      // Inbound webhook: anyone holding the board's secret link can start a run; the JSON body is the run's input.
      if (a === 'hooks' && b?.startsWith('wb_') && m === 'POST') {
        const bd = boardByKey(tasks, b);
        if (!bd) throw new NotFound('Unknown webhook link');
        const r = tasks.runBoard(bd.id, bd.createdBy, {trigger: 'webhook', input: body});
        return send(res, 202, {run: r.id, state: r.state, steps: r.steps.length});
      }
      if (a === 'hooks') {
        // Inbound: POST /api/hooks/in/<action> runs an MCP tool as the token's person, with the JSON body as its arguments.
        if (b === 'in' && m === 'POST') {
          if (!bearer) return send(res, 401, {error: 'Send Authorization: Bearer <API token> (Team page). A token in the URL is not accepted here.'});
          const {tools} = buildMcp(guarded(tasks, bearer), bearer);
          const tool = tools.get(c === 'trigger' ? 'trigger_automation' : c ?? '');
          if (!tool) return send(res, 404, {error: `Unknown action "${c ?? ''}"`, actions: ['trigger', ...tools.keys()].sort()});
          // trigger: the whole body is what webhook actions pass on, unless data is given.
          const parsed = z.object(tool.shape).safeParse(c === 'trigger' ? {...body, data: body.data ?? body} : body);
          if (!parsed.success) return send(res, 400, {error: 'Bad input for this action', problems: parsed.error.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`),
            fields: Object.entries(tool.shape).map(([name, f]) => ({name, required: !(f as z.ZodType).isOptional(), description: (f as z.ZodType).description ?? ''}))});
          try { return send(res, 200, (await tool.fn(parsed.data)) ?? {ok: true}); }
          catch (e) {
            if (e instanceof Forbidden) return send(res, 403, {error: e.message});
            if (e instanceof Invalid || e instanceof NotFound || e instanceof Denied) throw e;
            return send(res, 400, {error: e instanceof Error ? e.message : 'Failed'});
          }
        }
        const scope = String(q('scope') ?? body.scope ?? '');
        if (scope === 'workspace') needAdmin(); else need(scope, 'settings');
        if (!b && m === 'GET') return send(res, 200, {...tasks.webhooks(scope), deliveries: tasks.hookDeliveries(scope)});
        if (!b && m === 'PUT') return send(res, 200, tasks.setWebhooks(scope, {webhooks: body.webhooks, dueSoonDays: body.dueSoonDays}));
        if (b === 'test' && m === 'POST') return send(res, 200, tasks.testWebhook(scope, String(body.id ?? ''), actor));
        if (b === 'deliveries' && m === 'GET') return send(res, 200, tasks.hookDeliveries(scope, q('hook'), num(q('limit'), 50, 200)));
      }

      // ---- Sync for CRMs and other systems ----
      if (a === 'changes' && m === 'GET') {
        const r = tasks.listChanges(q('since') ?? '1970-01-01', q('projectId'));
        return send(res, 200, {...r, items: r.items.filter(i => canSee(i.projectId)), deleted: r.deleted.filter(d => { try { return canSee(d.projectId); } catch { return false; } })});
      }
      if (a === 'external' && b && c && m === 'PUT') {
        need(body.projectId, 'create'); need(body.projectId, 'edit');
        for (const k of Object.keys(body)) if (!ITEM_FIELDS.has(k) && !['projectId', 'url', 'title'].includes(k)) delete body[k];
        return send(res, 200, tasks.upsertExternal({...body, source: b, externalId: decodeURIComponent(c)}, actor));
      }

      // ---- Approvals and signatures ----
      // ---- Approvals queue: everything waiting on you, in one list (approvalqueue.ts) ----
      if (a === 'approvals' && b === 'queue' && m === 'GET') {
        if (!actor) throw new Invalid('Pick who you are first');
        const kind = q('kind'), risk = q('risk');
        if (kind && !QUEUE_KINDS.includes(kind as QueueKind)) throw new Invalid('kind must be change, claim, work or signature');
        if (risk && !['low', 'medium', 'high'].includes(risk)) throw new Invalid('risk must be low, medium or high');
        const all = q('all') === '1' && (isAdmin(actor) || !ws.requireLogin);
        return send(res, 200, tasks.approvalQueue(actor, {all, kind: kind as QueueKind | undefined, agent: q('agent'), risk: risk as Risk | undefined, projectId: q('project')}).filter(e => !e.projectId || canSee(e.projectId)));
      }
      if (a === 'approvals' && b === 'recent' && m === 'GET') {
        if (!actor) throw new Invalid('Pick who you are first');
        return send(res, 200, tasks.recentDecisions(actor, q('all') === '1' && (isAdmin(actor) || !ws.requireLogin)));
      }
      if (a === 'approvals' && b === 'decide-many' && m === 'POST') {
        if (!actor) throw new Invalid('Pick who you are first');
        if (bearer) throw new Denied('A person decides in the app, or through decide_approvals');
        return send(res, 200, tasks.decideApprovals(actor, body.entries, !!body.approve, body.note ? String(body.note).slice(0, 2000) : '', pid => caps(actor, pid, !!bearer).has('edit')));
      }
      if (a === 'approvals') {
        if (!b && m === 'GET') {
          const list = tasks.listApprovals({itemId: q('itemId'), approver: q('mine') ? actor ?? '' : undefined, pending: q('pending') === 'true'});
          return send(res, 200, list.filter(x => seesItem(x.itemId)));
        }
        if (!b && m === 'POST') { const it = tasks.findItem(body.itemId); need(it.projectId, 'edit'); return send(res, 201, tasks.requestApproval(it.id, actor, body.approvers ?? [], body.meaning ?? 'approved', body.note ?? '')); }
        if (b === 'needs' && m === 'GET') return send(res, 200, actor ? tasks.signNeeds(actor) : {mode: 'never', password: false, until: null});
        // Sign several at once (the Approvals page): {ids, decision, comment?, password?}. Tokens cannot sign.
        if (b === 'sign-many' && m === 'POST') {
          if (!actor || bearer) throw new Denied('Sign approvals in the app');
          const ids = (Array.isArray(body.ids) ? body.ids.map(String) : []).filter((id: string) => { const ap = tasks.listApprovals({}).find(x => x.id === id); return ap && seesItem(ap.itemId); });
          return send(res, 200, tasks.signApprovals(ids, actor, body.decision, String(body.comment ?? ''), body.password || undefined));
        }
        if (b && c === 'sign' && m === 'POST') {
          if (!actor) throw new Invalid('Pick who you are (or sign in) to sign');
          const ap = tasks.listApprovals({}).find(x => x.id === b);
          if (!ap) throw new NotFound('Approval not found');
          need(tasks.item(ap.itemId).projectId, 'view');
          return send(res, 200, tasks.signApproval(b, actor, body.decision, String(body.comment ?? ''), body.password || undefined));
        }
      }
      if (a === 'items' && b && c === 'approval-state' && m === 'GET') { const it = tasks.findItem(b); need(it.projectId, 'view'); return send(res, 200, tasks.approvalState(it.id)); }

      // ---- AI agents owned by people, and the changes they propose ----
      if (a === 'agents') {
        if (!actor) throw new Invalid('Pick who you are first');
        if (!b && m === 'GET') return send(res, 200, q('all') === '1' && (isAdmin(actor) || !ws.requireLogin) ? listAgents(tasks) : listAgents(tasks).filter(x => x.owner === actor));
        if (bearer) throw new Denied('Manage agents in the app or with the MCP tools, not with a key');
        tasks.publicBase = publicUrl() ?? publicOrigin(req);
        // One call: the agent, its role and freedom, and how to connect it (a key address, or an invite for an AI with its own email).
        if (!b && m === 'POST') return send(res, 201, onboardAgent(tasks, actor, body, publicUrl() ?? publicOrigin(req)));
        if (b && !c && m === 'PATCH') return send(res, 200, saveAgentSettings(tasks, b, body, actor));
        if (b && !c && m === 'DELETE') return send(res, 200, removeAgent(tasks, b, actor));
        if (b && c === 'pause' && m === 'POST') return send(res, 200, pauseAgent(tasks, b, body.paused !== false, actor));
        if (b && c === 'token' && m === 'POST') {
          const tk = newAgentKey(tasks, b, actor);
          const mcpUrl = links(tasks, publicUrl() ?? publicOrigin(req)).mcp(tk.token), a = listAgents(tasks).find(x => x.id === b)!;
          return send(res, 201, {...tk, mcpUrl, steps: stepsFor(a.settings.provider, a.name, {kind: 'key-url', mcpUrl, token: tk.token})});
        }
      }
      if (a === 'routines') {
        if (!b && m === 'GET') return send(res, 200, tasks.listRoutines().filter(i => canSee(i.projectId)));
        // POST /routines/act {ids: [...], action}: one or many routines at once (a whole SOP).
        if (b === 'act' && m === 'POST') {
          const ids = (Array.isArray(body.ids) ? body.ids : []) as string[], action = String(body.action);
          if (!ids.length) throw new Invalid('Pick at least one routine');
          for (const iid of ids) need(tasks.findItem(iid).projectId, 'edit');
          const opts = {to: body.to ? String(body.to) : undefined, on: Array.isArray(body.on) ? (body.on as string[]) : undefined};
          for (const d of opts.on ?? []) need(tasks.findItem(d).projectId, 'view');
          if (held('routine', [ids[0], action, actor, opts])) return send(res, 202, ids.map(iid => propose(tasks, actor!, 'routine', [iid, action, actor, opts])));
          const out: unknown[] = [], errors: string[] = [];
          for (const iid of ids) { try { out.push(tasks.routine(iid, action as 'skip', actor, opts)); } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); } }
          return send(res, 200, {items: out, errors});
        }
      }
      // Parked work: archived ideas and rejected items, and items snoozed until a date.
      if (a === 'parked' && !b && m === 'GET') return send(res, 200, tasks.listParked().filter(i => canSee(i.projectId)));
      if (a === 'park' && b && m === 'POST') {
        const it = tasks.findItem(b);
        need(it.projectId, 'edit');
        const action = String(body.action);
        const op = action === 'archive' ? 'archiveItem' : action === 'restore' ? 'restoreItem' : action === 'snooze' ? 'snoozeItem' : null;
        if (!op) throw new Invalid('Action must be archive, restore or snooze');
        const args = op === 'archiveItem' ? [it.id, {reason: body.reason, kind: body.kind}, actor] : op === 'snoozeItem' ? [it.id, (body.until as string) ?? null, actor] : [it.id, actor];
        if (held(op, args)) return send(res, 202, propose(tasks, actor!, op, args));
        return send(res, 200, (tasks[op] as (...x: unknown[]) => unknown)(...args));
      }
      // ---- Day planner: your own day (top 3, brain dump, time boxes) ----
      if (a === 'day') {
        const person = ws.requireLogin || bearer ? actor : (actor ?? q('person') ?? null);
        if (!person) throw new Invalid('Pick who you are first');
        // Repeats: daily things with streaks, kept across days (server/repeats.ts).
        if (b === 'repeats') {
          const d = parts[3];
          const seeOk = (id: unknown) => { if (id && !seesItem(tasks.findItem(String(id)).id)) throw new NotFound('Task not found'); };
          const go = (op: string, args: unknown[], fn: () => unknown, code = 200) => held(op, args) ? send(res, 202, propose(tasks, actor!, op, args)) : send(res, code, fn());
          if (!c && m === 'GET') return send(res, 200, tasks.listRepeats(person, q('date') ?? undefined));
          if (!c && m === 'POST') { seeOk(body.itemId); const i = {text: body.text, itemId: body.itemId, days: body.days, untilDone: body.untilDone}; return go('addRepeat', [person, i], () => tasks.addRepeat(person, i), 201); }
          if (c === 'order' && m === 'PUT') { const ids = (Array.isArray(body.ids) ? body.ids : []).map(String); return go('reorderRepeats', [person, ids], () => tasks.reorderRepeats(person, ids)); }
          if (c && d === 'check' && m === 'POST') { const date = body.date ? String(body.date) : undefined, done = typeof body.done === 'boolean' ? body.done : undefined; return go('checkRepeat', [person, c, date, done], () => tasks.checkRepeat(person, c, date, done)); }
          if (c && !d && m === 'PATCH') { seeOk(body.itemId); const pt = {text: body.text, days: body.days, untilDone: body.untilDone, itemId: body.itemId, finished: body.finished}; return go('updateRepeat', [person, c, pt], () => tasks.updateRepeat(person, c, pt)); }
          if (c && !d && m === 'DELETE') return go('removeRepeat', [person, c], () => tasks.removeRepeat(person, c));
        }
        const date = b ?? tasks.today();
        // ?tz= is where the person is now: a day not saved yet takes it (saved first for Plan and Fit).
        const hint = q('tz');
        if (b && !c && m === 'GET') return send(res, 200, tasks.dayPlan(person, date, hint));
        if (b && (c === 'auto' || c === 'fit') && m === 'POST' && hint && !tasks.dayPlan(person, date).updated) tasks.updateDayPlan(person, date, {tz: tasks.dayPlan(person, date, hint).tz});
        if (b && !c && m === 'PUT') {
          const patch = Object.fromEntries(['top', 'dump', 'blocks', 'actual', 'dayStart', 'dayEnd', 'slot', 'tz', 'remindAll', 'labels'].filter(k => body[k] !== undefined).map(k => [k, body[k]]));
          for (const e of [...(patch.top ?? []), ...(patch.dump ?? []), ...(patch.blocks ?? [])] as {itemId?: string}[]) if (e.itemId && !seesItem(tasks.findItem(e.itemId).id)) throw new NotFound('Task not found');
          if (held('updateDayPlan', [person, date, patch])) return send(res, 202, propose(tasks, actor!, 'updateDayPlan', [person, date, patch]));
          return send(res, 200, tasks.updateDayPlan(person, date, patch));
        }
        // Check a line off (or back on) everywhere it shows on the day, and its task.
        if (b && c === 'check' && m === 'POST') {
          const id = String(body.id ?? ''), done = typeof body.done === 'boolean' ? body.done : undefined;
          if (!id) throw new Invalid('Send the id of the line to check off');
          const t = dayEntryTask(tasks, person, date, id);
          if (t) need(tasks.item(t).projectId, 'edit');
          if (held('checkDayEntry', [person, date, id, done, actor])) return send(res, 202, propose(tasks, actor!, 'checkDayEntry', [person, date, id, done, actor]));
          return send(res, 200, tasks.checkDayEntry(person, date, id, done, actor));
        }
        // Fit the boxes to time logged with timers, up to a moment (now) or the whole day.
        if (b && c === 'fit' && m === 'POST') {
          const opts = {upTo: body.upTo ? String(body.upTo) : null, offsetMinutes: typeof body.offsetMinutes === 'number' ? body.offsetMinutes : undefined};
          if (held('fitDayToLogged', [person, date, opts])) return send(res, 202, propose(tasks, actor!, 'fitDayToLogged', [person, date, opts]));
          return send(res, 200, tasks.fitDayToLogged(person, date, opts));
        }
        if (b && c === 'auto' && m === 'POST') {
          const opts = {from: body.from ? String(body.from) : undefined, offsetMinutes: typeof body.offsetMinutes === 'number' ? body.offsetMinutes : undefined, include: Array.isArray(body.include) ? body.include : undefined};
          if (held('autoSchedule', [person, date, opts])) return send(res, 202, propose(tasks, actor!, 'autoSchedule', [person, date, opts]));
          return send(res, 200, tasks.autoSchedule(person, date, opts));
        }
      }
      // ---- Whiteboards: design and run workflows (boards.ts) ----
      if (a === 'boards') {
        type B = ReturnType<Tasks['board']>;
        const seesB = (bd: B) => !bd.projectId || canSee(bd.projectId);
        const editsB = (bd: B) => bd.projectId ? caps(actor, bd.projectId, !!bearer).has('edit') : (!ws.requireLogin && !bearer) || bd.createdBy === actor || isAdmin(actor);
        const out = (bd: B) => editsB(bd) ? {...bd, hookUrl: `${publicOrigin(req)}/api/hooks/${bd.hookKey}?ws=${info.id}`} : {...bd, hookKey: undefined};
        const one = (ref: string) => { const bd = tasks.board(ref); if (!seesB(bd)) throw new NotFound('No such whiteboard'); return bd; };
        const edit = (ref: string) => { const bd = one(ref); if (!editsB(bd)) throw new Denied('You cannot change this whiteboard'); return bd; };
        const pick = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
        const BOARD_KEYS = ['name', 'description', 'projectId', 'sop', 'folder', 'nodes', 'edges', 'webhooks', 'addNodes', 'updateNodes', 'removeNodes', 'addEdges', 'removeEdges', 'rotateKey'];
        const runOf = (rid: string) => { const r = tasks.boardRun(rid); one(r.boardId); return r; };
        if (!b && m === 'GET') return send(res, 200, tasks.listBoards({projectId: q('projectId'), sop: q('sop'), itemId: q('itemId') ? tasks.findItem(q('itemId')!).id : undefined}).filter(seesB).map(out));
        if (b === 'conventions' && m === 'GET') return send(res, 200, tasks.boardConventions());
        // Ask for a change on a board: a task (person or AI) linked to the board, and a sticky note on it.
        if (b && c === 'request' && m === 'POST') {
          const bd = one(b), pid = body.projectId ?? bd.projectId;
          if (pid) need(pid, 'create');
          const args = [bd.id, String(body.text ?? ''), actor, {node: body.node ?? null, worker: body.worker, assignees: Array.isArray(body.assignees) ? body.assignees : undefined, projectId: body.projectId}] as const;
          if (held('requestBoardChange', [...args])) return send(res, 202, propose(tasks, actor!, 'requestBoardChange', [...args]));
          return send(res, 201, tasks.requestBoardChange(...args));
        }
        // Bring in a board made with Claude Whiteboards: {elements, name?, projectId?}.
        if (b === 'import' && m === 'POST') {
          if (body.projectId) need(body.projectId, 'edit');
          const input = {elements: body.elements, name: body.name ? String(body.name) : undefined, projectId: body.projectId ?? null};
          if (held('importBoard', [input, actor])) return send(res, 202, propose(tasks, actor!, 'importBoard', [input, actor]));
          const r = tasks.importBoard(input, actor);
          return send(res, 201, {...r, board: out(r.board)});
        }
        // One board per SOP for every routine (existing SOP boards are kept).
        if (b === 'by-sop' && m === 'POST') {
          if (held('boardsBySop', [{actor, aiDraw: !!body.aiDraw}])) return send(res, 202, propose(tasks, actor!, 'boardsBySop', [{actor, aiDraw: !!body.aiDraw}]));
          const r = tasks.boardsBySop({actor, aiDraw: !!body.aiDraw, canSee: pid => canSee(pid) && caps(actor, pid, !!bearer).has('edit')});
          return send(res, 201, {made: r.made.map(out), kept: r.kept.filter(seesB).map(out), drawTasks: r.drawTasks});
        }
        if (!b && m === 'POST') {
          if (body.projectId) need(body.projectId, 'edit');
          const input = pick(body, BOARD_KEYS);
          if (held('createBoard', [input, actor])) return send(res, 202, propose(tasks, actor!, 'createBoard', [input, actor]));
          return send(res, 201, out(tasks.createBoard(input, actor)));
        }
        if (b === 'from-items' && m === 'POST') {
          if (body.projectId) need(body.projectId, 'edit');
          const qy = pick(body, ['name', 'projectId', 'tag', 'parentId', 'itemIds', 'routines']);
          // An SOP already has its board: open that one instead of making another.
          const code = typeof body.tag === 'string' && /^sop-/i.test(body.tag) ? body.tag.toUpperCase() : null;
          const have = code ? tasks.listBoards({sop: code}).find(seesB) : undefined;
          if (have && !body.fresh) return send(res, 200, out(have));
          if (held('boardFromItems', [qy, actor])) return send(res, 202, propose(tasks, actor!, 'boardFromItems', [qy, actor]));
          return send(res, 201, out(tasks.boardFromItems(qy, actor, canSee)));
        }
        if (b === 'runs' && c && !parts[3] && m === 'GET') return send(res, 200, runOf(c));
        if (b === 'runs' && c && parts[3] === 'act' && m === 'POST') {
          const r = runOf(c); edit(r.boardId);
          if (held('boardRunAction', [c, body.action, body.node])) return send(res, 202, propose(tasks, actor!, 'boardRunAction', [c, body.action, body.node]));
          return send(res, 200, tasks.boardRunAction(c, body.action, body.node));
        }
        if (b && !c && m === 'GET') return send(res, 200, out(one(b)));
        if (b && !c && m === 'PATCH') {
          const bd = edit(b);
          if (body.projectId) need(body.projectId, 'edit');
          const patch = pick(body, BOARD_KEYS);
          if (held('updateBoard', [bd.id, patch, actor])) return send(res, 202, propose(tasks, actor!, 'updateBoard', [bd.id, patch, actor]));
          return send(res, 200, out(tasks.updateBoard(bd.id, patch, actor)));
        }
        if (b && !c && m === 'DELETE') {
          const bd = edit(b);
          if (bd.projectId) need(bd.projectId, 'delete');
          if (held('deleteBoard', [bd.id])) return send(res, 202, propose(tasks, actor!, 'deleteBoard', [bd.id]));
          return send(res, 200, tasks.deleteBoard(bd.id));
        }
        if (b && c === 'to-tasks' && m === 'POST') {
          const bd = edit(b), pid = (body.projectId as string) ?? bd.projectId;
          if (pid) need(pid, 'create');
          const opts = pick(body, ['projectId', 'parentId']);
          if (held('boardToTasks', [bd.id, actor, opts])) return send(res, 202, propose(tasks, actor!, 'boardToTasks', [bd.id, actor, opts]));
          const r = tasks.boardToTasks(bd.id, actor, opts);
          return send(res, 200, {...r, board: out(r.board)});
        }
        if (b && c === 'run' && m === 'POST') {
          const bd = one(b);
          if (bd.projectId) need(bd.projectId, 'create');
          const opts = {trigger: 'manual', input: body.input, title: body.title ? String(body.title) : undefined};
          if (held('runBoard', [bd.id, actor, opts])) return send(res, 202, propose(tasks, actor!, 'runBoard', [bd.id, actor, opts]));
          return send(res, 201, tasks.runBoard(bd.id, actor, opts));
        }
        if (b && c === 'runs' && m === 'GET') return send(res, 200, tasks.listBoardRuns(one(b).id, num(q('limit'), 20, 200)));
      }
      if (a === 'sops') {
        if (!b && m === 'GET') return send(res, 200, listSopLinks(tasks));
        if (!b && m === 'PUT') { needAdmin(); return send(res, 200, setSopLinks(tasks, body.links as {code: string; url: string}[])); }
      }
      if (a === 'proposals') {
        if (!actor) throw new Invalid('Pick who you are first');
        if (!b && m === 'GET') {
          const all = q('all') === '1' && (isAdmin(actor) || !ws.requireLogin);
          const agentQ = q('agent');
          if (agentQ && !all && !agentsOf(tasks, actor).some(x => x.id === agentQ) && agentQ !== actor) throw new Denied('Not your agent');
          return send(res, 200, listProposals(tasks, {owner: all || agentQ ? undefined : actor, agent: agentQ, state: q('state'), itemId: q('item')}));
        }
        if (b && !c && m === 'GET') { const p0 = getProposal(tasks, b); if (p0.owner !== actor && p0.agent !== actor) needAdmin(); return send(res, 200, p0); }
        if (b && c === 'decide' && m === 'POST') {
          if (bearer) throw new Denied('A person decides proposals in the app');
          const p0 = getProposal(tasks, b);
          if (p0.itemId) need(tasks.item(p0.itemId).projectId, 'edit');
          return send(res, 200, decideProposal(tasks, b, actor, !!body.approve, {note: body.note ? String(body.note) : undefined, doer: body.doer ? String(body.doer) : undefined}));
        }
      }
      // ---- Human and AI work: claims, reviews, work log, files ----
      if (a === 'ai') {
        if (b === 'queue' && m === 'GET') {
          const owner = q('owner'), mineIds = owner ? new Set(agentsOf(tasks, owner).map(x => x.id)) : null;
          return send(res, 200, tasks.aiQueue(q('agent') ?? null, q('projectId')).filter(x => canSee(x.item.projectId))
            .filter(x => !mineIds || (x.review?.agent && mineIds.has(x.review.agent)) || x.item.assignees.some(a => mineIds.has(a))));
        }
        const it = body.itemId ? tasks.findItem(body.itemId) : null;
        if (it) need(it.projectId, b === 'log' || b === 'cleanup' ? 'comment' : 'edit');
        if (b === 'claim' && m === 'POST') return send(res, 200, tasks.claimTask(it!.id, actor ?? '', body.note ?? '', body.session ?? null));
        if (b === 'decide' && m === 'POST') return send(res, 200, tasks.decideClaim(it!.id, actor, !!body.accept, body.note ?? ''));
        if (b === 'submit' && m === 'POST') {
          const out = tasks.submitWork(it!.id, actor ?? '', String(body.report ?? ''), String(body.missed ?? ''), {session: body.session, artifacts: body.artifacts});
          return send(res, 200, Array.isArray(body.followUps) && body.followUps.length ? {...out, followUps: suggestFollowUps(tasks, actor ?? '', it!.id, body.followUps)} : out);
        }
        // decision: approve, changes, redo or discard. The older {approve: true|false} still works.
        if (b === 'review' && m === 'POST') return send(res, 200, tasks.reviewWork(it!.id, actor, body.decision ?? !!body.approve, String(body.comment ?? ''), {keep: !!body.keep}));
        if (b === 'move' && m === 'POST') return send(res, 200, tasks.moveWork(it!.id, actor, body.to, String(body.comment ?? '')));
        if (b === 'cleanup' && m === 'POST') return send(res, 200, tasks.confirmCleanup(it!.id, actor, String(body.artifact ?? ''), String(body.note ?? '')));
        if (b === 'log' && m === 'POST') return send(res, 201, tasks.logWork(it!.id, actor, body.kind ?? 'note', String(body.text ?? ''), body.url ?? null, {session: body.session, artifact: body.artifact}));
      }
      if (a === 'items' && b && c === 'log' && m === 'GET') { const it = tasks.findItem(b); need(it.projectId, 'view'); return send(res, 200, tasks.workLog(it.id)); }
      if (a === 'items' && b && c === 'artifacts' && m === 'GET') { const it = tasks.findItem(b); need(it.projectId, 'view'); return send(res, 200, tasks.workArtifacts(it.id)); }
      if (a === 'items' && b && c === 'feedback' && m === 'GET') { const it = tasks.findItem(b); need(it.projectId, 'view'); return send(res, 200, tasks.workFeedback(it.id)); }
      if (a === 'items' && b && c === 'files') {
        const it = tasks.findItem(b); need(it.projectId, m === 'GET' ? 'view' : 'comment');
        if (m === 'GET') return send(res, 200, tasks.itemFiles(it.id));
        if (m === 'POST') return send(res, 201, tasks.attachFile(it.id, actor, String(body.name ?? 'file'), String(body.mime ?? ''), String(body.data ?? '')));
      }
      // Cover headers: space-<spaceId>, mywork-<personId>, everything-<personId>; JPEG only, kept in <data>/covers.
      if (a === 'covers') {
        const name = String(b ?? body.name ?? '');
        if (!/^(space|mywork|everything)-[\w-]{1,40}$/.test(name)) throw new Invalid('Unknown header');
        const file = join(tasks.dataDir, 'covers', `${name}.jpg`);
        if (m === 'GET') {
          if (!existsSync(file)) throw new NotFound('No header picture');
          res.statusCode = 200; res.setHeader('content-type', 'image/jpeg'); res.setHeader('x-content-type-options', 'nosniff');
          res.setHeader('cache-control', 'private, max-age=31536000, immutable');
          res.end(readFileSync(file)); return;
        }
        const [kind, owner] = [name.split('-')[0], name.slice(name.indexOf('-') + 1)];
        if (kind === 'space') need(owner, 'settings');
        else if (owner !== actor) throw new Denied('You can only change your own headers');
        if (m === 'POST') {
          const bytes = decodeImage(body.data, ['jpeg'], 1_500_000);
          mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, bytes);
          return send(res, 200, {ok: true});
        }
        if (m === 'DELETE') { rmSync(file, {force: true}); return send(res, 200, {ok: true}); }
      }
      if (a === 'files' && b && m === 'GET') {
        const f = readFile(tasks, b);
        if (!f) throw new NotFound('File not found');
        need(tasks.item(f.itemId).projectId, 'view');
        res.statusCode = 200;
        res.setHeader('content-type', f.mime);
        res.setHeader('x-content-type-options', 'nosniff');
        // Locked down, except PDFs: Chrome's PDF viewer needs to run inside the frame.
        if (f.mime !== 'application/pdf') res.setHeader('content-security-policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
        const ascii = f.name.replace(/[^ -~]/g, '_').replace(/"/g, '');
        res.setHeader('content-disposition', `${f.mime.startsWith('image/') || f.mime === 'application/pdf' ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
        res.end(f.data);
        return;
      }

      if (a === 'comments' && b && m === 'PATCH') {
        need(tasks.item(tasks.comment(b).itemId).projectId, 'comment');
        return send(res, 200, tasks.resolveComment(b, actor, !!body.resolved));
      }
      if (a === 'assigned-comments' && m === 'GET') {
        const person = ws.requireLogin ? actor : q('person') ?? actor;
        if (!person) throw new Invalid('person is required');
        return send(res, 200, tasks.assignedComments(person).filter(c => canSee(c.item.projectId)));
      }
      if (a === 'my-work' && m === 'GET') {
        const person = ws.requireLogin ? actor : q('person') ?? actor;
        if (!person) throw new Invalid('person is required');
        const w = tasks.myWork(person);
        return send(res, 200, Object.fromEntries(Object.entries(w).map(([k, list]) => [k, list.filter(i => canSee(i.projectId))])));
      }

      return send(res, 404, {error: `No route ${m} ${url.pathname}`});
    } catch (e) {
      if (e instanceof Denied) return send(res, 403, {error: e.message});
      if (e instanceof NotFound) return send(res, 404, {error: e.message});
      if (e instanceof Invalid) return send(res, 400, {error: e.message});
      console.error(e);
      return send(res, 500, {error: 'Something went wrong on the server. Details are in the server log.'});
    }
  };
}
