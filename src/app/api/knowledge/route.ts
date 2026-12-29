import { requireMember } from "../../../auth/session";
import { withTenant } from "../../../db/tenant";
import { importDoc, readAudience } from "../../../knowledge/import";
import { readBody } from "../read-body";

const MAX_BYTES = 20 * 1024 * 1024;
const fail = (error: string, status: number) => Response.json({ error }, { status });

/** Uploads one Markdown, text or PDF file. */
export async function POST(request: Request): Promise<Response> {
  const me = await requireMember();
  if (me.role === "member") return fail("Only admins can change the knowledge base.", 403);
  // With room for the form around the file.
  const body = await readBody(request, MAX_BYTES + 10_000);
  if (!body) return fail("The file is larger than 20 MB.", 413);
  const form = await new Response(body, { headers: { "content-type": request.headers.get("content-type") ?? "" } }).formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || !file.size) return fail("Choose a file.", 400);
  const source = /\.pdf$/i.test(file.name) ? "pdf" : /\.(md|markdown|txt)$/i.test(file.name) ? "markdown" : null;
  if (!source) return fail("Choose a .md, .txt or .pdf file.", 400);
  const content = Buffer.from(await file.arrayBuffer());
  await withTenant(me.orgId, (tx) => importDoc(tx, me.orgId, { source, title: file.name.slice(0, 300), content, audience: readAudience(form!.get("audience")) }));
  return Response.json({});
}
