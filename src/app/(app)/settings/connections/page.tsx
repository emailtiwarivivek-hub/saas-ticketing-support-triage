import { requireMember } from "../../../../auth/session";
import { CONNECTORS } from "../../../../connectors/connect";
import { listConnections } from "../../../../connectors/connections";
import { serviceFor } from "../../../../connectors/services";
import { chooseTeamAction, disconnectAction, setAskingAction } from "./actions";
import { ConnectForm } from "./connect-form";

const RESULTS: Record<string, (label: string) => string> = {
  connected: (s) => `${s} is connected.`,
  declined: (s) => `${s} was not connected, because access was declined.`,
  expired: () => "That connection link was no longer valid. Please try again.",
  taken: (s) => `This ${s} account is already connected to another organisation here.`,
  account: (s) => `${s} was not connected, because you allowed another account than the one you entered.`,
  admin: (s) => `${s} was not connected. Someone who is an admin there must do it.`,
  unavailable: (s) => `${s} did not answer. Please try again in a few minutes.`,
};

export default async function Connections({ searchParams }: PageProps<"/settings/connections">) {
  const me = await requireMember(), canManage = me.role !== "member";
  const { result, service } = await searchParams;
  const connected = await listConnections(me.orgId);
  const shown = CONNECTORS.find((c) => c.provider === service);
  const message = shown && typeof result === "string" ? RESULTS[result]?.(serviceFor(shown.provider).label) : undefined;
  return (
    <main className="mx-auto max-w-2xl space-y-8 p-6">
      <h1 className="text-2xl font-semibold">Connections</h1>
      {message && <p role="status">{message}</p>}
      {CONNECTORS.map((connector) => {
        const { provider } = connector, { label, lost } = serviceFor(provider);
        const now = connected.find((c) => c.provider === provider), { teams = [], teamId, workspace } = now?.settings ?? {};
        const account = connector.account && { label: connector.account.label, example: connector.account.example };
        const ready = connector.configured();
        return (
          <section key={provider} aria-label={label} className="space-y-4">
            <h2 className="text-lg font-semibold">{label}</h2>
            <p>{connector.about}</p>
            {!now && !ready && <p>{label} is not set up on this server yet. The README explains how.</p>}
            {!now && ready && (canManage ? <ConnectForm provider={provider} label={`Connect ${label}`} account={account} /> : <p>Not connected. An admin can connect it.</p>)}
            {now && <p>{now.status === "active" ? "Connected to" : "Access was lost to"} <strong>{workspace}</strong>.</p>}
            {now?.settings.needsDataApproval && <p role="alert" className="error">Shopify has not approved this app for customer details yet, so orders cannot be matched to shoppers. Whoever runs this server must request “protected customer data” access in Shopify. Then connect the store again.</p>}
            {now?.settings.needsDataApproval && now.status === "active" && canManage && ready && <ConnectForm provider={provider} label="Connect again" account={account} />}
            {now?.status === "needs_attention" && (
              <div role="alert" className="space-y-3">
                <p className="error">{label} no longer accepts our access. {lost}.</p>
                {canManage && ready && <ConnectForm provider={provider} label="Connect again" account={account} />}
              </div>
            )}
            {now && canManage && (
              <>
                {(provider === "linear" || provider === "jira") && (
                  <>
                    <form action={chooseTeamAction} className="flex items-end gap-3">
                      <input type="hidden" name="connectionId" value={now.id} />
                      <label className="block grow">
                        {provider === "jira" ? "Project" : "Team"} for new issues
                        <select key={teamId} name="teamId" className="field" defaultValue={teamId ?? ""} required>
                          <option value="" disabled>Choose one</option>
                          {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                        </select>
                      </label>
                      <button className="button">Save</button>
                    </form>
                    {!teamId && <p role="status">Choose where new issues go before issues can be created.</p>}
                  </>
                )}
                {provider === "zendesk" && (
                  <form action={setAskingAction} className="flex items-center gap-3">
                    <input type="hidden" name="connectionId" value={now.id} />
                    <label className="flex grow items-center gap-2">
                      <input type="checkbox" name="ask" key={String(now.settings.askWhenSolved)} defaultChecked={now.settings.askWhenSolved !== false} />
                      Ask customers whether a solved ticket helped. Switch this off if you use Zendesk’s own survey.
                    </label>
                    <button className="button">Save</button>
                  </form>
                )}
                <details>
                  <summary>Disconnect {label}</summary>
                  <form action={disconnectAction} className="mt-3 space-y-3">
                    <input type="hidden" name="connectionId" value={now.id} />
                    <p>{connector.without}</p>
                    <button className="button-quiet">Disconnect {workspace}</button>
                  </form>
                </details>
              </>
            )}
          </section>
        );
      })}
    </main>
  );
}
