import { saveConnection } from "../../src/connectors/connections";

export const WORKSPACE = "11111111-1111-4111-8111-111111111111";
export const connect = (orgId = "org_a", o: { externalOrgId?: string; needsRefreshAt?: number; teamId?: string | null } = {}) =>
  saveConnection(orgId, "user_1", {
    provider: "linear", externalOrgId: o.externalOrgId ?? WORKSPACE,
    credentials: { accessToken: "SECRET-access", refreshToken: "SECRET-refresh", needsRefreshAt: o.needsRefreshAt ?? Date.now() + 3_600_000 },
    settings: { workspace: "Acme Eng", teams: [{ id: "team_1", name: "Core" }], teamId: o.teamId === undefined ? "team_1" : o.teamId },
  });

export const node = (o: { id?: string; key?: string; title?: string; state?: string } = {}) => ({
  id: o.id ?? "issue_1", identifier: o.key ?? "ENG-1", url: `https://linear.app/acme/issue/${o.key ?? "ENG-1"}`, title: o.title ?? "Export fails", state: { type: o.state ?? "started" } });

type Call = { url: string; token: string | null; body: string; query: string; variables: Record<string, unknown> };
/** Replaces fetch. `answer` returns GraphQL data, or a whole Response. */
export function fakeLinear(answer: (call: Call) => unknown) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = String(init.body), json = url.endsWith("/graphql") ? JSON.parse(body) : { query: "", variables: {} };
    const call = { url, body, ...json, token: new Headers(init.headers).get("authorization") } as Call;
    calls.push(call);
    const result = await answer(call);
    return result instanceof Response ? result : Response.json(call.query ? { data: result } : result);
  });
  return calls;
}
