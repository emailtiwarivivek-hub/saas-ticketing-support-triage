import { POST } from "../../src/app/api/webhooks/postmark/route";
import { updateTicket } from "../../src/core/tickets";
import { organization } from "../../src/db/auth-schema";
import { systemDb } from "../../src/db/client";
import { attachments, inboundEmails, messages, tickets } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { env } from "../../src/env";
import { processInbound } from "../../src/worker/process-inbound";
import { queuedJobs, resetDb } from "../helpers/db";
import { fixture } from "../helpers/fixtures";

const now = new Date("2027-01-04T09:00:00Z");
beforeEach(async () => {
  await resetDb();
  await systemDb.insert(organization).values(
    ["acme", "other"].map((slug) => ({ id: `org_${slug}`, slug, name: slug, createdAt: now })));
});

const good = `Basic ${btoa(`${env.POSTMARK_WEBHOOK_USER}:${env.POSTMARK_WEBHOOK_PASSWORD}`)}`;
const post = (payload: unknown, authorization = good) => POST(new Request("http://localhost/api/webhooks/postmark", {
  method: "POST", headers: { authorization }, body: JSON.stringify(payload) }));
async function deliver(payload: unknown) {
  expect((await post(payload)).status).toBe(200);
  for (const { data } of await queuedJobs("process-inbound")) await processInbound(data, now);
}
const rows = (org = "org_acme") => withTenant(org, async (tx) => ({
  tickets: await tx.select().from(tickets).orderBy(tickets.number),
  messages: await tx.select().from(messages).orderBy(messages.seq),
  stored: await tx.select().from(inboundEmails),
}));

test("wrong or missing credentials return 401 and store nothing", async () => {
  for (const auth of ["", "Basic nope", good.toLowerCase()]) expect((await post(fixture("new"), auth)).status).toBe(401);
  expect((await rows()).stored).toEqual([]);
});

test("an unknown organisation returns 403 and stores nothing", async () => {
  for (const to of ["nobody@inbound.localhost", "acme@evil.com"])
    expect((await post(fixture("new", { OriginalRecipient: to }))).status).toBe(403);
  expect((await rows()).stored).toEqual([]);
});

test("something that is not an email returns 400", async () => {
  for (const body of [null, [], { Subject: "x" }]) expect((await post(body)).status).toBe(400);
});

test("a valid email returns 200 with one stored email and one queued job", async () => {
  expect((await post(fixture("new"))).status).toBe(200);
  expect((await rows()).stored).toHaveLength(1);
  expect(await queuedJobs("process-inbound")).toHaveLength(1);
});

test("delivering the same email twice gives one message", async () => {
  await deliver(fixture("new"));
  await deliver(fixture("new"));
  await deliver(fixture("new", { MessageID: "another-provider-id" }));
  const { tickets, messages, stored } = await rows();
  expect([tickets.length, messages.length]).toEqual([1, 1]);
  expect(stored.every((s) => s.payload === null && s.processedAt)).toBe(true);
});

test("processing the same job twice at once gives one message", async () => {
  await post(fixture("new"));
  const [{ data }] = await queuedJobs("process-inbound");
  await Promise.all([processInbound(data, now), processInbound(data, now)]);
  expect((await rows()).messages).toHaveLength(1);
});

test("a reply by token joins its ticket and reopens it if solved", async () => {
  await deliver(fixture("new"));
  const [ticket] = (await rows()).tickets;
  await withTenant("org_acme", (tx) =>
    updateTicket(tx, "org_acme", ticket.id, { status: "solved" }, { type: "system", id: null }, now));
  await deliver(fixture("reply", { FromFull: { Email: "colleague@x.com", Name: "Lee" } }, ticket.replyToken));
  const after = await rows();
  expect(after.tickets).toMatchObject([{ status: "open" }]);
  expect(after.messages).toHaveLength(2);
});

test("another organisation's token creates a new ticket here", async () => {
  await deliver(fixture("new"));
  const [theirs] = (await rows()).tickets;
  await deliver(fixture("reply", { OriginalRecipient: `other+${theirs.replyToken}@inbound.localhost` }));
  expect((await rows()).messages).toHaveLength(1);
  expect((await rows("org_other")).tickets).toHaveLength(1);
});

test("a matching References header joins for a participant, not for a stranger", async () => {
  await deliver(fixture("new"));
  await deliver(fixture("reply", { OriginalRecipient: "acme@inbound.localhost" }));
  expect((await rows()).tickets).toHaveLength(1);
  await deliver(fixture("reply", { OriginalRecipient: "acme@inbound.localhost", MessageID: "b2",
    FromFull: { Email: "eve@evil.com", Name: "Eve" },
    Headers: [{ Name: "Message-ID", Value: "<eve@evil.com>" }, { Name: "References", Value: "<new-1@x.com>" }] }));
  expect((await rows()).tickets).toHaveLength(2);
});

test("the same subject alone does not join a ticket", async () => {
  await deliver(fixture("new"));
  await deliver(fixture("new", { MessageID: "b3", Headers: [] }));
  expect((await rows()).tickets).toHaveLength(2);
});

test("an out-of-office reply is stored but the ticket stays solved", async () => {
  await deliver(fixture("new"));
  const [ticket] = (await rows()).tickets;
  await withTenant("org_acme", (tx) =>
    updateTicket(tx, "org_acme", ticket.id, { status: "solved" }, { type: "system", id: null }, now));
  await deliver(fixture("out-of-office", {}, ticket.replyToken));
  const after = await rows();
  expect(after.tickets).toMatchObject([{ status: "solved" }]);
  expect(after.messages[1]).toMatchObject({ isAutomated: true, bodyText: "I am away until Monday." });
});

test("attachments are saved", async () => {
  await deliver(fixture("attachment"));
  expect(await withTenant("org_acme", (tx) => tx.select().from(attachments)))
    .toMatchObject([{ filename: "report.csv", contentType: "text/csv", sizeBytes: 8, content: Buffer.from("a,b\n1,2\n") }]);
});

test("characters Postgres refuses do not lose the email", async () => {
  await deliver(fixture("new", { TextBody: "before\0after \ud800" }));
  expect((await rows()).messages[0].bodyText).toBe("beforeafter \ufffd");
});

test("a payload that cannot be parsed keeps its raw content and error", async () => {
  await deliver(fixture("new", { FromFull: { Email: "not-an-address" } }));
  const { stored, messages } = await rows();
  expect(messages).toEqual([]);
  expect(stored).toMatchObject([{ processedAt: null, error: "Could not read: FromFull.Email" }]);
  expect(stored[0].payload).toMatchObject({ Subject: "Export fails for large files" });
});
