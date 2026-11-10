import { createInterface } from 'node:readline/promises';
import { chromium, type Locator, type Page } from 'playwright';
import { classifyPage } from './blockers.js';
import { costChf } from './cost.js';
import type { Db } from './db.js';
import { openDb } from './db.js';
import type { AiFallback, Suggestion } from './ai/fallback.js';
import type {
  AiCallLog, FailureReason, Flow, FlowContext, FlowOptions, Host, Mode, RunResult, Service, StepLog,
} from './types.js';

/** Raised to stop a flow. The reason is what gets logged. */
export class FlowStop extends Error {
  constructor(public step: string, public reason: FailureReason, message?: string) {
    super(message ?? `${step}: ${reason}`);
    this.name = 'FlowStop';
  }
}

export interface RunOptions {
  flow: Flow;
  mode: Mode;
  host: Host;
  owner: string;
  headless?: boolean;
  /** An owner is at the keyboard and can type a login code or solve a CAPTCHA. Counted as a handoff. */
  assist?: boolean;
  ai?: AiFallback | null;
  /** Saved login session (Playwright storage state). */
  storageState?: unknown;
  flowOptions?: FlowOptions;
  db?: Db;
  stepTimeoutMs?: number;
  /** Called with the DB run id as soon as the run exists (needed to issue approval tokens). */
  /** Demo pacing in ms: pauses around every step so an audience can follow. Nothing is added to the page. Off when unset or 0. */
  demoPaceMs?: number;
  onStart?: (runId: number) => void;
  /** Called each time a step finishes (for live progress in the UI). */
  onStep?: (s: StepLog) => void;
  onStatus?: (status: 'logging_in' | 'navigating' | 'awaiting_approval') => void;
  /** Runs first, inside the browser (product mode: log in with the owner's credentials). */
  login?: (ctx: FlowContext) => Promise<void>;
  /** Called when a human-only blocker appears. Resolve once handled, or throw to give up. Overrides `assist`. */
  awaitHuman?: (kind: FailureReason, page: Page) => Promise<void>;
  /**
   * Called once the confirm step is reached, while the browser is still open. Product mode waits here for the
   * owner's approval and presses the button via the guard. Returns whether the cancellation was confirmed.
   */
  afterConfirm?: (h: { page: Page; confirm: Locator; runId: number; disarm: () => void }) => Promise<boolean>;
}

/**
 * Demo smoothness. Plain strings on purpose: tsx rewrites functions with a helper that does not exist in the browser.
 *  - CSS makes automatic scrolling (for example before a click) glide instead of jump.
 *  - The tour slowly scrolls down the page and back up, so the audience can see it being read. It does nothing on short pages.
 */
const SMOOTH_CSS_JS = `(function () {
  function add() { var s = document.createElement('style'); s.textContent = 'html{scroll-behavior:smooth}'; (document.head || document.documentElement).appendChild(s); }
  add(); document.addEventListener('DOMContentLoaded', function () { if (!document.querySelector('style[data-sz]')) add(); });
})();`;
const SCROLL_TOUR_JS = `(async function () {
  var max = Math.min(document.documentElement.scrollHeight - innerHeight, 700);
  if (max <= 40) return;
  function ease(t) { return t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
  function go(to, ms) {
    return new Promise(function (res) {
      var from = scrollY, t0 = performance.now();
      function f(n) { var t = Math.min(1, (n - t0) / ms); scrollTo({ top: from + (to - from) * ease(t), behavior: 'instant' }); if (t < 1) requestAnimationFrame(f); else res(); }
      requestAnimationFrame(f);
    });
  }
  await go(max, 1100); await new Promise(function (r) { setTimeout(r, 400); }); await go(0, 1100);
})()`;

/** Things the AI must never click, whatever the service. */
const GLOBAL_FORBIDDEN = /finish cancel|confirm cancel|complete cancel|end (my )?membership|continue with (the )?downgrade|i understand/i;
const HUMAN_BLOCKERS: FailureReason[] = ['captcha', 'login_code', 'reauth_prompt'];

class Blocked extends Error {
  constructor(public reason: FailureReason) {
    super(`blocked: ${reason}`);
  }
}

function launchOptions(headless: boolean) {
  const channel = process.env.BROWSER_CHANNEL ?? 'chrome';
  const slowMo = Number(process.env.BROWSER_SLOWMO_MS ?? 0);
  return { headless, ...(slowMo > 0 ? { slowMo } : {}), ...(channel === 'chromium' ? {} : { channel }) };
}

