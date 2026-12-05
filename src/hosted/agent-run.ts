/**
 * The hosted cancel agent's run logic: one AgentRun (agent-types.ts) moved forward by short calls from the API, because a Vercel
 * function call is limited in time (STEP_MS below). Each step connects to the run's cloud browser (Kernel or Browserbase, see kernel.ts agentBrowser), runs the same guarded look / click / choose / wait / finish
 * loop as runApiAgent (src/agent/api-agent.ts, actions.ts, gate.ts) for a while, saves the conversation in the run and disconnects.
 * A click that is not plain navigation, or a choice (radio button, checkbox, dropdown option), pauses the run ('awaiting_approval');
 * the tester's answer is applied by the next step. The agent's prompt carries the service's hint from cancel-pages.json (cancelNote).
 */
import { randomUUID } from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import type { Page } from 'playwright';
import * as act from '../agent/actions.js';
import { genericSystem, TOOLS } from '../agent/api-agent.js';
import { usageCost } from '../pricing.js';
import { BrowserBusy, type Connected } from './browserbase.js';
import { cancelNote } from './cancel-pages.js';
import { AGENT_ALL, AGENT_RUNS_GLOBAL_PER_DAY_DEFAULT, AgentLimit, AgentLimitAll, END_STATES, type AgentKit, type AgentRun, type Pending, type RunView } from './agent-types.js';

/**
 * A run older than this is ended as failed when it is next read (any call, GET included) or when a start finds no free browser.
 * Browserbase ends its session at SESSION_SECONDS = 20 min. Kernel has no lifetime limit while a client (CDP or live view) is connected,
 * only the KERNEL_IDLE_SECONDS = 5 min standby delete, so this is the only time limit there; the page also stops a run on its own just before it.
 */
export const RUN_MAX_MS = 18 * 60_000;
/** Model turns per run, over all steps. */
export const MAX_TURNS = 30;
/** How long the `wait` tool pauses: short, so a step still fits in one function call. */
const WAIT_MS = 10_000;
/**
 * One step must end inside the function limit (api/agent.ts maxDuration 120 in vercel.json). Worst case: connect 15 s, a model turn
 * started just before STEP_MS (10 s), the model call 2 x 20 s, then an action (wait 10 s + page listing: quiet page 5 s, 1.5 s,
 * snapshot 8 s), so about 95 s. The step lock is as long as the function limit, so a retried call cannot start a second step meanwhile.
 */
export const STEP_MS = 10_000, STEP_LOCK_MS = 120_000;
const MODEL_CALL = { timeout: 20_000, maxRetries: 1 }, PAGE_TIMEOUT_MS = 5_000;

const TOO_LONG = 'This took too long, so the agent stopped.';
const ERRORED = 'The agent stopped because of an error. Nothing more was clicked.';
const NO_MORE = 'The account owner said no earlier. Do not click or choose anything more. Call `finish` now.';
// Same tools as runApiAgent; only the wait text follows the shorter pause used here.
const HOSTED_TOOLS = TOOLS.map((t) => (t.name === 'wait' ? { ...t, description: (t.description ?? '').replace('20 seconds', `${WAIT_MS / 1000} seconds`) } : t));
const LIVE = new Set(['login', 'running', 'awaiting_approval']);

const clip = (s: string, n: number) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** How a click or a choice reads in the tester's steps, e.g. `"Too expensive" in "Reason"`. */
const what = (name: unknown, option: unknown) => option ? `"${clip(String(option), 80)}" in "${clip(String(name ?? ''), 80)}"` : `"${clip(String(name ?? ''), 80)}"`;

export function view(r: AgentRun): RunView {
  return { id: r.id, status: r.status, steps: r.steps, liveUrl: LIVE.has(r.status) ? r.liveUrl : null, pending: r.status === 'awaiting_approval' ? r.pending : null, message: r.message };
}

