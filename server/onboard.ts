// Adding an AI, the one way (Add an AI on the AI agents settings, REST POST /api/agents, MCP add_agent): one call makes
// the agent (its own identity, owned by the person adding it), applies its role, spaces and freedom, and returns how to
// connect it: an MCP address with a key, or an invite link for an AI with its own email.
import type {Tasks} from './service.ts';
import {Invalid} from './errors.ts';
import {addAgent, saveAgentSettings, type AgentSettings} from './agents.ts';
import {createToken} from './tokens.ts';
import {createInvite} from './invites.ts';
import {getWorkspace} from './auth.ts';
import {publicUrl} from './signin.ts';
import {PROVIDERS, provider, providerSteps, type Step} from '../src/aiProviders.ts';

export type OnboardInput = {name?: unknown; provider?: unknown; instructions?: unknown; spaces?: unknown; writePolicy?: unknown; workTypes?: unknown; email?: unknown};
export type Connection = {kind: 'key-url'; mcpUrl: string; token: string} | {kind: 'email-login'; inviteUrl: string; email: string};

/** Links in answers: where the MCP endpoint and the app are. */
export const links = (tasks: Tasks, base: string | null) => {
  const b = base ?? tasks.publicBase ?? publicUrl() ?? '';
  return {mcp: (token: string) => `${b}/mcp?ws=${tasks.workspaceId}&key=${token}`, invite: (secret: string) => `${b}/?ws=${tasks.workspaceId}#/invite/${secret}`};
};

export function onboardAgent(tasks: Tasks, actor: string, input: OnboardInput, base: string | null) {
  const name = String(input.name ?? '').trim();
  if (!name) throw new Invalid('Give the AI a name, like "Sam\'s Claude"');
  if (name.length > 80) throw new Invalid('Names are up to 80 characters');
  const pid = String(input.provider ?? 'claude');
  if (!PROVIDERS.some(p => p.id === pid)) throw new Invalid(`provider must be one of: ${PROVIDERS.map(p => p.id).join(', ')}`);
  const email = String(input.email ?? '').trim().toLowerCase();
  if (pid === 'email') {
    if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email)) throw new Invalid('Enter the AI\'s email address');
    if (tasks.db.prepare('select 1 from people where lower(email) = ?').get(email)) throw new Invalid('Someone on the team already has that email');
  }
  const patch: Partial<AgentSettings> = {};
  if (input.instructions !== undefined) patch.instructions = String(input.instructions);
  if (input.spaces !== undefined) patch.spaces = input.spaces as string[] | null;
  if (input.writePolicy !== undefined) patch.writePolicy = input.writePolicy as AgentSettings['writePolicy'];
  if (input.workTypes !== undefined) patch.workTypes = input.workTypes as AgentSettings['workTypes'];
  const a = addAgent(tasks, actor, {name, provider: pid as AgentSettings['provider']});
  let connection: Connection;
  try {
    saveAgentSettings(tasks, a.id, patch, actor);
    const l = links(tasks, base);
    if (pid === 'email') {
      tasks.db.prepare('update people set email = ? where id = ?').run(email, a.id);
      const ws = getWorkspace(tasks.db), roles = ws.roles.map(r => r.id);
      const own = (tasks.db.prepare('select role from people where id = ?').get(actor) as {role?: string} | undefined)?.role;
      const role = own && own !== 'admin' && roles.includes(own) ? own : roles.includes('editor') ? 'editor' : roles.find(r => r !== 'admin') ?? 'editor';
      const {secret} = createInvite(tasks.db, {email, name, role, agent: true}, actor, roles);
      connection = {kind: 'email-login', inviteUrl: l.invite(secret), email};
    } else {
      const tk = createToken(tasks.db, a.id, 'Connector');
      connection = {kind: 'key-url', mcpUrl: l.mcp(tk.token), token: tk.token};
    }
  } catch (e) {
    // Nothing half made: the new agent goes away if its settings or connection fail.
    tasks.db.prepare('delete from tokens where person = ?').run(a.id);
    tasks.db.prepare('delete from people where id = ?').run(a.id);
    tasks.emit({kind: 'people'});
    throw e;
  }
  return {agent: {id: a.id, name, provider: pid}, connection, steps: stepsFor(pid, name, connection), provider: provider(pid)};
}

export function stepsFor(pid: string, name: string, c: Connection): Step[] {
  return providerSteps(pid, c.kind === 'key-url' ? {name, mcpUrl: c.mcpUrl} : {name, inviteUrl: c.inviteUrl, email: c.email});
}
