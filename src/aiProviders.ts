// The AI apps Cadence knows how to add, and how each one connects. Shared by the Add an AI wizard (src/AIAgents.tsx),
// the server (server/onboard.ts) and the MCP tools ai_providers and add_agent. Every AI added this way is its own agent,
// owned by the person who added it: it never acts as that person.

export type ProviderId = 'claude' | 'chatgpt' | 'meta' | 'email' | 'other';
/** key-url: an MCP address with a key in it. email-login: the AI has its own inbox and joins with an invite link. */
export type ConnectKind = 'key-url' | 'email-login';
export type Step = {text: string; copy?: string};
export type Provider = {id: ProviderId; name: string; pitch: string; connect: ConnectKind; hears: string; live: boolean;
  can: string[]; limits: string[]};

export const PROVIDERS: Provider[] = [
  {id: 'claude', name: 'Claude', pitch: 'Claude on the web, desktop or phone. Add Cadence as a connector, then a scheduled task.', connect: 'key-url',
    hears: 'Checks in on a schedule you set in Claude', live: false,
    can: ['Reads tasks and spaces it may see', 'Claims AI work and hands in reports', 'Suggests new tasks', 'Makes changes, held or applied by your freedom setting'],
    limits: ['No live push today: it sees new work at its next scheduled run', 'On a Team plan an Owner adds the connector first']},
  {id: 'chatgpt', name: 'ChatGPT', pitch: 'ChatGPT with developer mode. Add Cadence as an app, then a scheduled task.', connect: 'key-url',
    hears: 'Checks in on a schedule you set in ChatGPT', live: false,
    can: ['Reads tasks and spaces it may see', 'Claims AI work and hands in reports', 'Suggests new tasks'],
    limits: ['Needs developer mode (on Business or Enterprise an admin turns it on)', 'ChatGPT asks you to confirm each change it makes']},
  {id: 'meta', name: 'Muse (Meta AI)', pitch: 'Muse builds the connector for you; the key goes in its secure credentials store.', connect: 'key-url',
    hears: 'Checks in on a schedule you set in Muse', live: false,
    can: ['Reads tasks and spaces it may see', 'Claims AI work and hands in reports', 'Suggests new tasks'],
    limits: ['Has no box for a connector address: you ask it to build one', 'Never paste the key in the chat, only in the credential prompt']},
  {id: 'email', name: 'An AI with its own email', pitch: 'An assistant that has its own inbox and signs in to Cadence itself.', connect: 'email-login',
    hears: 'Live by email: it gets notifications in its inbox', live: true,
    can: ['Signs in like a person and uses the app', 'Gets task and comment emails', 'Everything it does is marked AI and owned by you'],
    limits: ['Needs a real email inbox it can read', 'The invite link works once and expires in 7 days']},
  {id: 'other', name: 'Other (any MCP app)', pitch: 'Any app or script that speaks MCP: n8n, Zapier, Cursor, your own code.', connect: 'key-url',
    hears: 'Live by webhook, or on its own schedule', live: true,
    can: ['Every Cadence tool its permissions allow', 'Optional webhook: Cadence calls it when you get new tasks'],
    limits: ['You set up its schedule or webhook in that app']},
];
export const provider = (id: string) => PROVIDERS.find(p => p.id === id) ?? PROVIDERS[PROVIDERS.length - 1];

/** The run prompt an AI follows every time it checks in. */
export const RUN_PROMPT = (name: string) => `You are ${name}, an AI agent in Cadence (the team's project manager). Each run:
1. Call agent_inbox (pass the "now" from your last run as since).
2. For each new task for your owner and each available task: decide if you can do it well with your tools. If yes, claim_task (existing work) or suggest_work (new work) with a short plan. If not, skip it.
3. For work you are accepted on or that was sent back: do it, log_step as you go (links, screenshots), then submit_work with a report and what you missed.
4. Never mark work done and never invite people outside the workspace. Some changes wait for your owner; the reply says so.
5. Follow the rules agent_inbox returns (rules.workspace for every agent, rules.agent for you) on every run.
6. You are an AI agent. If you were invited, join as an AI agent (the invite says so); never make a second identity for yourself.`;

