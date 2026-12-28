import { and, eq, isNotNull, sql } from "drizzle-orm";
import { autonomySettings, draftReviews, drafts, messages, resolutions, type Mode, type Outcome } from "../db/schema";
import type { Tx } from "../db/tenant";
import { enqueue } from "../worker/queue";
import { audit, type Actor } from "./audit";
import { MINOR_EDIT } from "./edit-ratio";
import { ConflictError, NotFoundError } from "./errors";

export type Review = { outcome: Outcome | null; critical: boolean; reopened?: boolean };
const NEEDED = 50, GOOD_RATE = 0.95, WATCHED = 40, MAX_BAD = 3;
const isGood = (r: Review) => (r.outcome === "unchanged" || r.outcome === "minor") && !r.reopened;

/** Whether drafts of one type were good enough, for long enough, to go out alone. `reviews` are newest first. */
export function eligibility(reviews: Review[]): { eligible: boolean; reviewed: number; goodRate: number; critical: number; missing: string[] } {
  const last = reviews.slice(0, NEEDED), reviewed = last.length;
  const goodRate = reviewed ? last.filter(isGood).length / reviewed : 0, critical = last.filter((r) => r.critical).length;
  const missing = [
    ...(reviewed < NEEDED ? [`${NEEDED - reviewed} more reviewed drafts`] : []),
    ...(reviewed && goodRate < GOOD_RATE ? [`at least ${GOOD_RATE * 100}% good drafts`] : []),
    ...(critical ? [`no serious mistake in the last ${NEEDED}`] : []),
  ];
  return { eligible: !missing.length, reviewed, goodRate, critical, missing };
}

/** Whether automatic replies have become too bad to go on. `recent` are newest first. */
export function shouldFallBack(recent: Review[]): { fallBack: boolean; reason?: string } {
  const last = recent.slice(0, WATCHED), bad = last.filter((r) => !isGood(r)).length;
  if (last.some((r) => r.critical)) return { fallBack: true, reason: "A reviewer found a serious mistake in an automatic reply." };
  if (bad > MAX_BAD) return { fallBack: true, reason: `${bad} of the last ${last.length} checked automatic replies were not good enough.` };
  return { fallBack: false };
}

/** Shadow until an admin decides otherwise, also for tickets without a type. */
export async function getMode(tx: Tx, orgId: string, ticketType: string | null): Promise<Mode> {
  return (ticketType && (await getModes(tx, orgId)).get(ticketType)) || "shadow";
}

export async function getModes(tx: Tx, orgId: string): Promise<Map<string, Mode>> {
  const rows = await tx.select().from(autonomySettings).where(eq(autonomySettings.orgId, orgId));
  return new Map(rows.map((r) => [r.ticketType, r.mode]));
}

const thisType = (orgId: string, ticketType: string) => and(eq(autonomySettings.orgId, orgId), eq(autonomySettings.ticketType, ticketType));

/** Locked, so switching automatic replies off waits for a reply being sent now, and the next one sees that it is off. */
export async function lockMode(tx: Tx, orgId: string, ticketType: string) {
  const [row] = await tx.select().from(autonomySettings).where(thisType(orgId, ticketType)).for("update");
  return row ?? null;
}

export const setMode = (tx: Tx, orgId: string, userId: string, ticketType: string, mode: Exclude<Mode, "auto">): Promise<void> =>
  changeMode(tx, orgId, ticketType, mode, { type: "user", id: userId });

/** The caller checks that the user is an admin and that the pack allows this type. */
export async function allowAuto(tx: Tx, orgId: string, userId: string, ticketType: string, agentVersion: string): Promise<void> {
  if (!eligibility(await listReviews(tx, orgId, ticketType, agentVersion)).eligible) throw new ConflictError();
  await changeMode(tx, orgId, ticketType, "auto", { type: "user", id: userId }, { agentVersion });
}

