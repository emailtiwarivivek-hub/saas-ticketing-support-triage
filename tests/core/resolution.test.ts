import { eq } from "drizzle-orm";
import { ModelUnavailableError } from "../../src/agent/client";
import Page from "../../src/app/resolved/[token]/page";
import { answerQuestion, findQuestion } from "../../src/core/confirm";
import { nextResolution, type ResolutionEvent } from "../../src/core/resolution";
import { addCustomerMessage, replyToTicket, updateTicket } from "../../src/core/tickets";
import { organization } from "../../src/db/auth-schema";
import { systemDb } from "../../src/db/client";
import { messages, resolutions, tickets } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import type { OutgoingEmail } from "../../src/email/mailer";
import { checkThanks } from "../../src/worker/check-thanks";
import { sendReply } from "../../src/worker/send-reply";
import { settleResolution } from "../../src/worker/settle-resolution";
import { queuedJobs, resetDb } from "../helpers/db";
import { FakeModelClient, json } from "../helpers/model";
import { customerSays, ticketFrom } from "../helpers/tickets";

const org = "org_a", user = { type: "user" as const, id: "u1" };
beforeEach(async () => {
  await resetDb();
  await systemDb.insert(organization).values({ id: org, slug: "acme", name: "Acme", createdAt: new Date() });
});

const setStatus = (ticketId: string, status: "solved" | "open") => withTenant(org, (tx) => updateTicket(tx, org, ticketId, { status }, user, new Date()));
const states = async (ticketId: string) => (await withTenant(org, (tx) => tx.select().from(resolutions).where(eq(resolutions.ticketId, ticketId)).orderBy(resolutions.seq)));
const statusOf = async (ticketId: string) => (await withTenant(org, (tx) => tx.select().from(tickets).where(eq(tickets.id, ticketId))))[0].status;
async function solved() {
  const { ticketId, messageId } = await ticketFrom("Export fails");
  await withTenant(org, (tx) => replyToTicket(tx, org, { ticketId, userId: "u1", bodyText: "Try this", lastSeenMessageId: messageId, now: new Date() }));
  await setStatus(ticketId, "solved");
  return ticketId;
}
async function questions(ticketId: string) {
  const sent: OutgoingEmail[] = [];
  const asked = await withTenant(org, (tx) => tx.select().from(messages).where(eq(messages.ticketId, ticketId)));
  for (const m of asked.filter((m) => m.isAutomated && m.delivery === "queued")) await sendReply({ orgId: org, messageId: m.id }, { send: async (e) => { sent.push(e); } });
  return sent.map((e) => ({ text: e.text, token: /resolved\/([0-9a-f]{64})/.exec(e.text)![1] }));
}

test.each([
  ["awaiting", "customer_yes", "confirmed"], ["awaiting", "system_proof", "confirmed"], ["awaiting", "customer_message", "confirmed"],
  ["awaiting", "timeout", "unconfirmed"], ["unconfirmed", "customer_yes", "confirmed"],
  ["awaiting", "customer_no", "reopened"], ["unconfirmed", "customer_no", "reopened"], ["confirmed", "customer_no", "reopened"],
  ["confirmed", "timeout", undefined], ["reopened", "customer_yes", undefined], ["reopened", "timeout", undefined],
] as const)("%s + %s -> %s", (from, event, to) => expect(nextResolution(from, event as ResolutionEvent)?.state).toBe(to));

test("solving asks once, and the link is not shown to teammates", async () => {
  const id = await solved();
  const [asked, ...more] = await questions(id);
  expect(more).toEqual([]);
  expect(asked.text).toContain("Did this solve your problem?");
  expect(await questions(id)).toEqual([]);
  const stored = JSON.stringify(await withTenant(org, (tx) => Promise.all([tx.select().from(messages), tx.select().from(resolutions)])));
  expect(stored).not.toContain(asked.token);
  expect(await states(id)).toEqual([expect.objectContaining({ state: "awaiting", handledBy: "human", evidence: null })]);
});

test("closing a ticket nobody answered asks nothing", async () => {
  const { ticketId } = await ticketFrom("Buy cheap watches");
  await setStatus(ticketId, "solved");
  expect(await questions(ticketId)).toEqual([]);
  expect(await states(ticketId)).toHaveLength(1);
});

