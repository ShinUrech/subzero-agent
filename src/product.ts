/**
 * Product mode: one web-form run. The tester's password lives ONLY in this object's memory, is dropped as soon as
 * the run ends, and is never written to the database, logs or screenshots.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright';
import { guardedSystem, runApiAgent } from './agent/api-agent.js';
import type { AiFallback } from './ai/fallback.js';
import type { Db } from './db.js';
import { confirmCancellation, issueApproval } from './guard.js';
import { logins, type Creds } from './logins.js';
import { loadSession } from './vault.js';
import { runFlow } from './runner.js';
import type { FailureReason, Flow, FlowOptions, Host, RunResult, Service } from './types.js';

export type Status =
  | 'created' | 'running' | 'needs_code' | 'awaiting_approval' | 'awaiting_click' | 'cancelling' | 'done' | 'stopped' | 'failed';

export interface AiAgentConfig { bin: string; model: string; timeoutMs?: number }

export interface AiStats { tokens: number; costUsd: number | null; seconds: number; turns: number | null }

/** What an externally launched agent (session mode) needs to drive the browser the server opened. */
export interface PendingAgent { sid: string; service: string; port: number; eventsFile: string; tool: string; prompt: string; since: number }

export interface Deps {
  /** Statement reader (the subscription-audit skill). Unset = the dashboard shows only its built-in example. */
  audit?: import('./audit.js').AuditRunner;
  /** Local demo: any service can be walked by the agent in a visible browser, with the owner approving each risky click (generic.ts). */
  generic?: boolean;
  /** Where this server can be reached by the agent tool on the same computer, e.g. http://127.0.0.1:8787 (used for the owner-approval round trip). */
  serverUrl?: string;
  askTimeoutMs?: number;
  /** Keep the browser window open this long after a generic run ends so the owner can check the result (default 60 s). */
  holdOpenMs?: number;
  /** Hosted site: allow /api/audit from other computers, with a per-IP limit and a daily cap (each call costs money). */
  auditPublic?: { perIpPerHour: number; perDay: number };
  /** Enables the AI-agent mode: a Claude agent (Claude Code, headless) decides each click through a locked-down tool. */
  aiAgent?: AiAgentConfig;
  /** 'session': the server does NOT start the agent; another Claude session picks the request up (GET /api/pending) and launches it. */
  agentMode?: 'spawn' | 'session' | 'api';
  /** agentMode 'api': a plain Claude API tool loop runs the agent in this process (no Claude Code needed, needs ANTHROPIC_API_KEY). */
  apiAgent?: import('./agent/api-agent.js').ApiAgentConfig;
  sessionAgentTimeoutMs?: number;
  /** Demo on this computer only: no tester passcode needed. */
  openDemo?: boolean;
  flows: Record<Service, Flow>;
  logins: typeof logins;
  db: Db;
  ai: AiFallback | null;
  host: Host;
  /** Demo: owner whose SAVED session (vault) can be used instead of typing a password. */
  demoOwner?: string;
  /** false = show the browser window (demos). */
  headless?: boolean;
  /** Demo pacing in ms (cursor, banner, pauses). Unset = full speed. */
  demoPaceMs?: number;
  /** Minimum seconds between creating a run and starting it (the placeholder ad). */
  adSeconds: number;
  stepTimeoutMs?: number;
  codeTimeoutMs?: number;
  approvalTimeoutMs?: number;
}

const FRIENDLY: Record<FailureReason, string> = {
  captcha: 'The service showed a CAPTCHA that Subzero cannot solve.',
  login_code: 'The service asked for a login code that was not completed.',
  reauth_prompt: 'The service asked to confirm the password again and that did not work.',
  session_expired: 'Login did not work. Please check your username and password.',
  selector_changed: 'Subzero got lost on the service\'s website (it may have changed).',
  retention_screen: 'The service showed an offer screen that Subzero could not get past.',
  timeout: 'The service took too long to respond.',
  other: 'Something unexpected went wrong.',
};

async function enterCode(page: Page, code: string) {
  const box = page.getByLabel(/code/i).or(page.getByRole('textbox')).first();
  await box.fill(code);
  await box.press('Enter');
  await page.waitForLoadState('domcontentloaded').catch(() => {});
}

