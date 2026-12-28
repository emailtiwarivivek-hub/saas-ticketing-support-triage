/** At most this much change counts as a minor edit. */
export const MINOR_EDIT = 0.1;

/** How much a teammate changed a draft: 0 is unchanged, 1 is a full rewrite. Whitespace is ignored. */
export function editRatio(draft: string, sent: string): number {
  const a = [...draft.replace(/\s+/g, "")], b = [...sent.replace(/\s+/g, "")];
  const longest = Math.max(a.length, b.length);
  if (!longest) return 0;
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const x = a.slice(start, endA), y = b.slice(start, endB);
  // shortcut: past about 5,000 changed characters each, count the change as total rather than hold up the server.
  if (x.length * y.length > 25_000_000) return Math.max(x.length, y.length) / longest;
  let row = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const next = [i];
    for (let j = 1; j <= y.length; j++)
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    row = next;
  }
  return row[y.length] / longest;
}
