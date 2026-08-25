import type { UsageTokens } from "./types.js";

/** USD per million tokens. Matched by longest prefix of the model id. */
const PRICES: Array<{
  prefix: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}> = [
  { prefix: "claude-opus", input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  { prefix: "claude-fable", input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  { prefix: "claude-sonnet", input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  { prefix: "claude-haiku", input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  { prefix: "claude-3-5-haiku", input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 1 },
];

// Default when the model is unknown: sonnet-class pricing (middle of the road).
const DEFAULT = PRICES[2];

export function priceFor(model?: string) {
  if (!model) return DEFAULT;
  let best = DEFAULT;
  let bestLen = 0;
  for (const p of PRICES) {
    if (model.startsWith(p.prefix) && p.prefix.length > bestLen) {
      best = p;
      bestLen = p.prefix.length;
    }
  }
  return best;
}

/** Estimate USD cost from token counts (used when the source provides no usd). */
export function estimateUsd(tokens: UsageTokens, model?: string): number {
  const p = priceFor(model);
  return (
    (tokens.input * p.input +
      tokens.output * p.output +
      (tokens.cacheRead ?? 0) * p.cacheRead +
      (tokens.cacheCreation ?? 0) * p.cacheWrite) /
    1_000_000
  );
}
