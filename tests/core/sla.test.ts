import { applyStatus, changePriority, startSla } from "../../src/core/sla";

const t0 = new Date("2027-01-04T09:00:00Z");
const min = (n: number) => new Date(t0.getTime() + n * 60_000);

test("urgent targets", () => expect(startSla("urgent", t0)).toEqual({
  firstResponseDueAt: min(60), firstRespondedAt: null, resolutionDueAt: min(480), pausedAt: null }));

test("pending time does not count", () => {
  const paused = applyStatus(startSla("urgent", t0), "pending", min(10));
  const resumed = applyStatus(paused, "open", min(130));
  expect(resumed.resolutionDueAt).toEqual(min(600));
  expect(resumed.firstResponseDueAt).toEqual(min(180));
  expect(resumed.pausedAt).toBeNull();
});

test("solved then reopened also excludes the gap", () => {
  const solved = applyStatus(startSla("urgent", t0), "solved", min(10));
  expect(applyStatus(solved, "open", min(20)).resolutionDueAt).toEqual(min(490));
});

test("pending then solved keeps the original pause", () => {
  const p = applyStatus(startSla("urgent", t0), "pending", min(10));
  expect(applyStatus(p, "solved", min(50)).pausedAt).toEqual(min(10));
});

test("priority change shifts by the difference in targets", () => {
  const changed = changePriority(startSla("normal", t0), "normal", "urgent");
  expect(changed.resolutionDueAt).toEqual(min(480));
  expect(changed.firstResponseDueAt).toEqual(min(60));
});

test("a met first response keeps its original target", () => {
  const met = { ...startSla("normal", t0), firstRespondedAt: min(5) };
  expect(changePriority(met, "normal", "urgent").firstResponseDueAt).toEqual(min(480));
});
