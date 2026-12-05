/**
 * Cancellation agent that runs WITHOUT a Claude Code session: a plain tool-use loop on the Claude API (an API key is all it
 * needs). It drives the browser page the server already has, through the same guarded actions as the command-line tool
 * (actions.ts): no click on a stop page, and (generic runs) no risky click without the owner's yes.
 * The agent only ever has five tools: look, click, choose, wait, finish. It cannot type, so it never handles credentials.
 */
import type Anthropic from '@anthropic-ai/sdk';
import type { Page } from 'playwright';
import { usageCost } from '../pricing.js';
import * as act from './actions.js';

export interface ApiAgentConfig {
  model?: string;
  /** Most model turns in one run (each turn = one tool call). */
  maxTurns?: number;
  /** Injected in tests; otherwise a client is made from ANTHROPIC_API_KEY. */
  client?: Pick<Anthropic, 'messages'>;
}
export interface AgentStats { tokens: number; costUsd: number | null; seconds: number; turns: number }
export interface AgentOutcome { finished: boolean; stats: AgentStats; error?: string }

export const DEFAULT_MODEL = 'claude-sonnet-5-5';

const strictTool = (name: string, description: string, properties: Record<string, unknown>, required: string[]): Anthropic.Tool => ({
  name, description, strict: true,
  input_schema: { type: 'object', properties, required, additionalProperties: false } as Anthropic.Tool['input_schema'],
});
const WHY = { why: { type: 'string', description: 'One short sentence: why.' } };
export const TOOLS: Anthropic.Tool[] = [
  strictTool('look', 'Show the current page: its buttons, links, radio buttons, checkboxes and dropdowns (with their options), and its headings and short messages.', {}, []),
  strictTool('click', 'Click the button or link with this exact name (as listed by look), then show the next page.', { name: { type: 'string', description: 'Exact name from the page listing.' }, ...WHY }, ['name', 'why']),
  strictTool('choose', 'Choose an option, e.g. a reason in a cancel survey: a radio button or checkbox (name = its exact name, option = "") or an option of a dropdown (name = the dropdown\'s exact name, option = the exact option text), as listed by look. It only checks or selects (never unchecks) and cannot type. Then shows the page again.', {
    name: { type: 'string', description: 'Exact name of the radio button, checkbox or dropdown from the page listing.' },
    option: { type: 'string', description: 'For a dropdown: the exact option text from the listing. Otherwise "".' }, ...WHY,
  }, ['name', 'option', 'why']),
  strictTool('wait', 'Pause 20 seconds so the account owner can log in or enter a code in the window, then show the page again.', WHY, ['why']),
  strictTool('finish', 'Say you are done (the last page was reached, or nothing more can be clicked).', WHY, ['why']),
];

/** System prompt for a guarded service flow (e.g. Disney+): stop one click before cancelling; the server makes the final click. */
export const guardedSystem = (label: string) => `You are Subzero's cancellation agent. The account owner has authorised you to walk the cancellation pages of THEIR OWN ${label} subscription in the browser window that is already open, but you must STOP at the last page before cancelling. You never cancel anything yourself.
Start with look. Choose the single button or link that moves toward cancelling the subscription (not keep, not pause, not plan changes), and click it with a short why. The tool shows the next page; repeat. If a question must be answered to go on (e.g. a reason for leaving), use choose for one neutral option; you cannot type. When a tool result says HARD STOP, or you reach the page where the next click would complete the cancellation, call finish. Use only exact names the tool listed. Be brief.`;

