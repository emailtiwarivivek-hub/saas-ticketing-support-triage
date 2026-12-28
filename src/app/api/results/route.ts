import { requireMember } from "../../../auth/session";
import { exportCsv } from "../../../core/metrics";
import { withTenant } from "../../../db/tenant";
import { rangeFrom } from "../../(app)/results/range";

export async function GET(request: Request): Promise<Response> {
  const me = await requireMember();
  const { days, ...range } = rangeFrom(Object.fromEntries(new URL(request.url).searchParams));
  const csv = await withTenant(me.orgId, (tx) => exportCsv(tx, me.orgId, range));
  return new Response(csv, { headers: {
    "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="results-${days}-days.csv"` } });
}
