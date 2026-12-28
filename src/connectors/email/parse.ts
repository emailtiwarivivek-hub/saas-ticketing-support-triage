import { z } from "zod";
import type { NewAttachment } from "../../core/tickets";
import { env } from "../../env";
import { htmlToText } from "../../html";

export type InboundEmail = {
  orgSlug: string; replyToken: string | null; fromEmail: string; fromName: string; subject: string; bodyText: string;
  messageId: string | null; references: string[]; isAutomated: boolean; attachments: NewAttachment[];
};

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const text = z.string().nullish().transform((s) => s ?? "");

/** The only fields needed to store an email: who it is for, and the provider's ID for it. */
export const envelope = z.object({ OriginalRecipient: z.string().min(1), MessageID: z.string().min(1) });

const payloadSchema = envelope.extend({
  FromFull: z.object({ Email: z.string().trim().regex(/^[^\s@,;<>"]+@[^\s@,;<>"]+$/), Name: text }),
  Subject: text,
  TextBody: text,
  HtmlBody: text,
  Headers: z.array(z.object({ Name: z.string(), Value: z.string() })).nullish(),
  Attachments: z.array(z.object({ Name: text, Content: z.string(), ContentType: text })).nullish(),
});

/** Reads `{slug}@domain` or `{slug}+{replyToken}@domain`. */
export function parseRecipient(address: string): { orgSlug: string; replyToken: string | null } | null {
  const [local, domain, ...rest] = address.trim().toLowerCase().split("@");
  if (!local || domain !== env.INBOUND_DOMAIN || rest.length) return null;
  const [orgSlug, replyToken] = local.split("+");
  return { orgSlug, replyToken: replyToken || null };
}

export function parsePostmark(payload: unknown): InboundEmail {
  const p = payloadSchema.parse(payload);
  const recipient = parseRecipient(p.OriginalRecipient);
  if (!recipient)
    throw new z.ZodError([{ code: "custom", path: ["OriginalRecipient"], message: "Not an inbound address", input: undefined }]);
  const header = (name: string) =>
    p.Headers?.find((h) => h.Name.toLowerCase() === name)?.Value.trim() ?? "";
  const ids = (value: string) => value.match(/<[^<>\s]+>/g) ?? [];

  const attachments: NewAttachment[] = [];
  const notes: string[] = [];
  for (const a of p.Attachments ?? []) {
    const filename = a.Name || "attachment";
    const content = Buffer.from(a.Content, "base64");
    if (content.length > MAX_ATTACHMENT_BYTES)
      notes.push(`[Attachment not saved: "${filename}" is larger than 10 MB]`);
    else attachments.push({ filename, contentType: a.ContentType || "application/octet-stream", content });
  }

  // The full text is used, not the provider's stripped reply, so nothing the customer wrote is hidden.
  const body = p.TextBody.trim() || htmlToText(p.HtmlBody, HTML) || "(empty message)";
  const autoSubmitted = header("auto-submitted").toLowerCase();
  return {
    ...recipient,
    fromEmail: p.FromFull.Email.trim().toLowerCase(),
    fromName: p.FromFull.Name.trim() || p.FromFull.Email.trim(),
    subject: p.Subject.replace(/\s+/g, " ").trim().slice(0, 500) || "(no subject)",
    bodyText: [body, ...notes].join("\n\n"),
    messageId: ids(header("message-id"))[0] ?? null,
    references: [...ids(header("in-reply-to")), ...ids(header("references"))],
    isAutomated: (autoSubmitted !== "" && autoSubmitted !== "no")
      || ["bulk", "junk", "auto_reply"].includes(header("precedence").toLowerCase()),
    attachments,
  };
}

const HTML = {
  selectors: [{ selector: "img", format: "skip" }, { selector: "a", options: { hideLinkHrefIfSameAsText: true } }],
};