/** Only a public https page; anything else (a typo, localhost, an IP, an internal name) becomes a web search for the cancel page. */
function startUrlFor(raw: string | null, service: string): string {
  try {
    const u = new URL(raw ?? ''), h = u.hostname.toLowerCase();
    if (u.protocol === 'https:' && !u.username && !u.password && !u.port && h.includes('.') && !h.startsWith('[') && !/^[\d.]+$/.test(h)
      && !/(^|\.)(localhost|local|internal|intranet|lan|home|corp)$/.test(h)
      && !/(^|\.)(nip\.io|sslip\.io|xip\.io|traefik\.me|localtest\.me|lvh\.me)$/.test(h)) return u.toString();
  } catch { /* not a URL */ }
  return 'https://www.google.com/search?q=' + encodeURIComponent(`cancel ${service} subscription`);
}

/** End a run: the browser is released (it may already be gone) and the conversation and connect URL are dropped. */
async function end(kit: AgentKit, r: AgentRun, patch: Partial<AgentRun>, now: number): Promise<RunView> {
  await kit.browser.release(r.bbId).catch(() => {});
  const done = { ...patch, messages: '', connectUrl: '', pending: null, decision: null, lockUntil: 0, updatedAt: now };
  await kit.runs.update(r.id, done);
  return view({ ...r, ...done });
}

/** Ends the run as failed when it is too old; null when it is still in time (or already ended). */
async function expired(kit: AgentKit, r: AgentRun, now: number): Promise<RunView | null> {
  if (END_STATES.has(r.status) || now - r.createdAt <= RUN_MAX_MS) return null;
  return end(kit, r, { status: 'failed', message: TOO_LONG }, now);
}

/** For GET: the run's view, after ending it as failed if it is too old (so its browser is released). */
export const expireIfOld = async (kit: AgentKit, r: AgentRun, now: number): Promise<RunView> => (await expired(kit, r, now)) ?? view(r);


/**
 * Opens a browser. When that fails (all browsers taken, or another error, since Kernel does not document what its concurrency
 * limit answers), runs past RUN_MAX_MS that never ended (a tab left open on the login or approval screen) are ended, which
 * releases their browsers, and the browser is asked for once more. Without such runs the first error goes to the caller.
 */
async function openBrowser(kit: AgentKit, now: number) {
  try { return await kit.browser.create(); } catch (e) {
    const stale = await kit.runs.listLiveOlderThan(now - RUN_MAX_MS).catch(() => [] as AgentRun[]);
    if (!stale.length) throw e;
    await Promise.all(stale.map((r) => expired(kit, r, now).catch(() => null)));
    try { return await kit.browser.create(); } catch (e2) { throw e2 instanceof BrowserBusy ? e2 : e; }
  }
}

export async function startRun(kit: AgentKit, uid: string, input: { service: string; url: string | null }, now: number): Promise<RunView> {
  const service = String(input.service ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60).trim();
  if (!service) throw new Error('service');
  const day = dayOf(now);
  if (!(await kit.runs.takeDay(uid, day, kit.perDay))) throw new AgentLimit('daily agent limit');
  // One count for everybody: a ceiling on what many accounts together can spend on the model and the browsers in a day.
  const giveBack = async () => { await kit.runs.giveDay(uid, day).catch(() => {}); await kit.runs.giveDay(AGENT_ALL, day).catch(() => {}); };
  if (!(await kit.runs.takeDay(AGENT_ALL, day, kit.perDayAll ?? AGENT_RUNS_GLOBAL_PER_DAY_DEFAULT))) { await kit.runs.giveDay(uid, day).catch(() => {}); throw new AgentLimitAll('daily agent limit for everyone'); }
  const startUrl = startUrlFor(input.url, service);
  let b;
  try { b = await openBrowser(kit, now); } catch (e) { await giveBack(); throw e; }   // BrowserBusy goes to the caller
  try {
    const c = await kit.browser.connect(b.connectUrl);
    try { await c.page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => {}); } finally { await c.disconnect().catch(() => {}); }
    const run: AgentRun = {
      id: randomUUID(), uid, service, startUrl, bbId: b.id, connectUrl: b.connectUrl, liveUrl: b.liveUrl, status: 'login',
      steps: [`Opened ${new URL(startUrl).hostname}`], messages: '', pending: null, decision: null, turns: 0, costUsd: 0,
      createdAt: now, updatedAt: now, lockUntil: 0, day, message: null, declined: false,
    };
    await kit.runs.create(run);
    return view(run);
  } catch (e) {
    await kit.browser.release(b.id).catch(() => {});   // no run was stored: nobody else would ever close this browser
    await giveBack();
    throw e;
  }
}

