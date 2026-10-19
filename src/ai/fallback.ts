/**
 * AI fallback for a scripted step that failed. Text first: the model sees the page's accessibility
 * snapshot, never a screenshot. Any OpenAI-compatible endpoint works (EPFL RCP, a commercial API, a mock).
 *
 *   AI_BASE_URL   e.g. https://<host>/v1        AI_MODEL   model name        AI_API_KEY   key
 */
import type { AiCallLog } from '../types.js';

export interface Suggestion {
  action: 'click' | 'fill' | 'goto' | 'none';
  role?: string;
  name?: string;
  value?: string;
  url?: string;
  reason?: string;
}

export interface AiConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

const SYSTEM = `You repair a browser script that walks a user to the final cancellation step of a subscription service.
You get the goal, the error and the page's accessibility snapshot. Reply with ONE JSON object and nothing else:
{"action":"click"|"fill"|"goto"|"none","role":"<ARIA role>","name":"<accessible name>","value":"<text for fill>","url":"<same-site https url for goto>","reason":"<short>"}
Rules: choose the single next action that makes progress toward the goal. NEVER choose a button that completes or confirms
the cancellation (for example "Finish Cancellation", "Confirm cancellation", "End membership", "Downgrade", "I understand").
We stop before that button on purpose. If no safe action exists, answer {"action":"none"}.`;

export class AiFallback {
  constructor(private cfg: AiConfig) {}

  async suggest(input: { goal: string; failedStep: string; error: string; pageText: string }): Promise<{
    suggestion: Suggestion;
    log: AiCallLog;
  }> {
    const f = this.cfg.fetchImpl ?? fetch;
    const t0 = Date.now();
    const res = await f(`${this.cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.cfg.apiKey ? { authorization: `Bearer ${this.cfg.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: this.cfg.model,
        temperature: 0,
        messages: [
          { role: 'system', content: SYSTEM },
          {
            role: 'user',
            content: `Goal: ${input.goal}\nFailed step: ${input.failedStep}\nError: ${input.error}\n\nPage snapshot:\n${input.pageText.slice(0, 12000)}`,
          },
        ],
      }),
    });
    const ms = Date.now() - t0;
    if (!res.ok) {
      return { suggestion: { action: 'none' }, log: { model: this.cfg.model, tokensIn: 0, tokensOut: 0, ms, ok: false } };
    }
    const body = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const log: AiCallLog = {
      model: this.cfg.model,
      tokensIn: body.usage?.prompt_tokens ?? 0,
      tokensOut: body.usage?.completion_tokens ?? 0,
      ms,
      ok: true,
    };
    return { suggestion: parseSuggestion(body.choices?.[0]?.message?.content ?? ''), log };
  }
}

export function parseSuggestion(text: string): Suggestion {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return { action: 'none' };
  try {
    const o = JSON.parse(m[0]) as Suggestion;
    return ['click', 'fill', 'goto', 'none'].includes(o.action) ? o : { action: 'none' };
  } catch {
    return { action: 'none' };
  }
}

export function aiFromEnv(): AiFallback | null {
  const { AI_BASE_URL, AI_MODEL, AI_API_KEY } = process.env;
  if (!AI_BASE_URL || !AI_MODEL) return null;
  return new AiFallback({ baseUrl: AI_BASE_URL, model: AI_MODEL, apiKey: AI_API_KEY });
}