async function waitForHuman(kind: FailureReason, _page?: Page): Promise<void> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  await rl.question(`\n[handoff: ${kind}] Solve it in the browser window, then press Enter here to continue... `);
  rl.close();
}

async function applySuggestion(page: Page, s: Suggestion, forbidden: RegExp): Promise<void> {
  if (s.action === 'click' || s.action === 'fill') {
    if (!s.role || !s.name) throw new Error('AI suggestion missing role/name');
    if (forbidden.test(s.name) || GLOBAL_FORBIDDEN.test(s.name)) throw new Error(`AI suggested a forbidden button: ${s.name}`);
    const loc = page.getByRole(s.role as Parameters<Page['getByRole']>[0], { name: s.name }).first();
    if (s.action === 'click') await loc.click({ timeout: 5000 });
    else await loc.fill(s.value ?? '', { timeout: 5000 });
  } else if (s.action === 'goto') {
    const target = new URL(s.url ?? '');
    if (target.protocol !== 'https:' && target.hostname !== 'localhost' && target.hostname !== '127.0.0.1') throw new Error('AI goto must be https');
    if (target.hostname !== new URL(page.url()).hostname) throw new Error('AI goto must stay on the same site');
    await page.goto(target.href, { waitUntil: 'domcontentloaded' });
  } else {
    throw new Error('AI found no safe action');
  }
}

