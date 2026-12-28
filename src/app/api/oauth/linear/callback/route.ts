import { requireMember } from "../../../../../auth/session";
import { saveConnection } from "../../../../../connectors/connections";
import { ConnectedElsewhereError, ServiceUnavailableError } from "../../../../../connectors/errors";
import { readWorkspace } from "../../../../../connectors/linear/client";
import { exchangeCode } from "../../../../../connectors/linear/oauth";
import { takeLookup } from "../../../../../db/org-lookup";
import { withTenant } from "../../../../../db/tenant";
import { env } from "../../../../../env";

const back = (result: string) => Response.redirect(new URL(`/settings/connections?result=${result}`, env.APP_URL));

export async function GET(request: Request): Promise<Response> {
  const me = await requireMember();
  const params = new URL(request.url).searchParams;
  const code = params.get("code"), state = params.get("state");
  // Taking the state removes it, so each link works once, and only for the person who started.
  const startedBy = state && await withTenant(me.orgId, (tx) => takeLookup(tx, "oauth_state", state));
  if (!startedBy || startedBy !== me.userId || me.role === "member") return back("expired");
  if (!code) return back("declined");
  try {
    const credentials = await exchangeCode(code);
    if (!credentials) return back("expired");
    await saveConnection(me.orgId, me.userId, { provider: "linear", credentials, ...await readWorkspace(credentials.accessToken) });
  } catch (e) {
    if (e instanceof ConnectedElsewhereError) return back("taken");
    if (e instanceof ServiceUnavailableError) return back("unavailable");
    throw e;
  }
  return back("connected");
}
