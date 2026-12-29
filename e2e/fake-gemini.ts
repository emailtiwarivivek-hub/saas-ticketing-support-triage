import type { Content } from "@google/genai";
import http from "node:http";
import type { ModelAnswer } from "../src/agent/client";
import { brief, calls, json, text, triaged } from "../tests/helpers/model";
import { FAKE_GEMINI_PORT } from "./env";

type Request = { contents: Content[]; tools?: { functionDeclarations?: { name: string }[] }[]; generationConfig?: { responseJsonSchema?: { properties: object } } };

/** Stands in for the Gemini API, so browser tests cost nothing and give the same answers every time. */
function answer({ contents, tools, generationConfig }: Request): ModelAnswer {
  const schema = generationConfig?.responseJsonSchema;
  if (schema) {
    const asked = JSON.stringify(contents);
    if ("sentiment" in schema.properties) return json(triaged(asked.includes("import crashes") ? { type: "bug", summary: "The import crashes." }
      : asked.includes("mug arrived broken") ? { type: "damaged_or_missing", summary: "The mug arrived broken." }
      : asked.includes("access to the wiki") ? { type: "access_request", summary: "Wants to edit the wiki." } : {}));
    if ("temporary" in schema.properties) return json({ system: "Wiki", level: "Edit", reason: "I write our onboarding pages", temporary: false, endDate: "" });
    if ("orderNumber" in schema.properties) return json({ orderNumber: "#1042" });
    if ("issue" in schema.properties) return json({ reason: "Both describe the import crash.", issue: "1" });
    if ("claims" in schema.properties) return json({ claims: [{ text: "Exports stop at 50,000 rows", supported: true, reason: "Stated in Limits." }] });
    return json(brief({ problem: "Exports fail and the customer is upset.", customerWants: "A call from a person", nextStep: "Offer a call.",
      evidence: [{ quote: "speak to a person", sourceId: "conversation" }] }));
  }
  const found = contents.at(-1)!.parts![0].functionResponse?.response?.result;
  if (tools?.some((t) => t.functionDeclarations?.some((f) => f.name === "propose_refund"))) {
    if (found === undefined) return calls(["get_order", { orderNumber: "#1042" }]);
    const item = /Item (\d+)/.exec(JSON.stringify(found))?.[1];
    if (item) return calls(["propose_refund", { orderNumber: "#1042", items: [{ item, quantity: 1 }], reason: "The mug arrived broken." }]);
    return text("Hi Dana, I am sorry about the mug. The team will look at it.");
  }
  if (found === undefined && tools?.some((t) => t.functionDeclarations?.some((f) => f.name === "propose_action")))
    return calls(["propose_action", { action: "create_issue", reason: "The customer describes a defect.", params: {
      title: "Import crashes on large files", steps: "Import a file of 10 MB", expected: "The file is imported", actual: "The page crashes", environment: "" } }]);
  if (found === undefined) return calls(["search_knowledge", { query: "export limit" }]);
  if (!Array.isArray(found)) return text("Which file are you exporting?");
  return text(`Hi Dana, exports stop at 50,000 rows. [[${found[0].passages[0].id}]]`);
}

http.createServer(async (req, res) => {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  const { content } = answer(JSON.parse(Buffer.concat(parts).toString()));
  res.setHeader("content-type", "application/json").end(JSON.stringify({
    candidates: [{ content, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200 } }));
}).listen(FAKE_GEMINI_PORT, "127.0.0.1");
