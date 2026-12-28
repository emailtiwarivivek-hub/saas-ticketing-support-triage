import type { Priority, Status } from "./types";

export type SlaState = {
  firstResponseDueAt: Date; firstRespondedAt: Date | null; resolutionDueAt: Date; pausedAt: Date | null;
};

const TARGET_MINUTES: Record<Priority, { firstResponse: number; resolution: number }> = {
  urgent: { firstResponse: 60, resolution: 480 },
  high: { firstResponse: 240, resolution: 1440 },
  normal: { firstResponse: 480, resolution: 4320 },
  low: { firstResponse: 1440, resolution: 10080 },
};

const addMs = (d: Date, ms: number) => new Date(d.getTime() + ms);
const addMinutes = (d: Date, minutes: number) => addMs(d, minutes * 60_000);

export function startSla(priority: Priority, createdAt: Date): SlaState {
  const target = TARGET_MINUTES[priority];
  return {
    firstResponseDueAt: addMinutes(createdAt, target.firstResponse),
    firstRespondedAt: null,
    resolutionDueAt: addMinutes(createdAt, target.resolution),
    pausedAt: null,
  };
}

/** The clock stops while a ticket is pending or solved. */
export function applyStatus(sla: SlaState, to: Status, now: Date): SlaState {
  if (to === "pending" || to === "solved") return { ...sla, pausedAt: sla.pausedAt ?? now };
  if (!sla.pausedAt) return sla;
  const gap = now.getTime() - sla.pausedAt.getTime();
  return {
    ...sla,
    firstResponseDueAt: sla.firstRespondedAt ? sla.firstResponseDueAt : addMs(sla.firstResponseDueAt, gap),
    resolutionDueAt: addMs(sla.resolutionDueAt, gap),
    pausedAt: null,
  };
}

export function changePriority(sla: SlaState, from: Priority, to: Priority): SlaState {
  const a = TARGET_MINUTES[from], b = TARGET_MINUTES[to];
  return {
    ...sla,
    firstResponseDueAt: sla.firstRespondedAt
      ? sla.firstResponseDueAt : addMinutes(sla.firstResponseDueAt, b.firstResponse - a.firstResponse),
    resolutionDueAt: addMinutes(sla.resolutionDueAt, b.resolution - a.resolution),
  };
}