async function changeMode(tx: Tx, orgId: string, ticketType: string, mode: Mode, actor: Actor, more: { agentVersion?: string; reason?: string } = {}) {
  const from = (await lockMode(tx, orgId, ticketType))?.mode ?? "shadow";
  if (from === mode) return;
  const set = { mode, changedAt: new Date(), agentVersion: more.agentVersion ?? "" };
  await tx.insert(autonomySettings).values({ orgId, ticketType, ...set })
    .onConflictDoUpdate({ target: [autonomySettings.orgId, autonomySettings.ticketType], set });
  // Replies already waiting are stopped too, and stay as drafts.
  if (from === "auto") await tx.update(drafts).set({ autoSendAt: null })
    .where(and(eq(drafts.orgId, orgId), eq(drafts.ticketType, ticketType), isNotNull(drafts.autoSendAt)));
  await audit(tx, orgId, null, actor, "autonomy.changed", { ticketType, from, to: mode, ...(more.reason && { reason: more.reason }) });
}

/** Newest first. Drafts that our own check blocked could never go out alone, so they do not count. */
export async function listReviews(tx: Tx, orgId: string, ticketType: string, agentVersion: string): Promise<Review[]> {
  const { rows } = await tx.execute<Review>(sql`
    select r.outcome, r.critical from ${draftReviews} r join ${drafts} d on d.org_id = r.org_id and d.id = r.draft_id
    where r.org_id = ${orgId} and d.ticket_type = ${ticketType} and d.agent_version = ${agentVersion} and (d.checks->>'pass')::boolean
    order by r.created_at desc limit ${NEEDED}`);
  return rows;
}

/** Returns to approval when automatic replies got worse, or were earned by another model or other prompts. Returns whether it did. */
export async function fallBackIfNeeded(tx: Tx, orgId: string, ticketType: string, agentVersion?: string): Promise<boolean> {
  const setting = await lockMode(tx, orgId, ticketType);
  if (setting?.mode !== "auto") return false;
  // Only replies sent since it was switched on, or an old mistake would switch it off again at once.
  const { rows } = await tx.execute<Review>(sql`
    select r.outcome, coalesce(r.critical, false) as critical, came_back as reopened
    from ${drafts} d join ${messages} m on m.org_id = d.org_id and m.id = d.sent_message_id
      left join ${draftReviews} r on r.org_id = d.org_id and r.draft_id = d.id
      cross join lateral (select exists (select 1 from ${resolutions} x
        where x.org_id = d.org_id and x.ticket_id = d.ticket_id and x.state = 'reopened') as came_back) c
    where d.org_id = ${orgId} and d.ticket_type = ${ticketType} and m.author_user_id is null
      and m.created_at >= ${setting.changedAt.toISOString()}::timestamptz and (r.id is not null or (d.sampled and came_back))
    order by m.created_at desc limit ${WATCHED}`);
  const reason = agentVersion !== undefined && agentVersion !== setting.agentVersion
    ? "The AI model or its instructions changed, so its drafts must be reviewed again." : shouldFallBack(rows).reason;
  if (!reason) return false;
  await changeMode(tx, orgId, ticketType, "approve", { type: "system", id: null }, { reason });
  await enqueue(tx, "autonomy-alert", { orgId, ticketType, reason });
  return true;
}

/** Learns from what a teammate did with a draft: `ratio` is how much they changed it, or null when they threw it away. */
export async function recordUse(tx: Tx, orgId: string, draftId: string, userId: string, ratio: number | null): Promise<void> {
  const outcome = ratio === null ? "rejected" : ratio === 0 ? "unchanged" : ratio <= MINOR_EDIT ? "minor" : "major";
  // An admin's own review says more.
  await tx.insert(draftReviews).values({ orgId, draftId, reviewerId: userId, outcome }).onConflictDoNothing();
}

export async function reviewDraft(
  tx: Tx, orgId: string, userId: string, draftId: string, review: { outcome: Outcome; critical: boolean },
): Promise<void> {
  const [draft] = await tx.select({ ticketType: drafts.ticketType, ticketId: drafts.ticketId }).from(drafts)
    .where(and(eq(drafts.orgId, orgId), eq(drafts.id, draftId)));
  if (!draft) throw new NotFoundError("Draft");
  const set = { reviewerId: userId, ...review };
  await tx.insert(draftReviews).values({ orgId, draftId, ...set }).onConflictDoUpdate({ target: [draftReviews.orgId, draftReviews.draftId], set });
  await audit(tx, orgId, draft.ticketId, { type: "user", id: userId }, "draft.reviewed", { draftId, ...review });
  if (draft.ticketType) await fallBackIfNeeded(tx, orgId, draft.ticketType);
}
