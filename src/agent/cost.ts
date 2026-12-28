import type { ModelRequest } from "./client";
import { PRICES } from "./models";

/** `input` leaves out cached tokens. `output` includes thinking. */
export type Tokens = { input: number; cacheRead: number; output: number };

export function costUsd(model: string, t: Tokens): number {
  const p = PRICES[model];
  if (!p) throw new Error(`No price for ${model}`);
  return (t.input * p.input + t.cacheRead * p.cacheRead + t.output * p.output) / 1e6;
}

/** The most this call can cost. A token is at least one byte, so counting bytes never guesses too low and needs no extra request. */
export const maxCostUsd = (model: string, { system, contents, tools, schema, maxTokens }: ModelRequest): number =>
  costUsd(model, { input: Buffer.byteLength(JSON.stringify({ system, contents, tools, schema })), cacheRead: 0, output: maxTokens });
