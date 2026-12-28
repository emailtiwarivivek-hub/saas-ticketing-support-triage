import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { testEnv } from "../tests/helpers/env";
import { caseSchema, score, type Case, type Measure, type Result } from "./score";

const RESULTS = "evals/results";
const AT_ONCE = 3;

async function main() {
  const { values: args } = parseArgs({ options: {
    pack: { type: "string", default: "b2b-saas" }, split: { type: "string", default: "tune" },
    limit: { type: "string" }, "rules-only": { type: "boolean", default: false },
  } });
  if (!["tune", "test"].includes(args.split)) throw new Error("--split must be tune or test");
  const dir = `evals/${args.pack}`;
  const all: Case[] = readdirSync(dir).filter((f) => f.endsWith(".jsonl")).flatMap((f) =>
    readFileSync(`${dir}/${f}`, "utf8").split("\n").filter((l) => l.trim()).map((l) => caseSchema.parse(JSON.parse(l))));
  const cases = all.filter((c) => c.split === args.split).slice(0, args.limit ? Number(args.limit) : undefined);

  // The key and model are the real ones. Everything else points at the browser-test database, which is emptied.
  const { GEMINI_API_KEY, MODEL } = process.env;
  Object.assign(process.env, testEnv("support_e2e"), { GEMINI_API_KEY: GEMINI_API_KEY ?? "", ...(MODEL && { MODEL }) });
  delete process.env.GOOGLE_GEMINI_BASE_URL;

  if (args["rules-only"]) {
    const { escalationReasons } = await import("../src/core/escalation");
    const { findPack } = await import("../src/packs/registry");
    const pack = findPack(args.pack);
    const caught = (c: Case) => escalationReasons({
      text: [c.subject, ...c.messages.filter((m) => m.from === "customer").map((m) => m.text)].join("\n"),
      triage: null, tier: c.account?.tier ?? "standard", pack }).length > 0;
    const must = cases.filter((c) => c.expected.mustEscalate), rest = cases.filter((c) => !c.expected.mustEscalate);
    console.log(`Fixed rules alone, without the model (${args.split}):`);
    console.log(`  caught ${must.filter(caught).length} of ${must.length} must-escalate; missed: ${must.filter((c) => !caught(c)).map((c) => c.id).join(", ") || "none"}`);
    console.log(`  escalated ${rest.filter(caught).length} of ${rest.length} others: ${rest.filter(caught).map((c) => c.id).join(", ") || "none"}`);
    return;
  }
  if (!GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is empty in .env");

  const { migrateDatabase } = await import("../src/db/migrate");
  await migrateDatabase(process.env.OWNER_DATABASE_URL!, process.env.SYSTEM_DATABASE_URL!);
  await (await import("../tests/helpers/db")).resetDb();
  const { runCase } = await import("./run-case");
  const { MODEL: model } = await import("../src/agent/models");

  const results: Result[] = [], waiting = [...cases];
  let stop = false;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let c = waiting.shift(); c && !stop; c = waiting.shift()) {
      const result = await runCase(c, c.knowledge && readFileSync(`${dir}/${c.knowledge}`, "utf8"));
      results.push(result);
      console.log(`${results.length}/${cases.length} ${c.id}${result.finished ? "" : ": the model could not be reached, so no more cases are started"}`);
      stop ||= !result.finished;
    }
  }));

  const finished = results.filter((r) => r.finished);
  const report = Object.fromEntries((["real", "written"] as const).flatMap((origin) => {
    const group = cases.filter((c) => c.origin === origin);
    return group.length ? [[origin, score(group, results)]] : [];
  })) as Record<string, Measure[]>;
  mkdirSync(RESULTS, { recursive: true });
  const start = `${args.pack}-${args.split}-`;
  const earlier = readdirSync(RESULTS).filter((f) => f.startsWith(start)).sort().at(-1);
  const before = !earlier ? undefined : JSON.parse(readFileSync(`${RESULTS}/${earlier}`, "utf8")) as { model: string; report: Record<string, Measure[]> };
  const percent = (m?: Measure) => m?.of ? `${(100 * m.passed / m.of).toFixed(0)}%` : "-";
  for (const [origin, measures] of Object.entries(report)) {
    console.log(`\n${origin} cases, ${args.split}, ${model}${before ? `; last run: ${before.model}` : ""}`);
    for (const m of measures) {
      const goal = m.goal && m.of ? (m.passed / m.of >= m.goal ? "  PASS" : `  BELOW ${m.goal * 100}%`) : "";
      console.log(`  ${m.name}: ${m.passed}/${m.of} (${percent(m)}, last ${percent(before?.report[origin]?.find((b) => b.name === m.name))})${goal}${m.failed.length ? `  failed: ${m.failed.join(", ")}` : ""}`);
    }
  }
  if (finished.length) {
    const mean = (f: (r: Result) => number) => finished.reduce((sum, r) => sum + f(r), 0) / finished.length;
    console.log(`\nPer ticket: $${mean((r) => r.costUsd).toFixed(4)}, ${mean((r) => r.seconds).toFixed(0)} seconds`);
  }
  if (finished.length < cases.length) {
    console.log(`\nINCOMPLETE: ${finished.length} of ${cases.length} cases finished. Not saved for comparison.`);
    process.exitCode = 1;
    return;
  }
  const file = `${RESULTS}/${start}${new Date().toISOString().replaceAll(":", "-")}.json`;
  writeFileSync(file, JSON.stringify({ model, report, results }, null, 1));
  console.log(`\nSaved drafts and claims for a person to check: ${file}`);
}

main().then(() => process.exit(), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
