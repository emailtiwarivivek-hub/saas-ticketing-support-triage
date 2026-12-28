import { ZodError } from "zod";
import { parsePostmark, parseRecipient } from "../../src/connectors/email/parse";
import { fixture } from "../helpers/fixtures";

const headers = (...pairs: [string, string][]) => ({ Headers: pairs.map(([Name, Value]) => ({ Name, Value })) });

test("reads a plain email", () => {
  expect(parsePostmark(fixture("new"))).toEqual({
    orgSlug: "acme", replyToken: null, fromEmail: "dana@x.com", fromName: "Dana Reyes",
    subject: "Export fails for large files", bodyText: "The export stops at 50,000 rows.\n\nDana",
    messageId: "<new-1@x.com>", references: [], isAutomated: false, attachments: [],
  });
});

test("reads the reply token and references, and keeps the full text", () => {
  const email = parsePostmark(fixture("reply", {}, "ABC123"));
  expect(email).toMatchObject({ orgSlug: "acme", replyToken: "abc123" });
  expect(email.references).toContain("<new-1@x.com>");
  expect(email.bodyText).toContain("> Thanks, can you try again?");
});

test("only addresses at our domain are accepted", () => {
  expect(parseRecipient("Acme@INBOUND.localhost")).toEqual({ orgSlug: "acme", replyToken: null });
  for (const bad of ["acme@evil.com", "acme", "@inbound.localhost", "a@b@inbound.localhost"])
    expect(parseRecipient(bad)).toBeNull();
  expect(() => parsePostmark(fixture("new", { OriginalRecipient: "acme@evil.com" }))).toThrow(ZodError);
});

test("HTML-only mail becomes readable text without script or style content", () => {
  const { bodyText } = parsePostmark(fixture("html-only"));
  expect(bodyText).toBe("Hello team,\n\nthe export & import fail.");
});

test("hostile HTML is handled quickly", () => {
  const started = Date.now();
  for (const html of ["<div>".repeat(100_000) + "x", "<a <b ".repeat(100_000), "&lt;".repeat(200_000), "<table>".repeat(20_000),
    "<div></x>".repeat(200_000), "<div>".repeat(200_000) + "</div>".repeat(200_000), "<div>".repeat(4_900).concat("</div>".repeat(4_900)).repeat(30)])
    expect(parsePostmark(fixture("html-only", { HtmlBody: html })).bodyText).toBeTypeOf("string");
  expect(Date.now() - started).toBeLessThan(3000);
});

test("missing subject, name and body get readable stand-ins", () => {
  expect(parsePostmark(fixture("no-subject")).subject).toBe("(no subject)");
  expect(parsePostmark(fixture("new", { FromFull: { Email: "D@X.com" }, TextBody: null, HtmlBody: null })))
    .toMatchObject({ fromEmail: "d@x.com", fromName: "D@X.com", bodyText: "(empty message)" });
});

test("a sender field holding several addresses is refused", () => {
  expect(() => parsePostmark(fixture("new", { FromFull: { Email: "a@x.com,b@y.com" } }))).toThrow(ZodError);
});

test("automated mail is recognised", () => {
  expect(parsePostmark(fixture("out-of-office")).isAutomated).toBe(true);
  const auto = (...h: [string, string][]) => parsePostmark(fixture("new", headers(...h))).isAutomated;
  expect(auto(["precedence", "Bulk"])).toBe(true);
  expect(auto(["Auto-Submitted", "no"])).toBe(false);
  expect(auto()).toBe(false);
});

test("an attachment over 10 MB is replaced by a visible line naming the file", () => {
  const big = { Name: "video.mp4", ContentType: "video/mp4", Content: Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64") };
  const small = { Name: "a.txt", ContentType: "text/plain", Content: Buffer.from("hi").toString("base64") };
  const email = parsePostmark(fixture("new", { Attachments: [big, small] }));
  expect(email.attachments).toEqual([{ filename: "a.txt", contentType: "text/plain", content: Buffer.from("hi") }]);
  expect(email.bodyText).toContain("The export stops");
  expect(email.bodyText).toContain('"video.mp4" is larger than 10 MB');
});
