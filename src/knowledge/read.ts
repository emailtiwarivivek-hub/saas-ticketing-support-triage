import { execFile } from "node:child_process";
import { htmlToText } from "../html";
import { ImportError } from "./fetch-url";

/** Turns a web page into Markdown headings and plain paragraphs, without menus and footers. */
export function readHtml(html: string): { title: string; text: string } {
  const main = ["main", "article"].find((tag) => new RegExp(`<${tag}[\\s>]`, "i").test(html)) ?? "body";
  const skip = ["img", "nav", "header", "footer", "aside", "form", "button", "svg", "noscript"].map((selector) => ({ selector, format: "skip" }));
  const text = htmlToText(html, {
    baseElements: { selectors: [main] },
    formatters: {
      markdownHeading: (el, walk, builder) => {
        builder.openBlock({ leadingLineBreaks: 2 });
        builder.addLiteral(`${"#".repeat(Number(el.name?.[1]))} `);
        walk(el.children, builder);
        builder.closeBlock({ trailingLineBreaks: 2 });
      },
    },
    selectors: [
      ...skip,
      { selector: "a", options: { ignoreHref: true } },
      ...[1, 2, 3, 4, 5, 6].map((n) => ({ selector: `h${n}`, format: "markdownHeading" })),
    ],
  });
  const title = htmlToText(/<title[^>]*>([^<]*)/i.exec(html)?.[1] ?? "", {}).slice(0, 300);
  return { title, text };
}

/** Read in a separate process without our secrets, because a small hostile PDF can take all time and memory of the process that opens it. */
export async function readPdf(content: Buffer, timeoutMs = 30_000): Promise<string> {
  const pages = await new Promise<string[]>((resolve, reject) => {
    const child = execFile(process.execPath, ["--max-old-space-size=512", "src/knowledge/pdf-text.mjs"],
      { timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 50_000_000, env: { NODE_ENV: "production", SystemRoot: process.env.SystemRoot } },
      (error, stdout) => {
        if (error) reject(new ImportError(error.killed ? "This PDF takes too long to read" : "This PDF could not be opened"));
        else resolve(JSON.parse(stdout));
      });
    // It may stop before it has read everything. The callback above reports that.
    child.stdin!.on("error", () => {}).end(content);
  });
  const text = pages.map((p) => p.trim()).filter(Boolean).join("\n\n");
  if (!text) throw new ImportError("No readable text found");
  return text;
}
