import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { strict as assert } from "node:assert";
import http from "node:http";
import { fixture } from "../tests/helpers/fixtures";
import { APP_URL, e2eEnv, FAKE_LINEAR_PORT } from "./env";

/** Causes each failure for real, and checks that no ticket is lost and no email is sent twice. See docs/runbook.md. */
const LIVE = "support_e2e", COPY = "support_restore", POSTMARK_PORT = 3104, ORG_NAME = "drill";
const env = { ...e2eEnv(), EMAIL_MODE: "postmark", POSTMARK_SERVER_TOKEN: "test", POSTMARK_API_URL: `http://127.0.0.1:${POSTMARK_PORT}` } as Record<string, string>;
Object.assign(process.env, env, { EMAIL_MODE: "file" });

const running = new Set<ChildProcess>(), servers = new Set<http.Server>();
const start = (args: string[], settings = env) => {
  const child = spawn(process.execPath, args, { env: { ...process.env, ...settings }, stdio: ["ignore", "ignore", "inherit"] });
  running.add(child);
  return child;
};
const kill = (child: ChildProcess) => new Promise<void>((done) => {
  running.delete(child);
  if (child.exitCode !== null) return done();
  child.once("exit", () => done()).kill("SIGKILL");
});
const worker = (settings = env) => start(["--import", "tsx", "src/worker/index.ts"], settings);
const app = (settings = env) => start(["node_modules/next/dist/bin/next", "start", "-p", new URL(APP_URL).port], settings);
const listen = (port: number, answer: (body: string) => { status: number; body: unknown }) => new Promise<http.Server>((done) => {
  const server = http.createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part as Buffer);
    const { status, body } = answer(Buffer.concat(parts).toString());
    res.writeHead(status, { "content-type": "application/json", connection: "close" }).end(JSON.stringify(body));
  }).listen(port, "127.0.0.1", () => done(server));
  servers.add(server);
});
const close = (server: http.Server) => new Promise<void>((done) => { servers.delete(server); server.close(() => done()); server.closeAllConnections(); });

const inDb = (tool: string[], input?: Buffer) =>
  execFileSync("docker", ["compose", "exec", "-T", "db", ...tool], { input, maxBuffer: 1 << 30, stdio: ["pipe", "pipe", "inherit"] });
/** As the superuser, which sees every organisation. */
const query = (sql: string, db = LIVE) => inDb(["psql", "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1", "-Atc", sql]).toString().trim();
const count = (from: string, db = LIVE) => Number(query(`select count(*) from ${from}`, db));

async function until(what: string, check: () => boolean | Promise<boolean>, seconds = 120) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise((r) => setTimeout(r, 1000))) if (await check()) return;
  throw new Error(`Timed out waiting for: ${what}`);
}
/** Skips the waiting time of retries, and lets jobs of a killed worker expire now instead of in 15 minutes. */
const skipWaiting = () => query(`update pgboss.job set start_after = now() where state = 'retry';
  update pgboss.job set started_on = started_on - interval '1 hour', heartbeat_on = heartbeat_on - interval '1 hour' where state = 'active'`);
const eventually = (what: string, check: () => boolean) => until(what, () => { if (check()) return true; skipWaiting(); return false; }, 180);