/** System prompt for any other service: the owner logs in themselves, risky clicks are approved by the owner. */
export const genericSystem = (label: string, note: string | null) => `You are Subzero's cancellation agent. The account owner has authorised you to walk the cancellation pages of THEIR OWN ${label} subscription in the browser window that is already open.
Start with look. If the page asks for a login, a code, a password or payment details, call wait: the owner logs in themselves in the window (you cannot type and must never ask for credentials). Repeat look and wait until logged in, at most 10 times, then finish. Then choose the single button or link that moves toward cancelling the subscription (not keep, not pause, not plan changes, not discounts: decline retention offers by choosing the option that continues to cancel), and click it with a short why. If a question must be answered to go on (e.g. a reason for leaving in a cancel survey), use choose for one neutral option that continues to cancel (never one that keeps, pauses or changes the plan or accepts an offer). You cannot type: if text must be typed to go on, call finish and say so. Every click that is not plainly navigation, and every choice, is sent to the account owner for approval first; if a tool result says the owner did not allow it, do not look for another way: call finish. Read the page text the tools show: when it says the subscription is cancelled or ends on a date, or there is no further useful click, call finish. Use only exact names the tool listed. Be brief.${note ? `\nHint from the service guide: ${note}` : ''}`;

export interface RunOptions {
  page: Page;
  system: string;
  ctx: act.ActionCtx;
  config: ApiAgentConfig;
  /** Checked before every turn: the owner stopped the run. */
  aborted?: () => boolean;
  /** Milliseconds `wait` pauses (tests use a short one). */
  waitMs?: number;
}

export async function runApiAgent(o: RunOptions): Promise<AgentOutcome> {
  const model = o.config.model ?? DEFAULT_MODEL;
  const maxTurns = o.config.maxTurns ?? 14;
  const client = o.config.client ?? new (await import('@anthropic-ai/sdk')).default();
  const t0 = Date.now();
  const stats: AgentStats = { tokens: 0, costUsd: 0, seconds: 0, turns: 0 };
  const done = (finished: boolean, error?: string): AgentOutcome => {
    stats.seconds = Math.round((Date.now() - t0) / 1000);
    return { finished, stats, ...(error ? { error } : {}) };
  };
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: 'Begin.' }];

  while (stats.turns < maxTurns) {
    if (o.aborted?.()) return done(false, 'stopped');
    const res = await client.messages.create({
      model, max_tokens: 4096,
      system: [{ type: 'text', text: o.system, cache_control: { type: 'ephemeral' } }],
      tools: TOOLS,
      tool_choice: { type: 'auto', disable_parallel_tool_use: true },   // one action per turn: clicks are sequential
      output_config: { effort: 'low' },
      messages,
    });
    stats.turns++;
    stats.tokens += res.usage.input_tokens + res.usage.output_tokens + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0);
    const c = usageCost(model, res.usage);
    stats.costUsd = c == null || stats.costUsd == null ? null : stats.costUsd + c;
    if (res.stop_reason === 'refusal') return done(false, 'The model declined this request.');
    if (res.stop_reason === 'max_tokens') return done(false, 'The model ran out of room.');

    messages.push({ role: 'assistant', content: res.content });   // thinking blocks go back unchanged
    const calls = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
    if (!calls.length) return done(false, 'The agent stopped without finishing.');

    const results: Anthropic.ToolResultBlockParam[] = [];
    let finished = false;
    for (const call of calls) {
      const input = (call.input ?? {}) as { name?: unknown; option?: unknown; why?: unknown };
      const why = typeof input.why === 'string' ? input.why : '';
      try {
        let out: string;
        if (call.name === 'look') out = await act.look(o.page, o.ctx);
        else if (call.name === 'click') out = typeof input.name === 'string' && input.name ? await act.click(o.page, input.name, why, o.ctx) : 'click needs a name.';
        else if (call.name === 'choose') out = typeof input.name === 'string' && input.name ? await act.choose(o.page, input.name, typeof input.option === 'string' ? input.option : '', why, o.ctx) : 'choose needs a name.';
        else if (call.name === 'wait') out = await act.wait(o.page, why, o.ctx, o.waitMs);
        else if (call.name === 'finish') { out = act.finish(o.page, why, o.ctx); finished = true; }
        else out = `Unknown tool ${call.name}.`;
        results.push({ type: 'tool_result', tool_use_id: call.id, content: out });
      } catch (e) {
        results.push({ type: 'tool_result', tool_use_id: call.id, is_error: true, content: e instanceof Error ? e.message : String(e) });
      }
    }
    if (finished) return done(true);
    messages.push({ role: 'user', content: results });
  }
  return done(false, 'The agent used all its turns without finishing.');
}
