type Node = { type: string; text?: string; attrs?: object; marks?: { type: string; attrs?: object }[]; content?: Node[] };

/** Jira stores text as a tree. Reads the little Markdown we write: bold, links, lists and code blocks. */
export function toDocument(text: string): { type: "doc"; version: 1; content: Node[] } {
  const content: Node[] = [], lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length;) {
    if (!lines[i].trim()) { i++; continue; }
    const fence = /^\s*```(\S*)/.exec(lines[i]);
    if (fence) {
      const code: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      content.push({ type: "codeBlock", ...(fence[1] && { attrs: { language: fence[1] } }), ...(code.join("\n") && { content: [{ type: "text", text: code.join("\n") }] }) });
      continue;
    }
    const list = LISTS.find((l) => l.item.test(lines[i]));
    if (list) {
      const items: string[] = [];
      for (; i < lines.length && list.item.test(lines[i]); i++) items.push(lines[i].replace(list.item, ""));
      content.push({ type: list.type, content: items.map((t) => ({ type: "listItem", content: [paragraph([t])] })) });
      continue;
    }
    const own: string[] = [];
    for (; i < lines.length && lines[i].trim() && !/^\s*```/.test(lines[i]) && !LISTS.some((l) => l.item.test(lines[i])); i++) own.push(lines[i]);
    content.push(paragraph(own));
  }
  return { type: "doc", version: 1, content };
}
const LISTS = [{ type: "bulletList", item: /^\s*[-*•]\s+/ }, { type: "orderedList", item: /^\s*\d+[.)]\s+/ }];

const paragraph = (lines: string[]): Node => ({ type: "paragraph", content: lines.flatMap((l, i) => [...(i ? [{ type: "hardBreak" }] : []), ...inline(l)]) });
function inline(line: string): Node[] {
  return line.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^\s)]+\))/).filter(Boolean).map((part) => {
    const bold = /^\*\*([^*]+)\*\*$/.exec(part), link = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(part);
    return bold ? { type: "text", text: bold[1], marks: [{ type: "strong" }] } : link ? { type: "text", text: link[1], marks: [{ type: "link", attrs: { href: link[2] } }] } : { type: "text", text: part };
  });
}
