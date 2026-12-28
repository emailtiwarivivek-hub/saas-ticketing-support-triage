import { and, eq, isNull } from "drizzle-orm";
import { Pool } from "pg";
import { AGENT_VERSION } from "../../src/agent/version";
import { runAgent } from "../../src/agent/pipeline";
import { AUTO_NOTICE } from "../../src/core/ai-notice";
import { sendAutomatically, stopAutoSend } from "../../src/core/auto-send";
import { allowAuto, getMode, reviewDraft, setMode } from "../../src/core/autonomy";
import { setLimit } from "../../src/core/budget";
import { getMetrics } from "../../src/core/metrics";
import { addNote, replyToTicket, updateTicket } from "../../src/core/tickets";
import { auditEvents, autonomySettings, drafts, messages, resolutions, triageResults } from "../../src/db/schema";
import { systemPool } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import type { OutgoingEmail } from "../../src/email/mailer";
import { sendReply } from "../../src/worker/send-reply";
import { earn, readyDraft } from "../helpers/autonomy";
import { queuedJobs, resetDb } from "../helpers/db";
import { brief, FakeModelClient, json, triaged } from "../helpers/model";
import { customerSays } from "../helpers/tickets";

const org = "org_a", never = () => 1, owner = new Pool({ connectionString: process.env.OWNER_DATABASE_URL, max: 1, allowExitOnIdle: true });
const db = <T>(fn: Parameters<typeof withTenant<T>>[1]) => withTenant(org, fn);
beforeEach(async () => {
  await resetDb();
  await earn(org, 50);
  await db((tx) => allowAuto(tx, org, "u1", "how_to", AGENT_VERSION));
});

const send = (draftId: string, random = never) => sendAutomatically({ orgId: org, draftId }, new Date(), random);
const automatic = () => db((tx) => tx.select().from(messages).where(and(eq(messages.kind, "reply"), isNull(messages.authorUserId), eq(messages.isAutomated, false))));
const draftNow = async (id: string) => (await db((tx) => tx.select().from(drafts).where(eq(drafts.id, id))))[0];
const user = { type: "user" as const, id: "u1" };

test("a good draft waits 2 minutes, then goes out once, labelled as AI", async () => {
  const { draftId, draft, ticketId, messageId } = await readyDraft();
  const [job] = await queuedJobs("auto-send");
  expect(job.data).toEqual({ orgId: org, draftId });
  expect(job.startAfter.getTime() - Date.now()).toBeGreaterThan(110_000);
  expect(draft.autoSendAt!.getTime()).toBe(job.startAfter.getTime());
  expect(await automatic()).toEqual([]);

  await Promise.all([send(draftId), send(draftId)]);
  await send(draftId);
  expect(await automatic()).toMatchObject([{ ticketId, delivery: "queued", bodyText: `Exports stop at 50,000 rows.\n\n${AUTO_NOTICE}` }]);
  expect(await draftNow(draftId)).toMatchObject({ status: "used", editRatio: 0 });

  await systemPool.query("insert into auth.organization (id, name, slug, created_at) values ('org_a', 'Acme', 'acme', now())");
  const sent: OutgoingEmail[] = [];
  for (const { data } of await queuedJobs("send-reply")) await sendReply(data, { send: async (m) => { sent.push(m); } });
  expect(sent).toMatchObject([{ to: "dana@x.com", headers: { "Auto-Submitted": "auto-replied" } }]);

  // A second message goes to a person: the new draft stays a draft.
  const next = await customerSays({ orgId: org, ticketId }, "And how do I import?");
  expect(next).not.toBe(messageId);
  await db((tx) => tx.insert(triageResults).values({ orgId: org, ticketId, messageId: next, result: triaged(), escalationReasons: [] }));
  const { planAutoSend } = await import("../../src/core/auto-send");
  await db(async (tx) => {
    const [d] = await tx.insert(drafts).values({ orgId: org, ticketId, messageId: next, body: "b", citations: draft.citations, checks: draft.checks, status: "ready", ticketType: "how_to", agentVersion: AGENT_VERSION }).returning();
    await planAutoSend(tx, org, d.id, new Date());
  });
  expect(await queuedJobs("auto-send")).toHaveLength(1);
  expect((await db((tx) => tx.select().from(auditEvents).where(eq(auditEvents.action, "auto_reply.withheld"))))[0].data)
    .toMatchObject({ reasons: ["AI has already answered this ticket once"] });
});

test("in approve mode, or for a frustrated customer who is escalated, nothing is planned", async () => {
  await readyDraft({ triage: { sentiment: "angry" } });
  await db((tx) => setMode(tx, org, "u1", "how_to", "approve"));
  await readyDraft();
  expect(await queuedJobs("auto-send")).toEqual([]);
});