async function reenterPassword(page: Page, password: string) {
  const box = page.getByLabel(/password/i).first();
  await box.fill(password);
  await box.press('Enter');
  await page.waitForLoadState('domcontentloaded').catch(() => {});
}

export class ProductRun {
  readonly sid = randomUUID();
  readonly createdAt = Date.now();
  status: Status = 'created';
  message = '';
  /** Text of the page the owner is about to confirm (shown back to them only, never stored). */
  summary = '';
  finishedAt?: number;
  result?: RunResult;
  /** Steps finished so far (names only), for the live checklist. */
  stepsDone: { name: string; ok: boolean }[] = [];
  /** After the approved click: did the service show its success page? undefined = not checked. */
  resultChecked?: boolean;
  /** AI mode: tokens, cost, time and turns the agent used. */
  stats?: AiStats;
  /** Session mode: set while the server is waiting for another Claude session to launch the agent. */
  pending?: PendingAgent;

  setStats(s: AiStats): void { this.stats = s; }

  private creds?: Creds;
  private runId?: number;
  private started = false;
  private codeResolver?: (c: string | null) => void;
  private approvalResolver?: (ok: boolean) => void;
  /** Set by stop(): the owner abandoned the run. The session-mode wait and the AI flow check it. */
  private aborted = false;

  constructor(
    private deps: Deps,
    readonly service: Service,
    private owner: string,
    creds: Creds | undefined,
    private flowOptions: FlowOptions = {},
    readonly mode: 'scripted' | 'ai' = 'scripted',
  ) {
    this.creds = creds;
  }

  get active() { return this.status === 'running' || this.status === 'needs_code' || this.status === 'awaiting_approval' || this.status === 'cancelling'; }

  /** Returns an error string if the run cannot start yet. */
  canStart(): string | null {
    if (this.started) return 'already started';
    const wait = this.deps.adSeconds * 1000 - (Date.now() - this.createdAt);
    return wait > 0 ? `ad not finished (${Math.ceil(wait / 1000)}s left)` : null;
  }

  start(): void {
    if (this.mode === 'ai') { this.started = true; void this.startAi(); return; }
    this.started = true;
    this.status = 'running';
    this.message = 'Starting…';
    const creds = this.creds;
    const demo = !creds;
    void runFlow({
      flow: this.deps.flows[this.service], mode: 'product', host: this.deps.host, owner: this.owner,
      db: this.deps.db, ai: this.deps.ai, flowOptions: this.flowOptions, headless: this.deps.headless ?? true,
      ...(this.deps.demoPaceMs ? { demoPaceMs: this.deps.demoPaceMs } : {}),
      ...(demo ? { storageState: loadSession(this.service, this.deps.demoOwner!) } : {}),
      onStep: (s) => { this.stepsDone.push({ name: s.name, ok: s.ok }); },
      ...(this.deps.stepTimeoutMs ? { stepTimeoutMs: this.deps.stepTimeoutMs } : {}),
      onStart: (id) => { this.runId = id; },
      onStatus: (s) => { this.message = s === 'logging_in' ? 'Logging in…' : s === 'navigating' ? 'Finding the cancellation page…' : this.message; },
      ...(creds ? { login: (ctx) => this.deps.logins[this.service](ctx, creds) } : {}),
      awaitHuman: async (kind, page) => {
        if (kind === 'reauth_prompt' && creds) return reenterPassword(page, creds.password);
        if (kind === 'login_code') {
          this.status = 'needs_code';
          this.message = 'The service sent you a login code. Enter it below.';
          const code = await new Promise<string | null>((res) => {
            this.codeResolver = res;
            setTimeout(() => res(null), this.deps.codeTimeoutMs ?? 180_000);
          });
          this.codeResolver = undefined;
          if (!code) throw new Error('no code');
          this.status = 'running';
          this.message = 'Checking the code…';
          return enterCode(page, code);
        }
        throw new Error(`cannot handle ${kind}`);
      },
      afterConfirm: async ({ page, confirm, runId, disarm }) => {
        this.summary = (await page.locator('main, body').first().innerText({ timeout: 3000 }).catch(() => '')).replace(/\s+\n/g, '\n').split('\n').filter((l) => !/^(skip to main content|back to account|subzero agent:.*)$/i.test(l.trim())).join('\n').trim().slice(0, 700);
        this.status = 'awaiting_approval';
        this.message = 'Subzero stopped before the final click. Review and decide.';
        const ok = await new Promise<boolean>((res) => {
          this.approvalResolver = res;
          setTimeout(() => res(false), this.deps.approvalTimeoutMs ?? 300_000);
        });
        this.approvalResolver = undefined;
        if (!ok) return false;
        this.status = 'cancelling';
        this.message = 'Cancelling…';
        disarm();
        await confirmCancellation(confirm, issueApproval(runId, this.service, this.owner), runId, this.service);
        const flow = this.deps.flows[this.service];
        this.resultChecked = flow.confirmed ? await flow.confirmed(page) : undefined;
        await page.waitForTimeout(2500);
        return true;
      },
    }).then((r) => {
      this.result = r;
      if (r.confirmed) {
        this.status = 'done';
        this.message = this.resultChecked === false
          ? 'The final button was pressed, but Subzero could not see the success page. Check your account or email.'
          : 'Done. Your cancellation was submitted. Check the service\'s confirmation email.';
      }
      else if (r.reachedConfirm) { this.status = 'stopped'; this.message = 'Stopped. Nothing was cancelled.'; }
      else { this.status = 'failed'; this.message = r.failureReason ? FRIENDLY[r.failureReason] : FRIENDLY.other; }
    }).catch(() => {
      this.status = 'failed'; this.message = FRIENDLY.other;
    }).finally(() => {
      this.creds = undefined; // drop the password
      this.summary = this.status === 'awaiting_approval' ? '' : this.summary;
      this.finishedAt = Date.now();
    });
  }

