import type { Locator, Page } from 'playwright';

export type Service = 'github' | 'netflix' | 'spotify' | 'disney';
export type Mode = 'experiment' | 'product';
export type Host = 'laptop' | 'epfl' | 'vps' | 'other';

/** Why a run did not reach the confirm step. */
export type FailureReason =
  | 'captcha'
  | 'login_code'
  | 'reauth_prompt'
  | 'session_expired'
  | 'selector_changed'
  | 'retention_screen'
  | 'timeout'
  | 'other';

export interface StepLog {
  name: string;
  ok: boolean;
  ms: number;
  usedAi: boolean;
  error?: string;
}

export interface AiCallLog {
  model: string;
  tokensIn: number;
  tokensOut: number;
  ms: number;
  ok: boolean;
}

export interface FlowOptions {
  /** GitHub only: which plan the user wants to cancel. */
  plan?: 'pro' | 'copilot';
}

export interface FlowContext {
  page: Page;
  options: FlowOptions;
  /**
   * Run one step. On failure: detect blockers (captcha, login code, ...), otherwise try the AI fallback once.
   * `goal` is a plain-language description the AI fallback uses when the scripted action fails.
   */
  step(
    name: string,
    fn: () => Promise<void>,
    opts?: { goal?: string; /** default true: run fn again once a human has cleared a blocker */ rerunAfterHuman?: boolean },
  ): Promise<void>;
  /** The page has reached the final confirm button. We stop here and never click it. */
  reachConfirm(confirm: Locator): Promise<void>;
}

export interface Flow {
  service: Service;
  /** false until the flow has been checked against a live account. */
  verified: boolean;
  /** Accessible name of the final confirm button. The AI fallback is never allowed to click anything matching it. */
  finalButton: RegExp;
  run(ctx: FlowContext): Promise<void>;
  /** Where the AI agent starts (a logged-in page of the service). */
  startUrl?: string;
  /** Pages where the AI agent is NOT allowed to click any more (the last step before cancelling). Enforced in code. */
  stopPath?: RegExp;
  /** The final confirm button on the stop page. Pressed only after the owner approves. */
  finalLocator?(page: Page): Locator;
  /** After the owner-approved final click: did the service really accept it? Optional. */
  confirmed?(page: Page): Promise<boolean>;
}

export interface RunResult {
  runId: number;
  service: Service;
  reachedConfirm: boolean;
  handoffs: string[];
  failureStep?: string;
  failureReason?: FailureReason;
  /** Product mode only: the owner approved and the final button was pressed. */
  confirmed: boolean;
  steps: StepLog[];
  aiCalls: AiCallLog[];
  durationS: number;
}
