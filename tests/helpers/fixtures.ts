import { readFileSync } from "node:fs";

export type Fixture = "new" | "reply" | "html-only" | "no-subject" | "out-of-office" | "attachment";

/** A Postmark inbound payload. Fields in `change` replace those in the file. */
export function fixture(name: Fixture, change: Record<string, unknown> = {}, replyToken = "none") {
  const raw = readFileSync(`tests/fixtures/postmark/${name}.json`, "utf8").replaceAll("REPLYTOKEN", replyToken);
  return { ...(JSON.parse(raw) as Record<string, unknown>), ...change };
}