  /**
   * AI mode. The server opens a (visible) browser on the owner's saved login and starts a Claude agent. The agent can only
   * use browser-tool.ts: look / click / finish. That tool refuses to click on the service's last pages, so the final click
   * is always made HERE, through the guard, after the owner approves.
   */
  private async startAi(): Promise<void> {
    const { flows, db, aiAgent } = this.deps;
    const flow = flows[this.service];
    this.status = 'running';
    this.message = 'Opening the browser…';
    const t0 = Date.now();
    const runId = Number(db.prepare(
      `INSERT INTO runs (service, mode, host, owner, started_at, script_version, flow_verified, ai_used) VALUES (?,?,?,?,?,?,?,1)`,
    ).run(this.service, 'product', this.deps.host, this.owner, new Date().toISOString(), 'ai-agent', flow.verified ? 1 : 0).lastInsertRowid);
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let armed = false;
    let reached = false, confirmed = false, blocked = 0;
    try {
      if ((!aiAgent && this.deps.agentMode !== 'session' && !(this.deps.agentMode === 'api' && this.deps.apiAgent)) || !this.deps.demoOwner || !flow.startUrl || !flow.stopPath || !flow.finalLocator) throw new Error('AI mode is not available for this service');
      const port = 9444;
      browser = await chromium.launch({
        channel: process.env.BROWSER_CHANNEL ?? 'chrome', headless: this.deps.headless ?? true,
        args: [`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'],
      });
      const ctx = await browser.newContext({
        storageState: loadSession(this.service, this.deps.demoOwner) as never,
        ...(this.deps.headless === false ? { viewport: null } : {}),
      });
      await ctx.route('**/*', (route) => {
        if (armed && !['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) { blocked++; return route.abort('blockedbyclient'); }
        return route.continue();
      });
      const page = await ctx.newPage();
      await page.goto(flow.startUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('networkidle').catch(() => {});

      // Live progress: the tool writes one line per action to this file; we turn them into the checklist.
      const eventsFile = join(mkdtempSync(join(tmpdir(), 'sz-ai-')), 'events.jsonl');
      let seen = 0;
      let finishSeenAt = 0;   // when the agent said it was done: we do not wait for its process to wind down
      const pump = () => {
        let lines: string[] = [];
        try { lines = readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean); } catch { return; }
        for (; seen < lines.length; seen++) {
          const e = JSON.parse(lines[seen]!) as { kind: string; page?: string; name?: string; why?: string };
          if (this.status === 'running') this.message = 'The AI agent is deciding what to click…';
          if (e.kind === 'look') this.stepsDone.push({ name: `AI agent looked at the page ${e.page}`, ok: true });
          else if (e.kind === 'click') this.stepsDone.push({ name: `AI agent clicked “${e.name}”${e.why ? `: ${e.why}` : ''}`, ok: true });
          else if (e.kind === 'refused') this.stepsDone.push({ name: `Blocked: the agent tried “${e.name}” (${e.why})`, ok: false });
          else if (e.kind === 'finish') { finishSeenAt = Date.now(); this.stepsDone.push({ name: `AI agent finished${e.why ? `: ${e.why}` : ''}`, ok: true }); }
        }
      };
      const timer = setInterval(pump, 600);
      const session = this.deps.agentMode === 'session';
      this.message = session ? 'Waiting for Claude to take over…' : 'The AI agent is deciding what to click…';

      const here = dirname(fileURLToPath(import.meta.url));
      const tool = join(here, 'agent', 'browser-tool.ts');
      const label = this.service === 'disney' ? 'Disney+' : this.service;
      // In session mode the agent is launched by another Claude session, so the tool's settings travel inside the command.
      const env = session ? `AGENT_CDP_PORT=${port} AGENT_SERVICE=${this.service} AGENT_EVENTS_FILE=${eventsFile} ` : '';
      const prompt = `You are Subzero's cancellation agent. The account owner has authorised you to walk the cancellation pages of THEIR OWN ${label} subscription in the browser window that is already open, but you must STOP at the last page before cancelling. You never cancel anything yourself.

Your only tool is this command, run through Bash (keep the settings in front of the command exactly as written):
  ${env}npx tsx ${tool} look
  ${env}npx tsx ${tool} click "<exact name of a button or link>" --why "<one short sentence>"
  ${env}npx tsx ${tool} finish --why "<one short sentence>"

How to work: run look first. Choose the single button or link that moves toward cancelling the subscription (not keep, not pause, not plan changes). Click it with a short --why. The tool prints the next page; repeat. When the tool prints HARD STOP, or you reach the page where the next click would complete the cancellation, call finish. Use only exact names the tool listed. Do not run any other command and do not read any file. Be brief.`;
      let out = '';
      if (session) {
        // Not started by the server: the Claude session the owner is talking to launches the agent. We publish what it needs
        // (GET /api/pending) and wait until the agent says it has finished.
        this.pending = { sid: this.sid, service: this.service, port, eventsFile, tool, prompt, since: Date.now() };
        await new Promise<void>((res) => {
          const iv = setInterval(() => { if (finishSeenAt || this.aborted || Date.now() - t0 > (this.deps.sessionAgentTimeoutMs ?? 600_000)) { clearInterval(iv); res(); } }, 500);
        });
        this.pending = undefined;
      } else if (this.deps.agentMode === 'api' && this.deps.apiAgent) {
        // No Claude Code: a Claude API tool loop in this process, through the same guarded actions (no click on the stop page).
        const r = await runApiAgent({
          page, system: guardedSystem(label), config: this.deps.apiAgent, aborted: () => this.aborted,
          ctx: { stop: flow.stopPath, log: (e) => appendFileSync(eventsFile, JSON.stringify({ t: Date.now(), ...e }) + '\n') },
        });
        this.stats = r.stats;
        if (!r.finished && r.error && r.error !== 'stopped') throw new Error(r.error);
      } else if (aiAgent) out = await new Promise<string>((resolve) => {
        let buf = '';
        const child = spawn(aiAgent.bin, [
          '-p', prompt, '--output-format', 'json', '--model', aiAgent.model, '--tools', 'Bash',
          '--allowedTools', `Bash(npx tsx ${tool} *)`, '--strict-mcp-config', '--no-session-persistence',
        ], {
          cwd: join(here, '..'),
          env: { ...process.env, AGENT_CDP_PORT: String(port), AGENT_SERVICE: this.service, AGENT_EVENTS_FILE: eventsFile },
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        const kill = setTimeout(() => child.kill('SIGKILL'), aiAgent.timeoutMs ?? 180_000);
        // After `finish`, give the process 10 s to print its summary (tokens, cost), then stop waiting for it.
        const watchdog = setInterval(() => { if (finishSeenAt && Date.now() - finishSeenAt > 10_000) child.kill('SIGTERM'); }, 1000);
        child.stdout.on('data', (d: Buffer) => { buf += d.toString(); });
        child.on('close', () => { clearTimeout(kill); clearInterval(watchdog); resolve(buf); });
        child.on('error', () => { clearTimeout(kill); clearInterval(watchdog); resolve(buf); });
      });
      clearInterval(timer);
      pump();
      if (this.aborted) { this.status = 'stopped'; this.message = 'Stopped. Nothing was cancelled.'; return; }   // finally{} closes the browser
      try {
        const j = JSON.parse(out) as { num_turns?: number; total_cost_usd?: number; usage?: Record<string, number> };
        const u = j.usage ?? {};
        this.stats = {
          tokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0),
          costUsd: j.total_cost_usd ?? 0, seconds: Math.round((Date.now() - t0) / 1000), turns: j.num_turns ?? 0,
        };
      } catch { /* no stats */ }

      // Trust the browser, not the agent: are we really on the last page before cancelling, with the final button there?
      const onStop = flow.stopPath.test(new URL(page.url()).pathname);
      reached = onStop && (await flow.finalLocator(page).first().isVisible().catch(() => false));
      if (!reached) throw new Error('The agent did not reach the last step.');
      armed = true; // from here on the browser refuses any request that could change data, until the owner approves
      this.summary = (await page.locator('main, body').first().innerText({ timeout: 3000 }).catch(() => '')).replace(/\s+\n/g, '\n').split('\n').filter((l) => !/^(skip to main content|back to account)$/i.test(l.trim())).join('\n').trim().slice(0, 700);
      this.status = 'awaiting_approval';
      this.message = 'The AI agent stopped one click before cancelling. Review and decide.';
      const ok = await new Promise<boolean>((res) => {
        this.approvalResolver = res;
        setTimeout(() => res(false), this.deps.approvalTimeoutMs ?? 300_000);
      });
      this.approvalResolver = undefined;
      if (ok) {
        this.status = 'cancelling'; this.message = 'Cancelling…';
        armed = false;
        await confirmCancellation(flow.finalLocator(page), issueApproval(runId, this.service, this.owner), runId, this.service);
        this.resultChecked = flow.confirmed ? await flow.confirmed(page) : undefined;
        await page.waitForTimeout(2500);
        confirmed = true;
      }
      if (confirmed) {
        this.status = 'done';
        this.message = this.resultChecked === false
          ? 'The final button was pressed, but Subzero could not see the success page. Check your account or email.'
          : 'Done. Your cancellation was submitted. Check the service’s confirmation email.';
      } else { this.status = 'stopped'; this.message = 'Stopped. Nothing was cancelled.'; }
    } catch (e) {
      this.status = 'failed';
      this.message = e instanceof Error && e.message ? e.message : FRIENDLY.other;
    } finally {
      db.prepare(`UPDATE runs SET duration_s=?, reached_confirm=?, confirmed=?, ai_calls=?, tokens_in=?, tokens_out=0, blocked_writes=? WHERE id=?`)
        .run((Date.now() - t0) / 1000, reached ? 1 : 0, confirmed ? 1 : 0, this.stats?.turns ?? 0, this.stats?.tokens ?? 0, blocked, runId);
      await browser?.close().catch(() => {});
      this.finishedAt = Date.now();
    }
  }

  provideCode(code: string): boolean {
    if (this.status !== 'needs_code' || !this.codeResolver) return false;
    this.codeResolver(code.slice(0, 20));
    return true;
  }

  decide(approve: boolean): boolean {
    if (this.status !== 'awaiting_approval' || !this.approvalResolver) return false;
    this.approvalResolver(approve);
    return true;
  }

  stop(): void {
    this.aborted = true;
    this.codeResolver?.(null);
    this.approvalResolver?.(false);
  }
}
