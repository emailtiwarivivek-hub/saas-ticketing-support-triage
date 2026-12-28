import { eq } from "drizzle-orm";
import { setModeAction, stopAllAction } from "../../src/app/(app)/settings/autonomy/actions";
import { reviewDraftAction } from "../../src/app/(app)/results/drafts/actions";
import { AGENT_VERSION } from "../../src/agent/version";
import { allowAuto, eligibility, getMode, listReviews, setMode, shouldFallBack, type Review } from "../../src/core/autonomy";
import { compareDrafts } from "../../src/core/metrics";
import { discardDraft, replyToTicket } from "../../src/core/tickets";
import { user } from "../../src/db/auth-schema";
import { systemDb } from "../../src/db/client";
import { draftReviews, drafts, type Outcome } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { alertAutonomy } from "../../src/worker/autonomy-alert";
import { createOrg, joinOrg, signedInUser } from "../helpers/auth";
import { earn, readyDraft } from "../helpers/autonomy";
import { queuedJobs, resetDb } from "../helpers/db";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
beforeEach(resetDb);

const some = (n: number, outcome: Outcome, critical = false): Review[] => Array.from({ length: n }, () => ({ outcome, critical }));
const org = "org_a";

test("eligibility needs 50 reviews, 95% good", () => {
  expect(eligibility(some(49, "unchanged"))).toMatchObject({ eligible: false, reviewed: 49, missing: ["1 more reviewed drafts"] });
  expect(eligibility([...some(47, "minor"), ...some(3, "major")])).toMatchObject({ eligible: false, goodRate: 0.94 });
  expect(eligibility([...some(48, "unchanged"), ...some(2, "rejected")])).toMatchObject({ eligible: true, goodRate: 0.96, missing: [] });
  expect(eligibility([])).toMatchObject({ eligible: false, reviewed: 0 });
});

test("one critical error blocks eligibility until 50 newer reviews", () => {
  const mistake = some(1, "minor", true);
  expect(eligibility([...some(49, "unchanged"), ...mistake])).toMatchObject({ eligible: false, critical: 1 });
  expect(eligibility([...some(50, "unchanged"), ...mistake]).eligible).toBe(true);
});

test("a slow decline crosses the 40-reply window and falls back; one critical error does at once", () => {
  // One bad reply in every ten: never many together.
  const decline = (n: number) => Array.from({ length: n }, (_, i): Review => ({ outcome: i % 10 ? "unchanged" : "major", critical: false }));
  expect(shouldFallBack(decline(30)).fallBack).toBe(false);
  expect(shouldFallBack(decline(31)).fallBack).toBe(true);
  expect(shouldFallBack([...some(37, "unchanged"), ...some(3, "rejected"), ...some(9, "major")]).fallBack).toBe(false);
  expect(shouldFallBack(some(4, "unchanged").map((r) => ({ ...r, reopened: true }))).fallBack).toBe(true);
  expect(shouldFallBack([...some(5, "unchanged"), ...some(1, "unchanged", true)]).fallBack).toBe(true);
});

test("what a teammate does with a draft counts as its review, and an admin's own review wins", async () => {
  const reply = async (bodyText: string) => {
    const d = await readyDraft();
    await withTenant(org, (tx) => replyToTicket(tx, org, { ticketId: d.ticketId, userId: "u1", bodyText, draftId: d.draftId, lastSeenMessageId: d.messageId, now: new Date() }));
    return d;
  };
  const body = "Exports stop at 50,000 rows.";
  await reply(body);
  await reply(`${body}!`);
  const { draftId } = await reply("Something else entirely");
  const thrown = await readyDraft();
  await withTenant(org, (tx) => discardDraft(tx, org, thrown.draftId, "u1"));
  const outcomes = async () => (await withTenant(org, (tx) => listReviews(tx, org, "how_to", AGENT_VERSION))).map((r) => r.outcome);
  expect((await outcomes()).sort()).toEqual(["major", "minor", "rejected", "unchanged"]);
  await withTenant(org, async (tx) => {
    const { reviewDraft } = await import("../../src/core/autonomy");
    await reviewDraft(tx, org, "admin", draftId, { outcome: "minor", critical: false });
  });
  expect((await outcomes()).sort()).toEqual(["minor", "minor", "rejected", "unchanged"]);
});

test("reviews of another model or prompt, another type, or blocked drafts do not count", async () => {
  await earn(org, 50);
  const count = async (type = "how_to", version = AGENT_VERSION) => (await withTenant(org, (tx) => listReviews(tx, org, type, version))).length;
  expect(await count()).toBe(50);
  expect(await count("how_to", "older")).toBe(0);
  expect(await count("bug")).toBe(0);
  await withTenant(org, (tx) => tx.update(drafts).set({ checks: { pass: false, claims: [] } }));
  expect(await count()).toBe(0);
  await expect(withTenant(org, (tx) => allowAuto(tx, org, "u1", "how_to", AGENT_VERSION))).rejects.toThrow();
});

test("only an admin can switch it on, only when earned, and only for types that allow it; anyone can stop it", async () => {
  const owner = await signedInUser("owner@acme.com"), { id } = await createOrg(owner, "acme");
  const member = await joinOrg(owner, id, "m@acme.com", "member");
  const form = (values: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(values)) f.set(k, v); return f; };
  const auto = (ticketType = "how_to") => setModeAction(form({ ticketType, mode: "auto" }));
  const mode = () => withTenant(id, (tx) => getMode(tx, id, "how_to"));
  // tests/auth/two-factor.test.ts covers an admin without it.
  await systemDb.update(user).set({ twoFactorEnabled: true });
  request.headers = owner.headers;
  await expect(auto()).rejects.toThrow();
  await earn(id, 50);
  await earn(id, 50, "billing");
  await expect(auto("billing")).rejects.toThrow(/needs a person/);
  request.headers = member.headers;
  await expect(auto()).rejects.toThrow(/permission/);
  request.headers = owner.headers;
  await auto();
  expect(await mode()).toBe("auto");
  request.headers = member.headers;
  await stopAllAction();
  expect(await mode()).toBe("approve");
  const [draft] = await withTenant(id, (tx) => tx.select().from(drafts).limit(1));
  await expect(reviewDraftAction(form({ draftId: draft.id, outcome: "major", critical: "on" }))).rejects.toThrow(/permission/);
  request.headers = owner.headers;
  await reviewDraftAction(form({ draftId: draft.id, outcome: "major", critical: "on" }));
  expect(await withTenant(id, (tx) => tx.select().from(draftReviews).where(eq(draftReviews.draftId, draft.id)))).toMatchObject([{ outcome: "major", critical: true }]);
  expect((await withTenant(id, (tx) => compareDrafts(tx, id))).filter((d) => d.critical)).toHaveLength(1);

  const send = vi.fn(async () => {});
  await alertAutonomy({ orgId: id, ticketType: "how_to", reason: "Because." }, { send });
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: "owner@acme.com", subject: "Automatic replies are off for How-to" }));
});

test("switching off and on again is recorded, and nobody is alerted for their own change", async () => {
  await earn(org, 50);
  await withTenant(org, async (tx) => {
    await allowAuto(tx, org, "u1", "how_to", AGENT_VERSION);
    await setMode(tx, org, "u1", "how_to", "approve");
  });
  expect(await queuedJobs("autonomy-alert")).toEqual([]);
});
