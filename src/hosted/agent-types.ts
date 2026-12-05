/**
 * The hosted cancel agent: shared types (the contract between the run logic, the API and the page).
 *
 * One AgentRun = one tester cancelling one subscription with the agent:
 *   login               a cloud browser (Kernel or Browserbase) is open on the service's page, shown in our page (liveUrl); the tester logs in there
 *   running             the AI agent works: each POST {action:'step'} runs it for about 10 s, at most ~95 s (look / click / choose / wait / finish)
 *   awaiting_approval   the agent wants a click that is not plain navigation, or a choice (gate.ts): `pending` says which; the tester answers
 *   finished            the agent says it is done; the tester confirms in the page whether the subscription is really cancelled
 *   declined            the tester said no to a click (nothing more is clicked)
 *   stopped             the tester pressed Stop
 *   failed              an error, the turn limit, or the run expired
 * In every end state (finished, declined, stopped, failed) the browser is released and `messages` and `connectUrl` are emptied.
 * Run documents are never deleted (the team keeps old data). A run that never reaches an end state (tab closed mid-run) keeps
 * `messages` until it is ended: a run past RUN_MAX_MS is ended
 * when it is next read, or when a start finds no free browser.
 * Nothing typed by the tester is ever stored: the agent cannot type, and the browser has recording and logging off.
 */
import type Anthropic from '@anthropic-ai/sdk';
import type { BrowserProvider } from './browserbase.js';

export type RunStatus = 'login' | 'running' | 'awaiting_approval' | 'finished' | 'declined' | 'stopped' | 'failed';
export const END_STATES: ReadonlySet<RunStatus> = new Set(['finished', 'declined', 'stopped', 'failed']);

/**
 * A click (or, kind 'choose', a choice) the agent wants and the tester must allow. `page` is the path only (no query, no host).
 * A choice: `option` in the dropdown `name`, or (option '') the radio button / checkbox `name`. kind and option are absent for a click.
 */
export interface Pending { name: string; why: string; page: string; kind?: 'choose'; option?: string }

export interface AgentRun {
  id: string;
  uid: string;
  /** The subscription's name as shown in the list, e.g. "Netflix" (at most 60 characters). */
  service: string;
  /** Where the browser was opened (https only). */
  startUrl: string;
  /** The browser provider's session id (Kernel or Browserbase), CDP connect URL (emptied at the end) and live view URL. */
  bbId: string;
  connectUrl: string;
  liveUrl: string;
  status: RunStatus;
  /** Short lines for the tester, newest last, at most 20 (e.g. 'Clicked "Account"', 'Chose "Too expensive"'). Never page text or form values. */
  steps: string[];
  /** The model conversation as JSON (Anthropic.MessageParam[]); '' before the first step and after the end. */
  messages: string;
  pending: Pending | null;
  /** The tester's answer to `pending`, until the next step uses it. */
  decision: boolean | null;
  turns: number;
  costUsd: number | null;
  createdAt: number;
  updatedAt: number;
  /** A step is running until this time (ms): a second step call meanwhile does nothing. */
  lockUntil: number;
  /** UTC day of createdAt, 'YYYY-MM-DD' (for the daily limit). */
  day: string;
  /** Why it failed or stopped, for the tester (plain words). */
  message: string | null;
  /** The tester said no to a click in this run: no further click is made, and when the agent finishes the run ends 'declined'. */
  declined?: boolean;
}

/** What the page gets back from every /api/agent call. */
export interface RunView { id: string; status: RunStatus; steps: string[]; liveUrl: string | null; pending: Pending | null; message: string | null }

export interface AgentRunStore {
  create(r: AgentRun): Promise<void>;
  get(id: string): Promise<AgentRun | null>;
  update(id: string, patch: Partial<AgentRun>): Promise<void>;
  /** Like update, but only while the stored run is not in an end state; false when it is (or is gone). Atomic. */
  updateLive(id: string, patch: Partial<AgentRun>): Promise<boolean>;
  /** Takes the step lock if it is free (lockUntil <= now): sets lockUntil = now + ms and returns true; otherwise false. Atomic. */
  claim(id: string, now: number, ms: number): Promise<boolean>;
  /** Takes one of the account's `max` runs for this UTC day if one is left (true), before the browser is opened. Atomic, so parallel starts cannot pass the limit. */
  takeDay(uid: string, day: string, max: number): Promise<boolean>;
  /** Gives a taken run back (the browser could not be opened). */
  giveDay(uid: string, day: string): Promise<void>;
  /** Runs not in an end state that were created before `before` (ms): the ones a start may end to free a browser. */
  listLiveOlderThan(before: number): Promise<AgentRun[]>;
}

/** Everything the hosted agent needs. Built in src/experiment/deps.ts from the environment; tests pass fakes. */
export interface AgentKit {
  browser: BrowserProvider;
  runs: AgentRunStore;
  /** The Anthropic client (tests: a fake with messages.create). */
  client: Pick<Anthropic, 'messages'>;
  model: string;
  /** Runs one account may start per UTC day. */
  perDay: number;
  /** Runs all accounts together may start per UTC day (a ceiling on the model and browser spend); default AGENT_RUNS_GLOBAL_PER_DAY_DEFAULT. */
  perDayAll?: number;
}

/** Used for the shared counter in agentDays (the id of no account). */
export const AGENT_ALL = 'agent-all';
export const AGENT_RUNS_GLOBAL_PER_DAY_DEFAULT = 200;

/** The daily limit is used up. */
export class AgentLimit extends Error {}
/** The daily limit for all accounts together is used up. */
export class AgentLimitAll extends AgentLimit {}

export class MemoryAgentRuns implements AgentRunStore {
  runs = new Map<string, AgentRun>();
  async create(r: AgentRun) { this.runs.set(r.id, { ...r }); }
  async get(id: string) { const r = this.runs.get(id); return r ? { ...r, steps: [...r.steps] } : null; }
  async update(id: string, patch: Partial<AgentRun>) { const r = this.runs.get(id); if (r) this.runs.set(id, { ...r, ...patch }); }
  async updateLive(id: string, patch: Partial<AgentRun>) { const r = this.runs.get(id); if (!r || END_STATES.has(r.status)) return false; this.runs.set(id, { ...r, ...patch }); return true; }
  async claim(id: string, now: number, ms: number) { const r = this.runs.get(id); if (!r || r.lockUntil > now) return false; r.lockUntil = now + ms; return true; }
  days = new Map<string, number>();
  async takeDay(uid: string, day: string, max: number) { const k = `${uid}_${day}`, n = this.days.get(k) ?? 0; if (n >= max) return false; this.days.set(k, n + 1); return true; }
  async giveDay(uid: string, day: string) { const k = `${uid}_${day}`; this.days.set(k, Math.max(0, (this.days.get(k) ?? 0) - 1)); }
  async listLiveOlderThan(before: number) { return [...this.runs.values()].filter((r) => !END_STATES.has(r.status) && r.createdAt < before).map((r) => ({ ...r, steps: [...r.steps] })); }
}