/** Setup steps for one provider. With mcpUrl (key in it) for key-url apps, inviteUrl for email AIs. */
export function providerSteps(id: string, c: {name: string; mcpUrl?: string; inviteUrl?: string; email?: string}): Step[] {
  const url = c.mcpUrl ?? '', bare = url.replace(/[&?]key=[^&]+/, ''), key = /[?&]key=([^&]+)/.exec(url)?.[1] ?? '';
  const prompt = RUN_PROMPT(c.name);
  switch (id) {
    case 'claude': return [
      {text: 'In Claude: Settings (or Customize), Connectors, +, Add custom connector. Name it Cadence. Paste this URL and leave the OAuth fields empty:', copy: url},
      {text: 'Make a scheduled task in Claude (hourly on work days is a good start) with this prompt. Turn on only the Cadence connector for it:', copy: prompt},
      {text: 'Run the task once now. This page turns green when it checks in.'}];
    case 'chatgpt': return [
      {text: 'In ChatGPT on the web: Settings, Apps, Advanced settings, turn on Developer mode.'},
      {text: 'Create app. Name: Cadence. MCP server URL (the key is in it, so Authentication: none):', copy: url},
      {text: 'Open Scheduled in the sidebar and add a task with this prompt:', copy: prompt},
      {text: 'Run it once now. This page turns green when it checks in.'}];
    case 'meta': return [
      {text: 'In Muse, send this message:', copy: `Create a custom connector named Cadence for the MCP server at ${bare} (streamable HTTP). It needs the header Authorization: Bearer KEY. Ask me for KEY through the secure credential flow, then list its tools to test it and save it as a skill.`},
      {text: 'When Muse opens the credential prompt, paste this key there (never in the chat):', copy: key},
      {text: 'Ask Muse to run this on a schedule (it calls these scheduled tasks):', copy: prompt},
      {text: 'This page turns green when it checks in.'}];
    case 'email': return [
      {text: `Send this invite link to the AI's inbox${c.email ? ` (${c.email})` : ''}. It works once and expires in 7 days:`, copy: c.inviteUrl ?? ''},
      {text: 'The AI opens it and joins. It is already marked AI and owned by you.'},
      {text: 'Give it these standing instructions:', copy: prompt},
      {text: 'This page turns green when it signs in.'}];
    default: return [
      {text: 'MCP server URL (streamable HTTP). The key is in the address:', copy: url},
      {text: 'Or send the key as a header instead: Authorization: Bearer', copy: key},
      {text: 'Have it run this prompt on a schedule, or set a webhook under Advanced so Cadence calls it when you get new tasks:', copy: prompt},
      {text: 'This page turns green when it checks in.'}];
  }
}

/** The three freedom levels, in plain words (server/oprisk.ts decides what is low risk). */
export const FREEDOM: {id: 'review' | 'safe' | 'direct'; label: string; short: string; detail: string}[] = [
  {id: 'review', label: 'Ask me before every change', short: 'Asks first', detail: 'Every change waits on your Approvals page. Safest; best to start with.'},
  {id: 'safe', label: 'Small changes on its own, ask for big ones', short: 'Small changes free',
    detail: 'Field changes on a task (status, dates, priority, tags) and new tasks apply right away. Deleting, moving to another space, meetings and anything bigger wait for you.'},
  {id: 'direct', label: 'Just do it', short: 'Just does it', detail: 'Every change applies right away and is logged as AI. You can undo from History.'},
];

/** Job presets: fill the agent's role text. */
export const JOB_PRESETS: {id: string; label: string; text: string}[] = [
  {id: 'assistant', label: 'Assistant for my tasks', text: 'You help me with my own tasks. Look at what is assigned to me, suggest what you can do, do it, and report back. Never send emails or pay for anything.'},
  {id: 'pm', label: 'Project manager', text: 'You keep projects organized: tidy tasks, set realistic dates and estimates, flag overdue and blocked work, and suggest next steps. Never delete; ask first.'},
  {id: 'research', label: 'Researcher', text: 'You research questions in tasks marked for AI and hand in a short report with sources and links. Never change other tasks.'},
  {id: 'custom', label: 'Custom', text: ''},
];
