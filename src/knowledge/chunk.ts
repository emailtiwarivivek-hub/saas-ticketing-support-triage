const MAX = 1500;

/** Splits Markdown at headings, then paragraphs. `heading` is the path, such as "Exporting data > Limits". */
export function chunk(text: string): { heading: string; text: string }[] {
  const chunks: { heading: string; text: string }[] = [];
  const path: string[] = [];
  let paragraphs: string[] = [], lines: string[] = [], inCode = false;

  const endParagraph = () => { if (lines.length) paragraphs.push(lines.join("\n")); lines = []; };
  const endSection = () => {
    endParagraph();
    const heading = path.filter(Boolean).join(" > ");
    let current = "";
    for (const part of paragraphs.flatMap(splitLong)) {
      if (current && current.length + 2 + part.length > MAX) { chunks.push({ heading, text: current }); current = ""; }
      current += (current ? "\n\n" : "") + part;
    }
    if (current) chunks.push({ heading, text: current });
    paragraphs = [];
  };

  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) inCode = !inCode;
    const heading = inCode ? null : /^(#{1,6})\s+(.+?)[\s#]*$/.exec(line);
    if (heading) {
      endSection();
      path.length = Math.min(path.length, heading[1].length - 1);
      path[heading[1].length - 1] = heading[2];
    } else if (line.trim() || inCode) lines.push(line.trimEnd());
    else endParagraph();
  }
  endSection();
  return chunks;
}

function splitLong(paragraph: string): string[] {
  const parts: string[] = [];
  let rest = paragraph;
  while (rest.length > MAX) {
    const window = rest.slice(0, MAX);
    // Prefer a sentence end, then a space, then a hard cut.
    const cut = [window.lastIndexOf(". ") + 1, window.lastIndexOf("\n"), window.lastIndexOf(" ")].find((i) => i > MAX / 2) ?? MAX;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}
