/** "Reply due in 2h", "Resolution overdue 3d", or "" while the clock is stopped. */
export function dueText(kind: string, dueAt: Date | null, now: Date): string {
  if (!dueAt) return "";
  const minutes = Math.floor(Math.abs(dueAt.getTime() - now.getTime()) / 60_000);
  const span = minutes < 60 ? `${minutes}m` : minutes < 2880 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
  return dueAt > now ? `${kind} due in ${span}` : `${kind} overdue ${span}`;
}
