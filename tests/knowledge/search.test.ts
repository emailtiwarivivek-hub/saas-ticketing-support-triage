import { eq } from "drizzle-orm";
import { knowledgeChunks, knowledgeDocs } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { importDoc } from "../../src/knowledge/import";
import { searchKnowledge } from "../../src/knowledge/search";
import { ImportError } from "../../src/knowledge/fetch-url";
import { importDocJob } from "../../src/worker/import-doc";
import { queuedJobs, resetDb } from "../helpers/db";

beforeEach(resetDb);

const HELP = `# Exporting data
## Limits
CSV exports are limited to 50,000 rows. Use scheduled exports for more.
## Scheduled exports
Go to Settings, choose Exports and pick a time. Files arrive by email.
# Account
## Resetting your password
Choose "Forgot password" on the sign-in page. The link works for one hour.
## Inviting teammates
Admins can invite people under Settings, Members.
# Billing
## Changing plan
Owners can change the plan under Billing. The change applies immediately.`;

async function add(orgId: string, text: string, title = "help.md") {
  const docId = await withTenant(orgId, (tx) => importDoc(tx, orgId, { source: "markdown", title, content: Buffer.from(text) }));
  await importDocJob({ orgId, docId });
  return docId;
}
const search = (query: string, orgId = "org_a") => withTenant(orgId, (tx) => searchKnowledge(tx, orgId, query));
const doc = (id: string) => withTenant("org_a", async (tx) => (await tx.select().from(knowledgeDocs).where(eq(knowledgeDocs.id, id)))[0]);
const chunkIds = () => withTenant("org_a", async (tx) => (await tx.select({ id: knowledgeChunks.id }).from(knowledgeChunks)).map((c) => c.id).sort());

test.each([
  ["export row limit", "Exporting data > Limits"],
  ["how do I schedule an export", "Exporting data > Scheduled exports"],
  ["I forgot my password and cannot sign in", "Account > Resetting your password"],
  ["invite a teammate", "Account > Inviting teammates"],
  ["can I change my plan?", "Billing > Changing plan"],
])("search ranks the chunk containing the answer first: %s", async (query, heading) => {
  await add("org_a", HELP);
  expect((await search(query))[0]).toMatchObject({ heading, title: "help.md", url: null });
});

test("search never returns another organisation's chunk", async () => {
  await add("org_b", HELP);
  expect(await search("export limits")).toEqual([]);
});

test("a query with no match returns an empty list, and punctuation does not throw", async () => {
  await add("org_a", HELP);
  expect(await search("kubernetes")).toEqual([]);
  for (const q of ["", "'", "a & | ! ( :*", '"unclosed', "\\", "x\0y", "<->", "the"]) expect(await search(q)).toBeInstanceOf(Array);
});

test("unchanged content keeps its chunks; changed content replaces them", async () => {
  const id = await add("org_a", HELP);
  const before = await chunkIds();
  expect(await add("org_a", HELP)).toBe(id);
  expect(await chunkIds()).toEqual(before);
  await add("org_a", "# New\nonly this");
  expect(await chunkIds()).toHaveLength(1);
  expect(await search("export")).toEqual([]);
  expect(await doc(id)).toMatchObject({ status: "ready", upload: null });
});

test("a failed refresh says why and keeps the earlier text", async () => {
  const id = await withTenant("org_a", (tx) => importDoc(tx, "org_a", { source: "url", url: "https://example.com/help" }));
  const job = { orgId: "org_a", docId: id };
  const html = "<title>Help</title><main><h1>Limits</h1><p>50,000 rows</p></main>";
  await importDocJob(job, false, async (url) => ({ url, contentType: "text/html", text: html }));
  expect((await search("limits"))[0]).toMatchObject({ title: "Help", url: "https://example.com/help" });
  await importDocJob(job, false, async () => { throw new ImportError("The page answered with error 500"); });
  expect(await doc(id)).toMatchObject({ status: "failed", error: "The page answered with error 500" });
  expect(await search("limits")).toHaveLength(1);
  expect(await queuedJobs("import-doc")).toEqual([expect.objectContaining({ data: job })]);
});

test("an unreadable PDF is marked failed", async () => {
  const docId = await withTenant("org_a", (tx) => importDoc(tx, "org_a", { source: "pdf", title: "a.pdf", content: Buffer.from("x") }));
  await importDocJob({ orgId: "org_a", docId });
  expect(await doc(docId)).toMatchObject({ status: "failed", error: "This PDF could not be opened", upload: null });
});
