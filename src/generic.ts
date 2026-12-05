/**
 * "Any service" cancellation run (second half of the subscription skill, supervised).
 * The server opens a visible Chrome window on the service's cancel page; an agent launched by the Claude session driving the
 * demo clicks through it using src/agent/browser-tool.ts. There is no known "last page" for an arbitrary site, so the safety is:
 *   - the agent cannot type, so it can never enter credentials or payment details: the OWNER logs in themselves in the window;
 *   - every click that is not plainly navigation (gate.ts, default-deny) waits here for the owner's explicit Allow on the
 *     dashboard. "Cancel subscription", "Confirm", "Finish"... are never clicked without it.
 * Nothing is verified automatically: at the end the owner checks the service and marks the subscription cancelled themselves.
 */
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { genericSystem, runApiAgent } from './agent/api-agent.js';
import type { AiStats, Deps, PendingAgent, Status } from './product.js';

/** kind 'choose' (API agent only): choose `option` in the dropdown `name`, or (option '') the radio button / checkbox `name`. */
export interface ClickRequest { name: string; why: string; page: string; kind?: 'click' | 'choose'; option?: string }

const freePort = () => new Promise<number>((resolve, reject) => {
  const s = createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
});

export class GenericRun {
  readonly sid = randomUUID();
  readonly createdAt = Date.now();
  finishedAt?: number;
  status: Status = 'created';
  message = 'Ready.';
  readonly service = 'other';
  readonly mode = 'generic';
  summary = '';
  stepsDone: { name: string; ok: boolean }[] = [];
  stats?: AiStats;
  pending?: PendingAgent;
  /** The click the agent is waiting to make, while the owner decides. */
  askInfo?: ClickRequest;

  private started = false;
  private aborted = false;
  private askResolve?: (allow: boolean) => void;

  constructor(private deps: Deps, readonly label: string, readonly url: string, readonly note: string | null) {}

  get active() { return ['running', 'awaiting_click'].includes(this.status); }
  setStats(s: AiStats): void { this.stats = s; }
  provideCode(): boolean { return false; }
  decide(): boolean { return false; }   // there is no server-side final click in generic runs

  canStart(): string | null {
    if (this.started) return 'already started';
    const wait = this.deps.adSeconds * 1000 - (Date.now() - this.createdAt);
    return wait > 0 ? `ad not finished (${Math.ceil(wait / 1000)}s left)` : null;
  }

  start(): void { this.started = true; void this.go(); }

  /** Called (through the server) by the agent tool before a risky click. Resolves with the owner's answer; no answer = no. */
  ask(req: ClickRequest): Promise<boolean> {
    if (this.askResolve || this.aborted || !['running', 'awaiting_click'].includes(this.status)) return Promise.resolve(false);
    this.askInfo = req;
    this.status = 'awaiting_click';
    this.message = req.kind === 'choose' ? 'The agent wants to choose an option. You decide.' : 'The agent wants to click a button. You decide.';
    return new Promise((res) => {
      const t = setTimeout(() => done(false), this.deps.askTimeoutMs ?? 120_000);
      const done = (allow: boolean) => {
        clearTimeout(t);
        this.askResolve = undefined;
        this.askInfo = undefined;
        if (this.status === 'awaiting_click') { this.status = 'running'; this.message = 'The AI agent is deciding what to click…'; }
        res(allow);
      };
      this.askResolve = done;
    });
  }

  /** The owner's answer on the dashboard. */
  decideClick(allow: boolean): boolean {
    if (!this.askResolve) return false;
    this.askResolve(allow);
    return true;
  }

  stop(): void {
    this.aborted = true;
    this.askResolve?.(false);
  }

