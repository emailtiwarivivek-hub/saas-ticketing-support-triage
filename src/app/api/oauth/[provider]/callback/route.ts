import { requireMember } from "../../../../../auth/session";
import { connectorFor } from "../../../../../connectors/connect";
import { saveConnection } from "../../../../../connectors/connections";
import { ConnectedElsewhereError, NotAdminError, ServiceUnavailableError, WrongAccountError } from "../../../../../connectors/errors";
import { serviceFor } from "../../../../../connectors/services";
import { takeLookup } from "../../../../../db/org-lookup";
import { withTenant } from "../../../../../db/tenant";
import { env } from "../../../../../env";

export async function GET(request: Request, { params }: { params: Promise<{ provider: string }> }): Promise<Response> {
  const connector = connectorFor((await params).provider);
  if (!connector) return new Response("Not found", { status: 404 });
  const { provider } = connector;
  const back = (result: string) => Response.redirect(new URL(`/settings/connections?service=${provider}&result=${result}`, env.APP_URL));
  const me = await requireMember();
  const answer = new URL(request.url).searchParams, state = answer.get("state");
  // Taking the state removes it, so each link works once, and only for the person who started.
  const started = state && await withTenant(me.orgId, (tx) => takeLookup(tx, "oauth_state", state));
  const [userId, forProvider, account = ""] = (started || "").split(" ");
  if (userId !== me.userId || forProvider !== provider || me.role === "member") return back("expired");
  if (!answer.get("code")) return back("declined");
  try {
    const connected = await connector.connect(answer, account);
    if (!connected) return back("expired");
    const id = await saveConnection(me.orgId, me.userId, { provider, ...connected }).catch(async (e) => {
      await serviceFor(provider).revoke(connected.credentials.accessToken, connected.externalOrgId, connected.settings);
      throw e;
    });
    await connector.start?.(me.orgId, id);
  } catch (e) {
    if (e instanceof ConnectedElsewhereError) return back("taken");
    if (e instanceof WrongAccountError) return back("account");
    if (e instanceof NotAdminError) return back("admin");
    if (e instanceof ServiceUnavailableError) return back("unavailable");
    throw e;
  }
  return back("connected");
}
