/**
 * Product mode: one web-form run. The tester's password lives ONLY in this object's memory, is dropped as soon as
 * the run ends, and is never written to the database, logs or screenshots.
 */
import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright';
import type { AiFallback } from './ai/fallback.js';
import type { Db } from './db.js';
import { confirmCancellation, issueApproval } from './guard.js';
import { logins, type Creds } from './logins.js';
import { loadSession } from './vault.js';
import { runFlow } from './runner.js';
import type { FailureReason, Flow, FlowOptions, Host, RunResult, Service } from './types.js';

export type Status =
  | 'created' | 'running' | 'needs_code' | 'awaiting_approval' | 'cancelling' | 'done' | 'stopped' | 'failed';

export interface Deps {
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

  private creds?: Creds;
  private runId?: number;
  private started = false;
  private codeResolver?: (c: string | null) => void;
  private approvalResolver?: (ok: boolean) => void;

  constructor(
    private deps: Deps,
    readonly service: Service,
    private owner: string,
    creds: Creds | undefined,
    private flowOptions: FlowOptions = {},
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
    this.codeResolver?.(null);
    this.approvalResolver?.(false);
  }
}
