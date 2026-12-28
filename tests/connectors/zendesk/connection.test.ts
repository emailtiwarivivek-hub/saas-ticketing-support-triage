import { eq } from "drizzle-orm";
import * as actions from "../../../src/app/(app)/settings/connections/actions";
import { GET } from "../../../src/app/api/oauth/[provider]/callback/route";
import { POST } from "../../../src/app/api/webhooks/zendesk/[subdomain]/route";
import { accessToken, disconnect, getConnection } from "../../../src/connectors/connections";
import { getHelpdesk } from "../../../src/connectors/helpdesk";
import { clock, readSubdomain } from "../../../src/connectors/zendesk/api";
import { connections } from "../../../src/db/schema";
import { withTenant } from "../../../src/db/tenant";
import { createOrg, signedInUser } from "../../helpers/auth";
import { queuedJobs, resetDb } from "../../helpers/db";
import { AGENT } from "../../helpers/fake-zendesk";
import { connectZendesk, fakeZendesk } from "../../helpers/zendesk";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const waits: number[] = [];
beforeEach(async () => { await resetDb(); waits.length = 0; vi.spyOn(clock, "wait").mockImplementation(async (ms) => { waits.push(ms); }); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const org = "org_a";
const row = async (orgId = org) => (await withTenant(orgId, (tx) => tx.select().from(connections).where(eq(connections.provider, "zendesk"))))[0];
const send = (e: { raw: string; headers: Record<string, string> }, subdomain = "acme", raw = e.raw) =>
  POST(new Request("http://localhost/api/webhooks/zendesk/acme", { method: "POST", body: raw, headers: e.headers }), { params: Promise.resolve({ subdomain }) });

test("the subdomain must be a plain Zendesk subdomain", () => {
  for (const good of ["acme", " Acme ", "acme.zendesk.com", "https://acme.zendesk.com/agent/dashboard", "acme-2"]) expect(readSubdomain(good)).toMatch(/^acme(-2)?$/);
  for (const bad of ["", "acme.evil.com", "evil.com/acme.zendesk.com", "https://evil.com#.zendesk.com", "a@b", "acme/x", "-a", "acme.zendesk.com.evil.com", "http://acme.zendesk.com", "a b", "a\nb"])
    expect(readSubdomain(bad)).toBeNull();
});

test("an admin connects, and disconnecting removes our webhook and deletes the credentials", async () => {
  const zendesk = fakeZendesk(), owner = await signedInUser("owner@acme.com"), { id } = await createOrg(owner, "acme");
  request.headers = owner.headers;
  const start = async (account: string) => {
    const form = new FormData(); form.set("provider", "zendesk"); form.set("account", account);
    return actions.connectAction({}, form).catch((e: Error) => new URL(e.message.replace("redirect ", "")));
  };
  const back = async (query: string) => (await GET(new Request(`http://localhost/api/oauth/zendesk/callback?${query}`), { params: Promise.resolve({ provider: "zendesk" }) })).headers.get("location");
  expect(await start("evil.com")).toEqual({ error: expect.stringContaining("acme.zendesk.com") });
  const url = await start("https://acme.zendesk.com") as URL;
  expect(url.origin).toBe("https://acme.zendesk.com");
  zendesk.connectedAs = AGENT;
  expect(await back(`code=c&state=${url.searchParams.get("state")}`)).toContain("result=admin");
  zendesk.connectedAs = 3;
  zendesk.webhooks.push({ id: "wh-old", endpoint: "http://localhost:3000/api/webhooks/zendesk/acme" }, { id: "wh-other", endpoint: "https://other.example" });
  zendesk.webhooks[0].endpoint = new URL("/api/webhooks/zendesk/acme", process.env.APP_URL).href;
  expect(await back(`code=c&state=${(await start("acme") as URL).searchParams.get("state")}`)).toContain("result=connected");
  expect(zendesk.webhooks).toHaveLength(2);
  expect(await queuedJobs("reconcile")).toMatchObject([{ data: { orgId: id } }]);
  expect(JSON.stringify([await row(id), await getConnection(id, "zendesk")])).not.toContain(zendesk.secret);
  await disconnect(id, owner.id, (await row(id)).id);
  expect(zendesk.webhooks.map((w) => w.id)).toEqual(["wh-other"]);
  expect(await row(id)).toMatchObject({ status: "disconnected", credentialsEncrypted: "" });
});

test("a refused webhook does not stop the connection", async () => {
  const zendesk = fakeZendesk();
  vi.spyOn(console, "error").mockImplementation(() => {});
  zendesk.control.before = (method, path) => method === "POST" && path === "/api/v2/webhooks" ? new Response("{}", { status: 403 }) : undefined;
  const { connect } = await import("../../../src/connectors/zendesk/oauth");
  expect(await connect("c", "acme")).toMatchObject({ externalOrgId: "acme", settings: { webhookId: undefined } });
});

test("an expiring access token is refreshed once, even with parallel requests, and the new refresh token is kept", async () => {
  const zendesk = fakeZendesk(), id = await connectZendesk({ needsRefreshAt: 0 });
  const tokens = await Promise.all([1, 2, 3].map(() => accessToken(org, id)));
  expect(new Set(tokens).size).toBe(1);
  const asked = () => zendesk.requests.filter((r) => r.path === "/oauth/tokens");
  expect(asked()).toMatchObject([{ body: { refresh_token: "SECRET-refresh" } }]);
  await accessToken(org, id, tokens[0]);
  expect(asked()[1].body!.refresh_token).toMatch(/^refresh-/);
  // The signing secret survives, or webhooks would stop working after the first refresh.
  expect((await send(zendesk.event(5))).status).toBe(200);
});

test("429 waits for the time Zendesk gives, then continues", async () => {
  const zendesk = fakeZendesk(), ticket = zendesk.add();
  await connectZendesk();
  let refused = 0;
  zendesk.control.before = () => refused++ < 2 ? new Response("", { status: 429, headers: { "retry-after": "7" } }) : undefined;
  expect((await (await getHelpdesk(org))!.helpdesk.getTicket(String(ticket)))!.subject).toBe("Export stops");
  expect(waits).toEqual([7000, 7000]);
});

test("background sync uses at most half of the plan's request allowance", async () => {
  const zendesk = fakeZendesk(), ticket = String(zendesk.add());
  await connectZendesk();
  zendesk.headers = { "ratelimit-limit": "200", "ratelimit-remaining": "100", "ratelimit-reset": "30" };
  const background = (await getHelpdesk(org, true))!.helpdesk, live = (await getHelpdesk(org))!.helpdesk;
  await live.setStatus(ticket, { from: "open", to: "solved" });
  await live.getTicket(ticket);
  expect(waits).toEqual([]);
  await background.setStatus(ticket, { from: "open", to: "solved" });
  expect(waits).toEqual([expect.closeTo(30_000, -3)]);
  zendesk.headers["ratelimit-remaining"] = "150";
  await live.setStatus(ticket, { from: "open", to: "solved" });
  waits.length = 0;
  await background.setStatus(ticket, { from: "open", to: "solved" });
  expect(waits).toEqual([]);
});

test("the webhook signature covers the time and the raw body; stale or wrong ones get 401", async () => {
  const zendesk = fakeZendesk();
  await connectZendesk();
  const good = zendesk.event(5, { eventId: "e1" });
  expect((await send(good, "unknown")).status).toBe(401);
  expect((await send(good, "acme", good.raw.replace('"5"', '"6"'))).status).toBe(401);
  expect((await send({ ...good, headers: { ...good.headers, "x-zendesk-webhook-signature-timestamp": new Date(Date.now() + 1000).toISOString() } })).status).toBe(401);
  expect((await send(zendesk.event(5, { secret: "wrong" }))).status).toBe(401);
  expect((await send(zendesk.event(5, { at: new Date(Date.now() - 600_000) }))).status).toBe(401);
  expect((await send({ raw: good.raw, headers: {} })).status).toBe(401);
  expect(await queuedJobs("sync-ticket")).toEqual([]);
  // Delivered twice, but one job is enough.
  for (let i = 0; i < 2; i++) expect((await send(good)).status).toBe(200);
  expect(await queuedJobs("sync-ticket")).toMatchObject([{ data: { orgId: org, externalId: "5" } }]);
});
