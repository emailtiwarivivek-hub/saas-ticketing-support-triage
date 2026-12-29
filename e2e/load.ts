import { strict as assert } from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import { FakeShopify } from "../tests/helpers/fake-shopify";
import { FakeZendesk } from "../tests/helpers/fake-zendesk";
import { fixture } from "../tests/helpers/fixtures";
import { APP_URL, e2eEnv, FAKE_SERVICES_PORT } from "./env";

/** Plans M4 and M7: a large import must not hold up live tickets, and a rush must not lose one. One computer with stand-ins, so the times say nothing about the real services. */
const HISTORY = Number(process.argv[2] ?? 10_000), RUSH = Number(process.argv[3] ?? 1000), POSTMARK_PORT = 3104, LIVE_WITHIN_MS = 60_000;
const env = { ...e2eEnv(), EMAIL_MODE: "postmark", POSTMARK_SERVER_TOKEN: "test", POSTMARK_API_URL: `http://127.0.0.1:${POSTMARK_PORT}` } as Record<string, string>;
Object.assign(process.env, env);

const running: ChildProcess[] = [];
const start = (...args: string[]) => { running.push(spawn(process.execPath, args, { env: { ...process.env }, stdio: ["ignore", "ignore", "inherit"] })); };
const serve = (port: number, answer: (path: string, raw: string, method: string) => Promise<Response> | Response) => new Promise<void>((done) => {
  http.createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part as Buffer);
    const r = await answer(req.url!, Buffer.concat(parts).toString(), req.method!);
    res.writeHead(r.status, { "content-type": "application/json" }).end(Buffer.from(await r.arrayBuffer()));
  }).listen(port, "127.0.0.1", () => done());
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, check: () => Promise<boolean>, seconds: number) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(500)) if (await check()) return;
  throw new Error(`Timed out waiting for: ${what}`);
}
const ok = (text: string) => console.log(`  ok  ${text}`), seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

