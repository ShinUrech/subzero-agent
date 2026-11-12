/** Claude API prices in $/MTok: input, output, cache read. Only models we have priced; anything else reports no cost. */
export const PRICES: Record<string, [number, number, number]> = {
  'claude-sonnet-5-5': [2, 10, 0.1],
  'claude-haiku-5-5': [0.1, 0.5, 0.01],
};

export interface UsageLike { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }

/** Dollar cost of one response's usage (cache writes at 1.25x input), or null for an unpriced model. */
export function usageCost(model: string, u: UsageLike): number | null {
  const p = PRICES[model];
  if (!p) return null;
  return (u.input_tokens * p[0] + u.output_tokens * p[1] + (u.cache_read_input_tokens ?? 0) * p[2] + (u.cache_creation_input_tokens ?? 0) * p[0] * 1.25) / 1e6;
}
