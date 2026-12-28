import { convert, type HtmlToTextOptions } from "html-to-text";

const MAX_LENGTH = 5_000_000, MAX_DEPTH = 5_000;
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

/** Turns untrusted HTML into text. The parser's time grows with the square of nesting depth, so absurd nesting gets a plain tag strip. */
export function htmlToText(html: string, options: HtmlToTextOptions): string {
  const input = html.slice(0, MAX_LENGTH);
  if (isTooDeep(input)) return input.replace(/<[^<>]*>/g, " ").replace(/[^\S\n]+/g, " ").trim();
  // Deeply nested HTML would otherwise exhaust the stack.
  return convert(input, { wordwrap: false, limits: { maxDepth: 200, maxInputLength: MAX_LENGTH }, ...options }).trim();
}

function isTooDeep(html: string): boolean {
  const open: string[] = [];
  for (const [, slash, rawName] of html.matchAll(/<(\/?)([a-z][^\s<>/]*)/gi)) {
    const name = rawName.toLowerCase();
    if (!slash && !VOID.has(name)) open.push(name);
    // Other closing tags are ignored, so the depth can only be overestimated.
    else if (slash && open.at(-1) === name) open.pop();
    if (open.length > MAX_DEPTH) return true;
  }
  return false;
}
