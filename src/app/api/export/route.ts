import { requireMember } from "../../../auth/session";
import { audit } from "../../../core/audit";
import { exportOrg } from "../../../core/export";
import { withTenant } from "../../../db/tenant";

/** Made while it downloads and never stored, so there is no file or link to protect. */
export async function GET(): Promise<Response> {
  const me = await requireMember();
  if (me.role === "member") return new Response("Only admins can export data.", { status: 403 });
  await withTenant(me.orgId, (tx) => audit(tx, me.orgId, null, { type: "user", id: me.userId }, "data.exported"));
  const lines = exportOrg(me.orgId), encoder = new TextEncoder();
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
