import { requireMember } from "../../../auth/session";
import { audit } from "../../../core/audit";
import { z } from "zod";
import { exportContact, exportOrg } from "../../../core/export";
import { withTenant } from "../../../db/tenant";

/** Made while it downloads and never stored, so there is no file or link to protect. */
export async function GET(request: Request): Promise<Response> {
  const me = await requireMember();
  if (me.role === "member") return new Response("Only admins can export data.", { status: 403 });
  const asked = new URL(request.url).searchParams.get("contact"), contactId = asked === null ? null : z.uuid().safeParse(asked).data;
  if (contactId === undefined) return new Response("Not found", { status: 404 });
  await withTenant(me.orgId, (tx) => audit(tx, me.orgId, null, { type: "user", id: me.userId }, "data.exported", contactId ? { contactId } : {}));
  const lines = contactId ? exportContact(me.orgId, contactId) : exportOrg(me.orgId), encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await lines.next();
      if (done) controller.close(); else controller.enqueue(encoder.encode(value));
    },
    cancel: () => void lines.return(undefined),
  });
  return new Response(body, { headers: {
    "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store",
    "content-disposition": `attachment; filename="export-${new Date().toISOString().slice(0, 10)}.jsonl"` } });
}