/** The tester says they are logged in: the agent may start. */
export async function goRun(kit: AgentKit, run: AgentRun, now: number): Promise<RunView> {
  const ex = await expired(kit, run, now); if (ex) return ex;
  if (run.status !== 'login') return view(run);
  if (!(await kit.runs.updateLive(run.id, { status: 'running', updatedAt: now }))) return latest(kit, run);   // stopped meanwhile
  return view({ ...run, status: 'running' });
}

export async function decideRun(kit: AgentKit, run: AgentRun, approve: boolean, now: number): Promise<RunView> {
  const ex = await expired(kit, run, now); if (ex) return ex;
  if (run.status !== 'awaiting_approval' || !run.pending) return view(run);
  // A "no" ends the run at once: the browser is closed and the model gets no more turns.
  if (approve !== true) {
    const steps = [...run.steps]; addStep({ steps } as AgentRun, `Did not ${run.pending.kind === 'choose' ? 'choose' : 'click'} ${what(run.pending.name, run.pending.option)} (you said no)`);
    return end(kit, run, { status: 'declined', declined: true, steps, message: null }, now);
  }
  const patch = { status: 'running' as const, decision: true, updatedAt: now };
  if (!(await kit.runs.updateLive(run.id, patch))) return latest(kit, run);   // stopped meanwhile
  return view({ ...run, ...patch });
}

async function latest(kit: AgentKit, run: AgentRun): Promise<RunView> { return view((await kit.runs.get(run.id)) ?? { ...run, status: 'stopped' }); }

export async function stopRun(kit: AgentKit, run: AgentRun, now: number): Promise<RunView> {
  const ex = await expired(kit, run, now); if (ex) return ex;
  if (END_STATES.has(run.status)) return view(run);
  return end(kit, run, { status: 'stopped', message: 'You stopped the agent.' }, now);
}

/** Runs the agent for about budgetMs (at least one action). The caller holds the step lock; it is given back here. */
export async function stepRun(kit: AgentKit, run: AgentRun, now: number, budgetMs = STEP_MS): Promise<RunView> {
  const ex = await expired(kit, run, now); if (ex) return ex;
  if (run.status !== 'running' && !(run.status === 'awaiting_approval' && run.decision !== null)) {
    await kit.runs.update(run.id, { lockUntil: 0 });
    return view(run);
  }
  const r: AgentRun = { ...run, steps: [...run.steps], status: 'running' };
  let conn: Connected | null = null;
  try {
    conn = await kit.browser.connect(r.connectUrl);
    conn.page.setDefaultTimeout(PAGE_TIMEOUT_MS);   // caps the wait for a quiet page (Playwright's default is 30 s; busy pages never go quiet)
    await drive(kit, r, conn.page, budgetMs);
  } catch (e) {
    // Playwright's connect errors can quote the connect URL, which carries the browser provider's token (Kernel cdp_ws_url / Browserbase connect URL): never log or show it.
    const text = (e instanceof Error ? e.message : String(e)).split(r.connectUrl || '\u0000').join('[connect url]').replace(/wss?:\/\/\S+/g, '[url]');
    console.error('[agent] step failed', r.id, text.slice(0, 300));
    Object.assign(r, { status: 'failed', message: ERRORED });
  } finally {
    await conn?.disconnect().catch(() => {});
  }
  const keep = { status: r.status, steps: r.steps, turns: r.turns, costUsd: r.costUsd, message: r.message, declined: r.declined === true, lockUntil: 0, updatedAt: now };
  const ending = END_STATES.has(r.status);
  const patch = ending ? { ...keep, messages: '', connectUrl: '', pending: null, decision: null } : { ...keep, messages: r.messages, pending: r.pending, decision: r.decision };
  // Stop may have been pressed while this step ran: then the stored end state wins, and the conversation it emptied is not written back.
  if (!(await kit.runs.updateLive(r.id, patch))) { await kit.runs.update(r.id, { lockUntil: 0 }); return latest(kit, r); }
  if (ending) await kit.browser.release(r.bbId).catch(() => {});
  return view({ ...r, ...patch });
}

