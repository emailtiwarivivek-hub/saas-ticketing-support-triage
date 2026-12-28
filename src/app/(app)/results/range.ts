export const DAYS = [7, 30, 90] as const;

/** Only the listed periods, so a link can never ask for something unexpected. */
export function rangeFrom(days: unknown): { days: number; from: Date; to: Date } {
  const chosen = DAYS.find((d) => String(d) === days) ?? 30, to = new Date();
  return { days: chosen, from: new Date(to.getTime() - chosen * 86_400_000), to };
}
