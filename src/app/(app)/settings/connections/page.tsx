import { requireMember } from "../../../../auth/session";
import { getConnection } from "../../../../connectors/connections";
import { linearIsConfigured } from "../../../../connectors/linear/oauth";
import { chooseTeamAction, connectLinearAction, disconnectAction } from "./actions";

const RESULTS: Record<string, string> = {
  connected: "Linear is connected.",
  declined: "Linear was not connected, because access was declined.",
  expired: "That connection link was no longer valid. Please try again.",
  taken: "This Linear workspace is already connected to another organisation here.",
  unavailable: "Linear did not answer. Please try again in a few minutes.",
};

export default async function Connections({ searchParams }: PageProps<"/settings/connections">) {
  const me = await requireMember();
  const { result } = await searchParams;
  const canManage = me.role !== "member";
  const linear = await getConnection(me.orgId, "linear");
  const { teams = [], teamId, workspace } = linear?.settings ?? {};
  const connect = (label: string) => <form action={connectLinearAction}><button className="button">{label}</button></form>;
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <h1 className="text-2xl font-semibold">Connections</h1>
      {typeof result === "string" && RESULTS[result] && <p role="status">{RESULTS[result]}</p>}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold">Linear</h2>
        <p>Link bug reports to one engineering issue, and tell every affected customer when it is fixed.</p>
        {!linear && !linearIsConfigured() && <p>Linear is not set up on this server yet. The README explains how.</p>}
        {!linear && linearIsConfigured() && (canManage ? connect("Connect Linear") : <p>Not connected. An admin can connect it.</p>)}
        {linear && <p>{linear.status === "active" ? "Connected to" : "Access was lost to"} <strong>{workspace}</strong>.</p>}
        {linear?.status === "needs_attention" && (
          <div role="alert" className="space-y-3">
            <p className="error">Linear no longer accepts our access. Tickets still work, but issues are not updated.</p>
            {canManage && connect("Connect again")}
          </div>
        )}
        {linear && canManage && (
          <>
            <form action={chooseTeamAction} className="flex items-end gap-3">
              <input type="hidden" name="connectionId" value={linear.id} />
              <label className="block grow">
                Team for new issues
                <select key={teamId} name="teamId" className="field" defaultValue={teamId ?? ""} required>
                  <option value="" disabled>Choose a team</option>
                  {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
              <button className="button">Save team</button>
            </form>
            {!teamId && <p role="status">Choose a team before issues can be created.</p>}
            <details>
              <summary>Disconnect Linear</summary>
              <form action={disconnectAction} className="mt-3 space-y-3">
                <input type="hidden" name="connectionId" value={linear.id} />
                <p>Tickets keep their links to issues, but customers will not be listed when an issue is fixed.</p>
                <button className="button-quiet">Disconnect {workspace}</button>
              </form>
            </details>
          </>
        )}
      </section>
    </main>
  );
}