async function customerWrites(id: string, text: string) {
  const { POSTMARK_WEBHOOK_USER: user, POSTMARK_WEBHOOK_PASSWORD: password, INBOUND_DOMAIN: domain } = env;
  const response = await fetch(`${APP_URL}/api/webhooks/postmark`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}` },
    body: JSON.stringify(fixture("new", { OriginalRecipient: `${ORG_NAME}@${domain}`, MessageID: id, Subject: id, TextBody: text,
      Headers: [{ Name: "Message-ID", Value: `<${id}@x.com>` }] })) });
  assert.equal(response.status, 200);
}
const ticket = (subject: string) => query(`select id from app.tickets where subject = '${subject}'`);
const step = (name: string) => console.log(`\n${name}`), ok = (text: string) => console.log(`  ok  ${text}`);

async function main() {
  const { auth } = await import("../src/auth/server");
  const { createOrg, signedInUser } = await import("../tests/helpers/auth");
  const { withTenant } = await import("../src/db/tenant");
  const { replyToTicket } = await import("../src/core/tickets");
  const { decide, openProposals, retryProposal } = await import("../src/core/actions");
  const { eraseContact, eraseOrg } = await import("../src/core/erase");
  const { connect } = await import("../tests/helpers/linear");
  void auth;

  const sent: string[] = [];
  const postmark = () => listen(POSTMARK_PORT, (body) => { sent.push(body); return { status: 200, body: { ErrorCode: 0, Message: "OK" } }; });
  const user = await signedInUser("owner@drill.test"), org = (await createOrg(user, ORG_NAME)).id, gone = (await createOrg(user, "gone")).id;
  const reply = (ticketId: string, bodyText: string) => withTenant(org, (tx) => replyToTicket(tx, org, { ticketId, userId: user.id, bodyText, now: new Date(),
    lastSeenMessageId: query(`select id from app.messages where ticket_id = '${ticketId}' and kind = 'inbound' order by seq desc limit 1`) }));
  const delivery = (id: string, db = LIVE) => query(`select delivery from app.messages where id = '${id}'`, db);
  const timesSent = (text: string) => sent.filter((s) => s.includes(text)).length;

  const web = app();
  await until("the app", () => fetch(`${APP_URL}/api/health`).then((r) => r.ok, () => false));
  let mail = await postmark(), model = start(["--import", "tsx", "e2e/fake-gemini.ts"]);

  step("1. The worker stops");
  for (let i = 1; i <= 5; i++) await customerWrites(`stopped-${i}`, "Please help");
  assert.equal(count("app.tickets"), 0);
  let work = worker();
  await until("the first tickets", () => count("app.tickets") > 0);
  await Promise.all(Array.from({ length: 20 }, (_, i) => customerWrites(`killed-${i + 1}`, "Please help")));
  await kill(work);
  ok(`killed with ${count("app.inbound_emails where processed_at is null")} emails unread and ${count("pgboss.job where state = 'active'")} jobs half done`);
  work = worker();
  await eventually("every email to become a ticket", () => count("app.tickets") >= 25 && !count("app.inbound_emails where processed_at is null"));
  assert.equal(query("select count(*) || ' ' || count(distinct subject) from app.tickets"), "25 25");
  ok("25 emails became 25 tickets, none twice");
  await eventually("every ticket to be read by the AI", () => !count("pgboss.job where name = 'run-agent' and state <> 'completed'"));
  ok("the AI went through all of them");

  step("2. The model cannot be reached");
  await kill(model);
  await customerWrites("no-model", "Why does my export stop?");
  await until("the failed call", () => count("pgboss.job where name = 'run-agent' and state = 'retry'") === 1);
  assert.ok(ticket("no-model"));
  ok("the ticket is there without the AI");
  model = start(["--import", "tsx", "e2e/fake-gemini.ts"]);
  await eventually("the AI to catch up", () => !count("pgboss.job where name = 'run-agent' and state <> 'completed'"));
  assert.ok(count(`app.triage_results where ticket_id = '${ticket("no-model")}' and result is not null`));
  ok("the AI caught up by itself");

  step("3. Postmark cannot be reached");
  await close(mail);
  const late = await reply(ticket("stopped-1"), "Sent after the outage");
  await until("the failed try", () => count("pgboss.job where name = 'send-reply' and state = 'retry'") === 1);
  assert.equal(delivery(late), "queued");
  ok("the reply waits");
  mail = await postmark();
  await eventually("the reply to be sent", () => delivery(late) === "sent");
  assert.equal(timesSent("Sent after the outage"), 1);
  ok("sent once, by itself");

  step("4. The Linear connection expires");
  let linear = start(["--import", "tsx", "e2e/fake-linear.ts"]);
  await connect(org);
  await customerWrites("bug", "The import crashes on large files");
  await until("the proposal", () => count("app.action_proposals") === 1);
  await kill(linear);
  const refusing = await listen(FAKE_LINEAR_PORT, () => ({ status: 400, body: { error: "invalid_grant" } }));
  await connect(org, { needsRefreshAt: 0 });
  const [proposal] = await withTenant(org, (tx) => openProposals(tx, org, ticket("bug")));
  await withTenant(org, (tx) => decide(tx, org, proposal.id, { userId: user.id }, "approve", proposal.paramsHash));
  await until("the change to fail", () => query("select status from app.action_proposals") === "failed");
  assert.equal(query("select status from app.connections"), "needs_attention");
  await until("the email to the admins", () => timesSent("Linear needs to be connected again") === 1);
  ok("the change is kept as failed, and the admins got one email");
  await close(refusing);
  linear = start(["--import", "tsx", "e2e/fake-linear.ts"]);
  await connect(org);
  await until("Linear", () => fetch(`http://127.0.0.1:${FAKE_LINEAR_PORT}/issues`).then((r) => r.ok, () => false));
  await withTenant(org, (tx) => retryProposal(tx, org, proposal.id, { userId: user.id }));
  await eventually("the issue", () => query("select status from app.action_proposals") === "done");
  assert.equal(((await (await fetch(`http://127.0.0.1:${FAKE_LINEAR_PORT}/issues`)).json()) as unknown[]).length, 1);
  ok("after connecting again, one issue was created");

  step("5. Restoring a backup");
  await kill(work);
  // The state the backup catches: a reply and an automatic reply on their way.
  const twice = await reply(ticket("stopped-2"), "Must not be sent twice");
  const draft = query(`update app.drafts set status = 'ready', auto_send_at = now() where id = (select id from app.drafts where ticket_id = '${ticket("no-model")}' limit 1) returning id`).split("\n")[0];
  assert.ok(draft, "the drill needs a draft");
  const backup = inDb(["pg_dump", "-U", "postgres", "-Fc", LIVE]);
  // What happens after the backup.
  work = worker();
  await until("the reply to be sent", () => delivery(twice) === "sent");
  const customer = query("select id from app.contacts where email = 'dana@x.com'");
  await eraseContact(org, customer, { type: "user", id: user.id });
  await eraseOrg(gone, "gone", user.id);
  await kill(work); await kill(web);

  const began = Date.now();
  inDb(["psql", "-U", "postgres", "-qc", `drop database if exists ${COPY}`, "-c", `create database ${COPY} owner support_owner`]);
  inDb(["pg_restore", "-U", "postgres", "-d", COPY, "--exit-on-error"], backup);
  const at = (url: string) => url.replace(`/${LIVE}`, `/${COPY}`);
  const copy = { ...env, APP_DATABASE_URL: at(env.APP_DATABASE_URL), SYSTEM_DATABASE_URL: at(env.SYSTEM_DATABASE_URL) };
  execFileSync(process.execPath, ["--import", "tsx", "src/db/after-restore.ts"], { stdio: "inherit",
    env: { ...process.env, ...copy, OLD_APP_DATABASE_URL: env.APP_DATABASE_URL, OLD_SYSTEM_DATABASE_URL: env.SYSTEM_DATABASE_URL } });
  work = worker(copy); app(copy);
  await until("the app", () => fetch(`${APP_URL}/api/health`).then((r) => r.ok, () => false));
  const seconds = Math.round((Date.now() - began) / 1000);

  // A second run now would touch replies that are really waiting.
  assert.throws(() => execFileSync(process.execPath, ["--import", "tsx", "src/db/after-restore.ts"], { env: { ...process.env, ...copy }, stdio: "pipe" }), /Stop the app and worker first/);
  ok("the restore tool refuses while the worker runs");
  await customerWrites("after-restore", "Is it back?");
  await until("a new ticket", () => count("app.tickets where subject = 'after-restore'", COPY) === 1);
  ok(`working again ${seconds} seconds after the restore began`);
  await until("the old jobs to end", () => !count("pgboss.job where name in ('send-reply', 'auto-send') and state in ('created', 'retry', 'active')", COPY));
  assert.equal(timesSent("Must not be sent twice"), 1);
  assert.equal(delivery(twice, COPY), "unknown");
  assert.equal(count("app.messages where kind = 'reply' and author_user_id is null", COPY), 0);
  ok("no waiting reply was sent again");
  assert.equal(count("app.contacts where email = 'dana@x.com' and id = '" + customer + "'", COPY), 0);
  assert.equal(count("app.tickets where subject = 'stopped-3'", COPY), 0);
  assert.equal(count("auth.organization where slug = 'gone'", COPY), 0);
  ok("the customer and the organisation erased after the backup are erased here too");
  const asApp = (setting: string) => inDb(["psql", env.APP_DATABASE_URL.replace(/@[^/]+/, "@127.0.0.1").replace(LIVE, COPY), "-Atc", `${setting}select count(*) from app.tickets`]).toString().trim().split("\n").at(-1);
  assert.equal(asApp(""), "0");
  assert.equal(asApp("set app.org_id = 'another'; "), "0");
  assert.notEqual(asApp(`set app.org_id = '${org}'; `), "0");
  ok("organisations are still separated");
  console.log("\nAll drills passed.");
}

async function stop() {
  await Promise.all([...running].map(kill)); await Promise.all([...servers].map(close));
  inDb(["psql", "-U", "postgres", "-qc", `drop database if exists ${COPY} with (force)`]);
}
main().then(() => 0, (e) => { console.error(e); return 1; }).then(async (code) => { await stop(); process.exit(code); });