export async function runFlow(o: RunOptions): Promise<RunResult> {
  const db = o.db ?? openDb();
  const t0 = Date.now();
  const human = o.awaitHuman ?? (o.assist ? waitForHuman : undefined);
  const stepTimeout = o.stepTimeoutMs ?? 15_000;
  const runId = Number(
    db.prepare(
      `INSERT INTO runs (service, mode, host, owner, started_at, script_version, flow_verified) VALUES (?,?,?,?,?,?,?)`,
    ).run(o.flow.service, o.mode, o.host, o.owner, new Date().toISOString(), process.env.SCRIPT_VERSION ?? '0.1.0', o.flow.verified ? 1 : 0)
      .lastInsertRowid,
  );
  o.onStart?.(runId);

  const steps: StepLog[] = [];
  const aiCalls: AiCallLog[] = [];
  const handoffs: string[] = [];
  let reachedConfirm = false;
  let armed = false;
  let blockedWrites = 0;
  let confirmed = false;
  let lastConfirm: Locator | undefined;
  let failureStep: string | undefined;
  let failureReason: FailureReason | undefined;

  const browser = await chromium.launch(launchOptions(o.headless ?? true));
  try {
    const context = await browser.newContext({ storageState: o.storageState as never });
    // Safety net: once the confirm step is reached, any request that could change data is aborted.
    const pace = o.demoPaceMs ?? 0;
    if (pace > 0) await context.addInitScript({ content: SMOOTH_CSS_JS });
    await context.route('**/*', (route) => {
      if (armed && !['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) {
        blockedWrites++;
        return route.abort('blockedbyclient');
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(stepTimeout);

    const record = (name: string, ok: boolean, started: number, usedAi: boolean, error?: string) => {
      const s: StepLog = { name, ok, ms: Date.now() - started, usedAi, ...(error ? { error } : {}) };
      steps.push(s);
      o.onStep?.(s);
    };

    const ctx: FlowContext = {
      page,
      options: o.flowOptions ?? {},

      async step(name, fn, opts) {
        if (pace > 0) await page.waitForTimeout(pace);
        const started = Date.now();
        const attempt = async () => {
          await fn();
          const b = await classifyPage(page);
          if (b) throw new Blocked(b);
        };
        try {
          await attempt();
          record(name, true, started, false);
          if (pace > 0) { await page.evaluate(SCROLL_TOUR_JS).catch(() => {}); await page.waitForTimeout(pace / 2); }
          return;
        } catch (e) {
          const reason = e instanceof Blocked ? e.reason : await classifyPage(page);
          const msg = e instanceof Error ? e.message.split('\n')[0] ?? 'error' : String(e);

          if (reason) {
            if (human && HUMAN_BLOCKERS.includes(reason)) {
              let cleared = false;
              try {
                await human(reason, page);
                handoffs.push(reason);
                if (opts?.rerunAfterHuman === false) cleared = !(await classifyPage(page));
                else { await attempt(); cleared = true; }
              } catch { /* could not be cleared */ }
              if (cleared) {
                record(name, true, started, false);
                return;
              }
            }
            record(name, false, started, false, reason);
            throw new FlowStop(name, reason);
          }

          if (o.ai && opts?.goal) {
            try {
              const snapshot = await page.locator('body').ariaSnapshot({ timeout: 5000 }).catch(() => '');
              const { suggestion, log } = await o.ai.suggest({ goal: opts.goal, failedStep: name, error: msg, pageText: snapshot });
              aiCalls.push(log);
              await applySuggestion(page, suggestion, o.flow.finalButton);
              await page.waitForLoadState('domcontentloaded').catch(() => {});
              const b = await classifyPage(page);
              if (b) throw new Blocked(b);
              record(name, true, started, true);
              return;
            } catch (e2) {
              const r = e2 instanceof Blocked ? e2.reason : 'selector_changed';
              record(name, false, started, true, e2 instanceof Error ? e2.message.split('\n')[0] : String(e2));
              throw new FlowStop(name, r);
            }
          }

          const timeoutLike = e instanceof Error && e.name === 'TimeoutError' && /page\.goto|navigat/i.test(e.message);
          record(name, false, started, false, msg);
          throw new FlowStop(name, timeoutLike ? 'timeout' : 'selector_changed', msg);
        }
      },

      async reachConfirm(confirm: Locator) {
        await ctx.step('reach confirm step', async () => {
          await confirm.first().waitFor({ state: 'visible', timeout: stepTimeout });
        }, { goal: 'Reach the page that shows the final confirm-cancellation button (do NOT click it).' });
        armed = true;
        reachedConfirm = true;
        lastConfirm = confirm;
        if (pace > 0) await page.waitForTimeout(pace * 2);
      },
    };

    try {
      if (o.login) {
        o.onStatus?.('logging_in');
        await o.login(ctx);
      }
      o.onStatus?.('navigating');
      await o.flow.run(ctx);
      if (reachedConfirm && o.afterConfirm && lastConfirm) {
        confirmed = await o.afterConfirm({ page, confirm: lastConfirm, runId, disarm: () => { armed = false; } });
      }
    } catch (e) {
      if (e instanceof FlowStop) {
        failureStep = e.step;
        failureReason = e.reason;
      } else {
        failureStep = 'unexpected';
        failureReason = 'other';
      }
    }
    await context.close();
  } finally {
    await browser.close();
  }

  const tokensIn = aiCalls.reduce((n, c) => n + c.tokensIn, 0);
  const tokensOut = aiCalls.reduce((n, c) => n + c.tokensOut, 0);
  const durationS = (Date.now() - t0) / 1000;
  db.prepare(
    `UPDATE runs SET duration_s=?, reached_confirm=?, handoffs=?, failure_step=?, failure_reason=?, ai_used=?, ai_calls=?,
       tokens_in=?, tokens_out=?, cost_chf_list=?, blocked_writes=?, confirmed=? WHERE id=?`,
  ).run(
    durationS, reachedConfirm ? 1 : 0, JSON.stringify(handoffs), failureStep ?? null, failureReason ?? null,
    aiCalls.length > 0 ? 1 : 0, aiCalls.length, tokensIn, tokensOut,
    aiCalls.length > 0 ? costChf(tokensIn, tokensOut) : 0, blockedWrites, confirmed ? 1 : 0, runId,
  );
  const insStep = db.prepare(`INSERT INTO steps (run_id, seq, name, ok, ms, used_ai, error) VALUES (?,?,?,?,?,?,?)`);
  steps.forEach((s, i) => insStep.run(runId, i, s.name, s.ok ? 1 : 0, s.ms, s.usedAi ? 1 : 0, s.error ?? null));
  const insAi = db.prepare(`INSERT INTO ai_calls (run_id, model, tokens_in, tokens_out, ms, ok) VALUES (?,?,?,?,?,?)`);
  aiCalls.forEach((c) => insAi.run(runId, c.model, c.tokensIn, c.tokensOut, c.ms, c.ok ? 1 : 0));

  return {
    runId, service: o.flow.service as Service, reachedConfirm, handoffs,
    ...(failureStep ? { failureStep } : {}), ...(failureReason ? { failureReason } : {}),
    confirmed, steps, aiCalls, durationS,
  };
}