  private async go(): Promise<void> {
    const { deps } = this;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    const t0 = Date.now();
    this.status = 'running';
    this.message = 'Opening the browser…';
    try {
      const api = deps.agentMode === 'api' && !!deps.apiAgent;
      if (!deps.generic || (!api && (!deps.serverUrl || deps.agentMode !== 'session')) || deps.headless !== false) throw new Error('This mode needs the demo server with a visible browser, in session or api agent mode.');
      const port = await freePort();
      browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome', headless: false, args: [`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'] });
      const ctx = await browser.newContext({ viewport: null });   // a fresh window: nothing is logged in, the owner logs in themselves
      const page = await ctx.newPage();
      await page.goto(this.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });

      const eventsFile = join(mkdtempSync(join(tmpdir(), 'sz-gen-')), 'events.jsonl');
      let seen = 0, finishSeenAt = 0;
      const pump = () => {
        let lines: string[] = [];
        try { lines = readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean); } catch { return; }
        for (; seen < lines.length; seen++) {
          const e = JSON.parse(lines[seen]!) as { kind: string; name?: string; option?: string; why?: string };
          if (e.kind === 'click') this.stepsDone.push({ name: `AI agent clicked “${e.name}”${e.why ? `: ${e.why}` : ''}`, ok: true });
          else if (e.kind === 'choose') this.stepsDone.push({ name: `AI agent chose “${e.option || e.name}”${e.option ? ` in “${e.name}”` : ''}${e.why ? `: ${e.why}` : ''}`, ok: true });
          else if (e.kind === 'wait') this.stepsDone.push({ name: 'AI agent waited for you to log in', ok: true });
          else if (e.kind === 'refused') this.stepsDone.push({ name: `${e.option !== undefined ? 'Not chosen' : 'Not clicked'}: “${e.option || e.name}” (${e.why})`, ok: false });
          else if (e.kind === 'finish') { finishSeenAt = Date.now(); this.stepsDone.push({ name: `AI agent finished${e.why ? `: ${e.why}` : ''}`, ok: true }); }
        }
      };
      const timer = setInterval(pump, 600);
      this.message = 'Waiting for Claude to take over…';

      const here = dirname(fileURLToPath(import.meta.url));
      const tool = join(here, 'agent', 'browser-tool.ts');
      const env = `AGENT_CDP_PORT=${port} AGENT_SERVICE=other AGENT_EVENTS_FILE=${eventsFile} AGENT_ASK_URL=${deps.serverUrl ?? ''}/api/runs/${this.sid}/ask `;
      const prompt = `You are Subzero's cancellation agent. The account owner has authorised you to walk the cancellation pages of THEIR OWN ${this.label} subscription in the browser window that is already open.

Your only tool is this command, run through Bash (keep the settings in front of the command exactly as written):
  ${env}npx tsx ${tool} look
  ${env}npx tsx ${tool} click "<exact name of a button or link>" --why "<one short sentence>"
  ${env}npx tsx ${tool} wait --why "<one short sentence>"
  ${env}npx tsx ${tool} finish --why "<one short sentence>"

How to work: run look first. If the page asks for a login, a code, a password or payment details, run wait: the owner logs in themselves in the window (you cannot type and must never ask for credentials). Repeat look and wait until logged in, at most 10 times, then finish. Then choose the single button or link that moves toward cancelling the subscription (not keep, not pause, not plan changes, not discounts: decline retention offers by choosing the option that continues to cancel). Click it with a short --why. Every click that is not plainly navigation is sent to the account owner for approval first; if the tool says the owner did not allow a click, do not look for another way: call finish. When the page shows the subscription is cancelled or ends on a date, or there is no further useful click, call finish. Use only exact names the tool listed. Do not run any other command and do not read any file. Be brief.${this.note ? `\nHint from the service guide: ${this.note}` : ''}`;

      if (api) {
        // No Claude Code: the agent runs in this process on the Claude API; risky clicks come straight back to this run's owner gate.
        const r = await runApiAgent({
          page, system: genericSystem(this.label, this.note), config: deps.apiAgent!, aborted: () => this.aborted,
          ctx: { askOwner: (req) => this.ask(req), log: (e) => appendFileSync(eventsFile, JSON.stringify({ t: Date.now(), ...e }) + '\n') },
        });
        this.stats = r.stats;
        if (!r.finished && r.error && r.error !== 'stopped') throw new Error(r.error);
      } else {
        this.pending = { sid: this.sid, service: 'other', port, eventsFile, tool, prompt, since: Date.now() };
        await new Promise<void>((res) => {
          const iv = setInterval(() => { if (finishSeenAt || this.aborted || Date.now() - t0 > (deps.sessionAgentTimeoutMs ?? 900_000)) { clearInterval(iv); res(); } }, 500);
        });
      }
      this.pending = undefined;
      clearInterval(timer);
      pump();
      this.status = 'stopped';
      this.message = this.aborted
        ? 'Stopped.'
        : 'The agent has finished. Look at the browser window: if the service shows your subscription as cancelled, mark it as cancelled here.';
    } catch (e) {
      this.status = 'failed';
      this.message = e instanceof Error && e.message ? e.message : 'Something went wrong.';
    } finally {
      this.pending = undefined;
      this.finishedAt = Date.now();
      // Leave the window open for a while so the owner can check the result, then close it.
      const hold = this.aborted || this.status === 'failed' ? 0 : (deps.holdOpenMs ?? 60_000);
      setTimeout(() => { void browser?.close().catch(() => {}); }, hold);
    }
  }
}
