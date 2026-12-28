import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { requireMember } from "../../../../auth/session";
import { attachments } from "../../../../db/schema";
import { withTenant } from "../../../../db/tenant";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { orgId } = await requireMember();
  const id = z.uuid().safeParse((await params).id);
  const [file] = id.success ? await withTenant(orgId, (tx) => tx.select().from(attachments)
    .where(and(eq(attachments.orgId, orgId), eq(attachments.id, id.data)))) : [];
  if (!file) return new Response("Not found", { status: 404 });
  const name = encodeURIComponent(file.filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  return new Response(new Uint8Array(file.content), {
    headers: {
      // The sender chose the file and its type, so the browser must only ever save it.
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename*=UTF-8''${name}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