/** The tool loop of runApiAgent, resumable: mutates r (status, steps, messages, pending, ...). */
async function drive(kit: AgentKit, r: AgentRun, page: Page, budgetMs: number): Promise<void> {
  const t0 = Date.now();
  const gone = async () => { const c = await kit.runs.get(r.id); return !c || END_STATES.has(c.status); };
  const messages: Anthropic.MessageParam[] = r.messages ? JSON.parse(r.messages) : [{ role: 'user', content: 'Begin.' }];
  const fail = (message: string) => { r.status = 'failed'; r.message = message; };
  const system = `${genericSystem(r.service, cancelNote(r.service))}
The account owner has normally logged in already in the window before you start. If the page still asks for a login or a code (a LOGIN PAGE note, a password field, an e-mail or code form), call wait, even when its heading or button speaks of cancelling.`;
  let acted = false;
  try {
    // A paused click: its tool_use is the last message and has no result yet. Running it again applies the tester's answer.
    const last = messages.at(-1);
    if (last?.role === 'assistant') {
      if (await gone()) return;
      const o = await runCalls(kit, r, page, last.content);
      r.pending = o.pause; r.decision = null;
      if (o.pause) { r.status = 'awaiting_approval'; return; }
      if (o.finished !== null) return done(r, o.finished);
      messages.push({ role: 'user', content: o.results });
      acted = true;
    }
    for (;;) {
      if (r.turns >= MAX_TURNS) return fail('The agent took too many steps without finishing, so it stopped. Nothing more was clicked.');
      if (acted && Date.now() - t0 >= budgetMs) return;
      const res = await kit.client.messages.create({
        model: kit.model, max_tokens: 4096,
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        tools: HOSTED_TOOLS,
        tool_choice: { type: 'auto', disable_parallel_tool_use: true },   // one action per turn: clicks are sequential
        output_config: { effort: 'low' },
        messages,
      }, MODEL_CALL);
      r.turns++; acted = true;
      const c = usageCost(kit.model, res.usage);
      r.costUsd = c == null || r.costUsd == null ? null : r.costUsd + c;
      if (res.stop_reason === 'refusal') return fail('The AI model would not do this, so the agent stopped. Nothing more was clicked.');
      if (res.stop_reason === 'max_tokens') return fail(ERRORED);
      messages.push({ role: 'assistant', content: res.content });   // thinking blocks go back unchanged
      if (!res.content.some((b) => b.type === 'tool_use')) return fail('The agent stopped without finishing. Nothing more was clicked.');
      if (await gone()) return;   // the tester pressed Stop while the model was thinking
      const o = await runCalls(kit, r, page, res.content);
      if (o.pause) { r.pending = o.pause; r.decision = null; r.status = 'awaiting_approval'; return; }
      if (o.finished !== null) return done(r, o.finished);
      messages.push({ role: 'user', content: o.results });
    }
  } finally {
    r.messages = JSON.stringify(messages);
  }
}

function done(r: AgentRun, why: string) {
  r.status = r.declined ? 'declined' : 'finished';
  r.message = null;
  addStep(r, `Done: ${clip(why, 120) || 'no more steps'}`);
}

function addStep(r: AgentRun, line: string) {
  if (r.steps.at(-1) === line) return;   // e.g. several waits in a row read as one line
  r.steps.push(line);
  if (r.steps.length > 20) r.steps.splice(0, r.steps.length - 20);
}