async function main() {
  const { sql } = await import("drizzle-orm");
  await import("../src/auth/server");
  const { createOrg, signedInUser } = await import("../tests/helpers/auth");
  const { systemPool } = await import("../src/db/client");
  const { withTenant } = await import("../src/db/tenant");
  const { saveConnection } = await import("../src/connectors/connections");
  const { setPack } = await import("../src/core/pack");
  const { setMode } = await import("../src/core/autonomy");
  const { enqueue } = await import("../src/worker/queue");
  const user = await signedInUser("owner@load.test");
  const count = async (orgId: string, from: ReturnType<typeof sql>) => Number((await withTenant(orgId, (tx) => tx.execute<{ n: string }>(sql`select count(*) as n from ${from}`))).rows[0].n);
  const jobs = async (names: string[]) => Number((await systemPool.query("select count(*) as n from pgboss.job where name = any($1) and state in ('created', 'retry', 'active')", [names])).rows[0].n);
  const failed = async () => Number((await systemPool.query("select count(*) as n from pgboss.job where state = 'failed'")).rows[0].n);
  const access = { accessToken: "a", refreshToken: "r", needsRefreshAt: Date.now() + 7_200_000 };

  const zendesk = Object.assign(new FakeZendesk(), { pageSize: 100 }), shopify = new FakeShopify(), sent: { To: string; TextBody: string }[] = [];
  await serve(FAKE_SERVICES_PORT, (path, raw, method) => {
    zendesk.requests.length = 0; shopify.asked.length = 0;
    return path.startsWith("/shopify") ? shopify.answer(path, raw) : zendesk.answer(method, path.replace("/zendesk/load", ""), raw ? JSON.parse(raw) : null);
  });
  await serve(POSTMARK_PORT, (_, raw) => { sent.push(JSON.parse(raw)); return Response.json({ ErrorCode: 0, Message: "OK" }); });
  start("node_modules/next/dist/bin/next", "start", "-p", new URL(APP_URL).port);
  start("--import", "tsx", "e2e/fake-gemini.ts");
  start("--import", "tsx", "src/worker/index.ts");
  await until("the app", () => fetch(`${APP_URL}/api/health`).then((r) => r.ok, () => false), 60);

  console.log(`\n1. Importing ${HISTORY} Zendesk tickets while live ones arrive`);
  for (let i = 0; i < HISTORY; i++) zendesk.add({ subject: `Old ${i}`, status: "solved", at: new Date(Date.now() - 86_400_000 - i * 60_000) });
  // Each ticket moved its clock by a second.
  Object.assign(zendesk, { clock: Date.now() });
  const desk = (await createOrg(user, "load")).id;
  await saveConnection(desk, user.id, { provider: "zendesk", externalOrgId: "load", credentials: { ...access, webhookSecret: zendesk.secret },
    settings: { workspace: "load.zendesk.com", teams: [], teamId: null, startedAt: new Date(Date.now() - 1000).toISOString() } });
  const began = Date.now();
  await withTenant(desk, (tx) => enqueue(tx, "reconcile", { orgId: desk }));
  const waits: number[] = [];
  let imported = 0;
  for (const end = began + 20 * 60_000; imported < HISTORY; await sleep(3000)) {
    assert.ok(Date.now() < end, `only ${imported} imported after 20 minutes`);
    const id = zendesk.add({ subject: "Live" }), { raw, headers } = zendesk.event(id), at = Date.now();
    assert.equal((await fetch(`${APP_URL}/api/webhooks/zendesk/load`, { method: "POST", body: raw, headers })).status, 200);
    await until("a live ticket", async () => await count(desk, sql`app.tickets where external_id = ${String(id)}`) === 1, LIVE_WITHIN_MS / 1000);
    waits.push(Date.now() - at);
    imported = await count(desk, sql`app.tickets where subject like 'Old %'`);
  }
  assert.ok(waits.length > 1, "nothing live arrived during the import");
  ok(`imported in ${seconds(Date.now() - began)}; ${waits.length} live tickets appeared meanwhile, the slowest after ${seconds(Math.max(...waits))}`);
  assert.equal(await count(desk, sql`app.tickets`), HISTORY + waits.length);
  assert.equal(await count(desk, sql`(select distinct external_id from app.tickets) t`), HISTORY + waits.length);
  ok("none is missing or there twice");
  await until("the AI", async () => !await jobs(["run-agent", "sync-ticket", "sync-history"]), 120);
  assert.equal(await count(desk, sql`(select distinct ticket_id from app.triage_results) t`), waits.length);
  ok("the AI read the live tickets, and none of the old ones");

  console.log(`\n2. ${RUSH} shoppers write at once`);
  const shop = (await createOrg(user, "rush")).id;
  await saveConnection(shop, user.id, { provider: "shopify", externalOrgId: "rush.myshopify.com", credentials: access, settings: { workspace: "rush.myshopify.com", teams: [], teamId: null } });
  await withTenant(shop, async (tx) => { await setPack(tx, shop, user.id, "ecommerce"); await setMode(tx, shop, user.id, "damaged_or_missing", "approve"); });
  shopify.add({ email: "owner@order.test" });
  const auth = `Basic ${Buffer.from(`${env.POSTMARK_WEBHOOK_USER}:${env.POSTMARK_WEBHOOK_PASSWORD}`).toString("base64")}`, rush = Date.now(), waiting = Array.from({ length: RUSH }, (_, i) => i);
  await Promise.all(Array.from({ length: 50 }, async () => {
    for (let i = waiting.shift(); i !== undefined; i = waiting.shift()) {
      const response = await fetch(`${APP_URL}/api/webhooks/postmark`, { method: "POST", headers: { "content-type": "application/json", authorization: auth }, body: JSON.stringify(fixture("new", {
        OriginalRecipient: `rush@${env.INBOUND_DOMAIN}`, MessageID: `rush-${i}`, Subject: `Broken ${i}`, FromFull: { Email: `s${i}@shopper.test`, Name: "S" }, TextBody: "My mug arrived broken. Order #1042.", Headers: [{ Name: "Message-ID", Value: `<rush-${i}@shopper.test>` }] })) });
      assert.equal(response.status, 200);
    }
  }));
  ok(`all accepted in ${seconds(Date.now() - rush)}`);
  await until("every email to become a ticket", async () => await count(shop, sql`app.tickets`) >= RUSH, 600);
  ok(`all are tickets after ${seconds(Date.now() - rush)}`);
  const slow = Date.now();
  assert.ok((await fetch(`${APP_URL}/sign-in`)).ok);
  ok(`a page opens in ${seconds(Date.now() - slow)} meanwhile`);
  await until("every shopper to be answered", async () => !await jobs(["process-inbound", "run-agent", "send-reply", "order-mail"]), 1200);
  ok(`everything is answered after ${seconds(Date.now() - rush)}`);
  assert.equal(await count(shop, sql`app.tickets`), RUSH);
  const notices = sent.filter((m) => m.To.includes("@shopper.test") && m.TextBody.includes("we need to know that it is yours"));
  assert.equal(notices.length, RUSH);
  assert.equal(new Set(notices.map((m) => m.To)).size, RUSH);
  assert.equal(sent.filter((m) => m.To.includes("owner@order.test")).length, 3);
  ok("each shopper got one answer, and the owner of the order only 3 emails");
  assert.equal(sent.filter((m) => m.TextBody.includes("There may be one cause")).length, 1);
  ok("the admin got one alert about the rush");
  assert.equal(await failed(), 0);
  ok("no job failed for good");
  console.log("\nThe load test passed.");
}
main().then(() => 0, (e) => { console.error(e); return 1; }).then((code) => { for (const child of running) child.kill("SIGKILL"); process.exit(code); });