test("opening the link changes nothing; only an answer does", async () => {
  const id = await solved(), [{ token }] = await questions(id);
  await Page({ params: Promise.resolve({ token }), searchParams: Promise.resolve({}) });
  expect((await states(id))[0].state).toBe("awaiting");
  expect(await answerQuestion(token, true, new Date())).toBe(true);
  expect((await states(id))[0]).toMatchObject({ state: "confirmed", evidence: "customer_link" });
  expect(await answerQuestion(token, false, new Date())).toBe(true);
  expect((await states(id))[0].state).toBe("reopened");
  expect(await statusOf(id)).toBe("open");
  expect(await answerQuestion(token, true, new Date())).toBe(false);
});

test("unknown and expired links, and links about an earlier solution, record nothing", async () => {
  const id = await solved(), [{ token }] = await questions(id);
  expect(await findQuestion("0".repeat(64))).toBeNull();
  await setStatus(id, "open");
  await setStatus(id, "solved");
  expect(await answerQuestion(token, true, new Date())).toBe(false);
  expect((await states(id)).map((r) => r.state)).toEqual(["reopened", "awaiting"]);
  vi.useFakeTimers({ now: Date.now() + 31 * 86_400_000, toFake: ["Date"] });
  const second = (await questions(id))[0].token;
  expect(await findQuestion(second)).toBeNull();
  vi.useRealTimers();
});

test("seven days of silence is unconfirmed, and a later yes still counts", async () => {
  const id = await solved(), [{ token }] = await questions(id);
  const [job] = await queuedJobs("settle-resolution");
  expect(Math.round((job.startAfter.getTime() - Date.now()) / 86_400_000)).toBe(7);
  await settleResolution(job.data, new Date());
  expect((await states(id))[0].state).toBe("unconfirmed");
  await answerQuestion(token, true, new Date());
  await settleResolution(job.data, new Date());
  expect((await states(id))[0].state).toBe("confirmed");
});

describe("a message on a solved ticket", () => {
  const check = async (ticketId: string, text: string, answer: Parameters<typeof json>[0] | Error) => {
    const messageId = await customerSays({ orgId: org, ticketId }, text);
    expect(await statusOf(ticketId)).toBe("solved");
    const model = new FakeModelClient([answer instanceof Error ? answer : json(answer)]);
    await checkThanks({ orgId: org, ticketId, messageId }, model);
    return messageId;
  };
  test("only thanks: stays solved and counts as confirmed", async () => {
    const id = await solved();
    await check(id, "thanks!", { onlyThanks: true });
    expect(await statusOf(id)).toBe("solved");
    expect((await states(id))[0]).toMatchObject({ state: "confirmed", evidence: "customer_message" });
  });
  test("thanks, but it still fails: reopens and starts the agent", async () => {
    const id = await solved();
    const messageId = await check(id, "Thanks, but it still fails", { onlyThanks: false });
    expect(await statusOf(id)).toBe("open");
    expect((await states(id))[0].state).toBe("reopened");
    expect((await queuedJobs("run-agent")).map((j) => j.data.messageId)).toContain(messageId);
  });
  test("if the check fails, it reopens", async () => {
    const id = await solved();
    await check(id, "Great, thanks", new ModelUnavailableError("503"));
    expect(await statusOf(id)).toBe("open");
  });
  test("anything else reopens at once, also after a teammate's follow-up", async () => {
    const id = await solved();
    await customerSays({ orgId: org, ticketId: id }, "It fails again with error 12");
    expect(await statusOf(id)).toBe("open");
    const other = await solved();
    const [last] = (await withTenant(org, (tx) => tx.select().from(messages).where(eq(messages.ticketId, other)).orderBy(messages.seq))).slice(-1);
    await withTenant(org, (tx) => replyToTicket(tx, org, { ticketId: other, userId: "u1", bodyText: "All well?", lastSeenMessageId: last.id, now: new Date() }));
    await customerSays({ orgId: org, ticketId: other }, "No, error 13");
    expect((await states(other)).map((r) => r.state)).toEqual(["reopened"]);
  });
  test("a thank-you with a file is not just thanks", async () => {
    const id = await solved();
    await withTenant(org, (tx) => addCustomerMessage(tx, org, id, "dana@x.com", { bodyText: "thanks", emailMessageId: null, isAutomated: false,
      attachments: [{ filename: "a.png", contentType: "image/png", content: Buffer.from("x") }] }, new Date()));
    expect(await statusOf(id)).toBe("open");
  });
});