describe("while it waits", () => {
  const cancelled = async (draftId: string, status: string) => {
    await send(draftId);
    expect(await automatic()).toEqual([]);
    expect(await draftNow(draftId)).toMatchObject({ status, autoSendAt: null });
  };
  test("switching the type off stops every waiting reply", async () => {
    const a = await readyDraft(), b = await readyDraft();
    await db((tx) => setMode(tx, org, "u1", "how_to", "approve"));
    for (const d of [a, b]) await cancelled(d.draftId, "ready");
    // Switching on again does not send the old ones.
    await db((tx) => allowAuto(tx, org, "u1", "how_to", AGENT_VERSION));
    await cancelled(a.draftId, "ready");
  });
  test("the operator's stop holds, and the app cannot lift it", async () => {
    const { draftId } = await readyDraft();
    await owner.query("insert into control.flags values ('auto_send_stopped')");
    await expect(db((tx) => tx.execute("delete from control.flags"))).rejects.toThrow();
    await cancelled(draftId, "ready");
  });
  test("a teammate stops one reply", async () => {
    const { draftId } = await readyDraft();
    await db((tx) => stopAutoSend(tx, org, draftId, "u1"));
    await cancelled(draftId, "ready");
    await expect(db((tx) => stopAutoSend(tx, org, draftId, "u1"))).rejects.toThrow();
  });
  test("a new customer message, or an automatic one, cancels it", async () => {
    const a = await readyDraft(), b = await readyDraft();
    await customerSays(a, "Wait, something else");
    await cancelled(a.draftId, "superseded");
    await customerSays(b, "Out of office", true);
    await cancelled(b.draftId, "ready");
  });
  test("a teammate's reply cancels it, a note does not", async () => {
    const a = await readyDraft(), b = await readyDraft();
    await db((tx) => replyToTicket(tx, org, { ticketId: a.ticketId, userId: "u1", bodyText: "Mine", lastSeenMessageId: a.messageId, now: new Date() }));
    await cancelled(a.draftId, "superseded");
    await db((tx) => addNote(tx, org, { ticketId: b.ticketId, userId: "u1", bodyText: "n", now: new Date() }));
    await send(b.draftId);
    expect(await automatic()).toHaveLength(1);
  });
  test("a corrected type, or a reached spending limit, cancels it", async () => {
    const a = await readyDraft(), b = await readyDraft();
    await db((tx) => updateTicket(tx, org, a.ticketId, { type: "feature_request" }, user, new Date()));
    await cancelled(a.draftId, "ready");
    await db((tx) => setLimit(tx, org, "u1", 0));
    await cancelled(b.draftId, "ready");
  });
  test("another model or prompt cancels it, returns to approval and tells admins", async () => {
    const { draftId } = await readyDraft();
    await db((tx) => tx.update(autonomySettings).set({ agentVersion: "older" }));
    await cancelled(draftId, "ready");
    expect(await db((tx) => getMode(tx, org, "how_to"))).toBe("approve");
    expect(await queuedJobs("autonomy-alert")).toMatchObject([{ data: { ticketType: "how_to", reason: expect.stringContaining("changed") } }]);
  });
});

test("at least 5 replies a week are chosen for review, then about one in ten", async () => {
  const sampled = [];
  for (const random of [never, never, never, never, never, never, () => 0.05]) {
    const { draftId } = await readyDraft();
    await send(draftId, random);
    sampled.push((await draftNow(draftId)).sampled);
  }
  expect(sampled).toEqual([true, true, true, true, true, false, true]);
});

test("one critical review of an automatic reply switches it off at once, and an old one does not block a new start", async () => {
  const { draftId } = await readyDraft();
  await send(draftId);
  await db((tx) => reviewDraft(tx, org, "u1", draftId, { outcome: "minor", critical: true }));
  expect(await db((tx) => getMode(tx, org, "how_to"))).toBe("approve");
  expect(await queuedJobs("autonomy-alert")).toHaveLength(1);
  await earn(org, 50);
  await db((tx) => allowAuto(tx, org, "u1", "how_to", AGENT_VERSION));
  await send((await readyDraft()).draftId);
  expect(await automatic()).toHaveLength(2);
});

test("four answers that came back switch it off without any review", async () => {
  for (let i = 0; i < 4; i++) {
    const { draftId, ticketId } = await readyDraft();
    await send(draftId);
    await db(async (tx) => {
      await updateTicket(tx, org, ticketId, { status: "solved" }, user, new Date());
      await updateTicket(tx, org, ticketId, { status: "open" }, user, new Date());
    });
  }
  const { draft } = await readyDraft();
  expect(draft.autoSendAt).toBeNull();
  expect(await db((tx) => getMode(tx, org, "how_to"))).toBe("approve");
});

test.each(["human", "Human please!", "a person"])("answering %j always brings a person", async (word) => {
  const { draftId, ticketId } = await readyDraft();
  await send(draftId);
  const messageId = await customerSays({ orgId: org, ticketId }, word);
  // The model misses it; the fixed rule does not.
  const model = new FakeModelClient([json(triaged()), json(brief())]);
  await runAgent({ orgId: org, ticketId, messageId }, model);
  expect(model.steps).toEqual(["triage", "handoff"]);
  const [found] = await db((tx) => tx.select().from(triageResults).where(eq(triageResults.messageId, messageId)));
  expect(found.escalationReasons).toEqual(["human_requested"]);
});

test("results show automatic replies apart from drafts a person sent", async () => {
  const { draftId, ticketId } = await readyDraft();
  await send(draftId);
  await db((tx) => updateTicket(tx, org, ticketId, { status: "solved" }, user, new Date()));
  const range = { from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000) };
  expect((await db((tx) => getMetrics(tx, org, range))).counts).toMatchObject({ automatic: 1, unchanged: 0 });
  expect(await db((tx) => tx.select().from(resolutions))).toMatchObject([{ handledBy: "ai_auto" }]);
});