/** Runs the tool calls of one assistant message. pause: the click or choice that needs the tester's answer (nothing was clicked or chosen). */
async function runCalls(kit: AgentKit, r: AgentRun, page: Page, content: Anthropic.MessageParam['content']): Promise<{ pause: Pending | null; finished: string | null; results: Anthropic.ToolResultBlockParam[] }> {
  const calls = (typeof content === 'string' ? [] : content).filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
  const st: { pause: Pending | null } = { pause: null };
  let finished: string | null = null;
  const ctx: act.ActionCtx = {
    // actions.ts turns a thrown error into a "no", so a pause is noted here and returned as false; runCalls then drops the tool result.
    askOwner: async (q) => {
      const kind = q.kind === 'choose' ? 'choose' : undefined, option = kind ? q.option ?? '' : undefined;
      if (r.pending && r.decision !== null && r.pending.name === q.name && r.pending.page === q.page && r.pending.kind === kind && r.pending.option === option) {
        const yes = r.decision;
        r.pending = null; r.decision = null;
        if (!yes) r.declined = true;
        // Use the answer up in the store before clicking: if this step dies after the click, a retried step asks again instead of reusing the yes.
        await kit.runs.update(r.id, { pending: null, decision: null, declined: r.declined === true });
        return yes;
      }
      // kind and option only on a choice: Firestore does not store undefined fields.
      st.pause = { name: q.name, why: clip(q.why, 200), page: q.page, ...(kind ? { kind, option: option ?? '' } : {}) };
      return false;
    },
    log: (e) => {
      const name = what(e.name, e.option), choice = 'option' in e;
      if (e.kind === 'look') { const at = `Looked at ${e.page}`; if (r.steps.filter((s) => s.startsWith('Looked at ')).at(-1) !== at) addStep(r, at); }
      else if (e.kind === 'click') addStep(r, `Clicked ${name}`);
      else if (e.kind === 'choose') addStep(r, `Chose ${name}`);
      else if (e.kind === 'wait') addStep(r, 'Waiting for you to log in');
      else if (e.kind === 'refused' && !st.pause) addStep(r, e.why === 'login page' ? 'Waiting for you to log in'
        : choice ? `Did not choose ${name} (${e.why === 'the owner did not allow this choice' ? 'you said no' : 'not found or not possible'})`
        : `Did not click ${name} (${e.why === 'the owner did not allow this click' ? 'you said no' : 'not found or not clickable'})`);
    },
  };
  const results: Anthropic.ToolResultBlockParam[] = [];
  for (const call of calls) {   // one call per turn (disable_parallel_tool_use)
    const input = (call.input ?? {}) as { name?: unknown; option?: unknown; why?: unknown };
    const why = typeof input.why === 'string' ? input.why : '';
    try {
      let out: string;
      if (call.name === 'look') out = await act.look(page, ctx);
      else if (call.name === 'choose') {
        const option = typeof input.option === 'string' ? input.option : '';
        if (typeof input.name !== 'string' || !input.name) out = 'choose needs a name.';
        else if (r.declined) { out = NO_MORE; addStep(r, `Did not choose ${what(input.name, option)} (you said no earlier)`); }
        else out = await act.choose(page, input.name, option, why, ctx);
        if (st.pause) return { pause: st.pause, finished, results };
      }
      else if (call.name === 'click') {
        if (typeof input.name !== 'string' || !input.name) out = 'click needs a name.';
        else if (r.declined) { out = NO_MORE; addStep(r, `Did not click "${clip(input.name, 80)}" (you said no earlier)`); }
        else out = await act.click(page, input.name, why, ctx);
        if (st.pause) return { pause: st.pause, finished, results };
      } else if (call.name === 'wait') out = await act.wait(page, why, ctx, WAIT_MS);
      else if (call.name === 'finish') { out = act.finish(page, why, ctx); finished = why; }
      else out = `Unknown tool ${call.name}.`;
      results.push({ type: 'tool_result', tool_use_id: call.id, content: out });
    } catch (e) {
      results.push({ type: 'tool_result', tool_use_id: call.id, is_error: true, content: e instanceof Error ? e.message.split('\n')[0]! : String(e) });
    }
  }
  return { pause: null, finished, results };
}
