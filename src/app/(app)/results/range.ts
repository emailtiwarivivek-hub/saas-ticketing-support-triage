export const DAYS = [7, 30, 90] as const;

const SOURCES = ["native", "zendesk"] as const;

/** Only the listed periods and sources, so a link can never ask for something unexpected. */
export function rangeFrom({ days, source }: { days?: unknown; source?: unknown }) {
  const chosen = DAYS.find((d) => String(d) === days) ?? 30, to = new Date();
  const from = SOURCES.find((s) => s === source);
  return { days: chosen, query: `days=${chosen}${from ? `&source=${from}` : ""}`, source: from, from: new Date(to.getTime() - chosen * 86_400_000), to };
}
