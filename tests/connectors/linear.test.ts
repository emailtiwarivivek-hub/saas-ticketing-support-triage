import { createHmac } from "node:crypto";
import * as actions from "../../src/app/(app)/settings/connections/actions";
import { GET } from "../../src/app/api/oauth/[provider]/callback/route";
import { POST } from "../../src/app/api/webhooks/linear/route";
import { accessToken, activeConnection, chooseTeam, disconnect, getConnection } from "../../src/connectors/connections";
import { decrypt, encrypt } from "../../src/connectors/crypto";
import { ConnectedElsewhereError, ConnectionLostError, ServiceRejectedError, ServiceUnavailableError } from "../../src/connectors/errors";
import { getTracker } from "../../src/connectors/issue-tracker";
import { appPool, systemPool } from "../../src/db/client";
import { addLookup, findOrg, takeLookup } from "../../src/db/org-lookup";
import { connections, webhookEvents } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import type { OutgoingEmail } from "../../src/email/mailer";
import { alertConnection } from "../../src/worker/connection-alert";
import { createOrg, joinOrg, signedInUser } from "../helpers/auth";
import { queuedJobs, resetDb } from "../helpers/db";
import { connect, fakeLinear, node, WORKSPACE } from "../helpers/linear";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

beforeEach(async () => { await resetDb(); request.headers = new Headers(); });
afterEach(() => vi.unstubAllGlobals());

const connectLinear = () => { const form = new FormData(); form.set("provider", "linear"); return actions.connectAction({}, form); };
const rows = (orgId = "org_a") => withTenant(orgId, (tx) => tx.select().from(connections));
const tokens = (access = "new") => ({ access_token: access, refresh_token: "r2", expires_in: 86_399 });

describe("credentials", () => {
  test("are unreadable in the database, and never part of what screens receive", async () => {
    await connect();
    expect(JSON.stringify(await rows())).not.toContain("SECRET");
    expect(JSON.stringify(await getConnection("org_a", "linear"))).not.toMatch(/SECRET|credential/i);
    expect(await accessToken("org_a", (await rows())[0].id)).toBe("SECRET-access");
  });
  test("cannot be read under another organisation, or after a change", () => {
    const { value, keyVersion } = encrypt("org_a", "x");
    expect(decrypt("org_a", value, keyVersion)).toBe("x");
    expect(() => decrypt("org_b", value, keyVersion)).toThrow();
    const bytes = Buffer.from(value, "base64");
    bytes[bytes.length - 1] ^= 1;
    expect(() => decrypt("org_a", bytes.toString("base64"), keyVersion)).toThrow();
  });
});

describe("finding an organisation", () => {
  test("the app role cannot read the table, or add a key for another organisation", async () => {
    await connect();
    await expect(appPool.query("select * from control.org_lookup")).rejects.toThrow(/permission denied/);
    await expect(withTenant("org_a", (tx) => addLookup(tx, "org_b", "linear", "w", "t"))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/row-level security/) } });
    expect(JSON.stringify((await systemPool.query("select * from control.org_lookup")).rows)).not.toContain(WORKSPACE);
  });
  test("an unknown or expired key finds nothing, and one organisation cannot take another's key", async () => {
    await withTenant("org_a", async (tx) => {
      await addLookup(tx, "org_a", "oauth_state", "old", "u", new Date(Date.now() - 1000));
      await addLookup(tx, "org_a", "oauth_state", "good", "u", new Date(Date.now() + 60_000));
    });
    expect(await findOrg("oauth_state", "none")).toBeNull();
    expect(await findOrg("oauth_state", "old")).toBeNull();
    expect(await findOrg("linear", "good")).toBeNull();
    expect(await findOrg("oauth_state", "good")).toEqual({ orgId: "org_a", targetId: "u" });
    expect(await withTenant("org_b", (tx) => takeLookup(tx, "oauth_state", "good"))).toBeNull();
    expect(await withTenant("org_a", (tx) => takeLookup(tx, "oauth_state", "good"))).toBe("u");
    expect(await withTenant("org_a", (tx) => takeLookup(tx, "oauth_state", "good"))).toBeNull();
  });
  test("one workspace cannot be connected to two organisations, until the first lets go", async () => {
    await connect("org_a");
    await expect(connect("org_b")).rejects.toThrow(ConnectedElsewhereError);
    expect(await rows("org_b")).toEqual([]);
    fakeLinear(() => ({}));
    await disconnect("org_a", "u", (await rows())[0].id);
    expect((await rows())[0]).toMatchObject({ status: "disconnected", credentialsEncrypted: "" });
    await connect("org_b");
    expect(await findOrg("linear", WORKSPACE)).toMatchObject({ orgId: "org_b" });
  });
  test("connecting another workspace replaces the first; reconnecting keeps the chosen team", async () => {
    await connect("org_a", { teamId: null });
    await chooseTeam("org_a", "u", (await rows())[0].id, "team_1");
    await connect("org_a", { teamId: null });
    expect((await getConnection("org_a", "linear"))!.settings.teamId).toBe("team_1");
    await connect("org_a", { externalOrgId: "other" });
    expect((await rows()).map((r) => r.status).sort()).toEqual(["active", "disconnected"]);
    expect(await findOrg("linear", WORKSPACE)).toBeNull();
  });
});

describe("access tokens", () => {
  const id = async () => (await rows())[0].id;
  test("an old token is renewed once, even when several requests need it", async () => {
    await connect("org_a", { needsRefreshAt: 0 });
    const calls = fakeLinear(() => tokens());
    const connectionId = await id();
    expect(await Promise.all([1, 2, 3].map(() => accessToken("org_a", connectionId)))).toEqual(["new", "new", "new"]);
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toContain("refresh_token=SECRET-refresh");
  });
  test("a refused token is renewed and the request repeated", async () => {
    await connect();
    fakeLinear((c) => c.url.endsWith("token") ? tokens() : c.token === "Bearer new" ? { issues: { nodes: [node()] } } : new Response("", { status: 401 }));
    expect(await (await getTracker("org_a"))!.getIssue("issue_1")).toMatchObject({ key: "ENG-1", state: "open" });
  });
  test("a revoked token marks the connection, and alerts admins once", async () => {
    await connect();
    fakeLinear((c) => c.url.endsWith("token") ? Response.json({ error: "invalid_grant" }, { status: 400 }) : new Response("", { status: 401 }));
    const tracker = (await getTracker("org_a"))!;
    for (let i = 0; i < 2; i++) await expect(tracker.search("x")).rejects.toThrow(ConnectionLostError);
    expect((await rows())[0].status).toBe("needs_attention");
    expect(await activeConnection("org_a", "linear")).toBeNull();
    expect(await getTracker("org_a")).toBeNull();
    expect(await queuedJobs("connection-alert")).toHaveLength(1);
  });
  test("an outage during renewal does not end the connection", async () => {
    await connect("org_a", { needsRefreshAt: 0 });
    fakeLinear(() => new Response("", { status: 503 }));
    await expect(accessToken("org_a", await id())).rejects.toThrow(ServiceUnavailableError);
    expect((await rows())[0].status).toBe("active");
  });
});

describe("the tracker", () => {
  test("creates in the chosen team under our ID, and reads states", async () => {
    await connect();
    const calls = fakeLinear((c) => c.query.includes("issueCreate") ? { issueCreate: { issue: node() } }
      : c.query.includes("searchIssues") ? { searchIssues: { nodes: ["completed", "canceled", "duplicate", "triage"].map((state) => node({ state })) } } : { issues: { nodes: [] } });
    const tracker = (await getTracker("org_a"))!;
    await tracker.createIssue({ title: "T", body: "B", idempotencyKey: "key" });
    expect(calls[0].variables).toEqual({ input: { id: "key", teamId: "team_1", title: "T", description: "B" } });
    expect((await tracker.search("x")).map((i) => i.state)).toEqual(["completed", "cancelled", "cancelled", "open"]);
    expect(await tracker.findByIdempotencyKey("key")).toBeNull();
  });
  test("tells refusals from outages, without the service's own words", async () => {
    await connect();
    const tracker = (await getTracker("org_a"))!;
    const refuse = (code: string) => fakeLinear(() => Response.json({ errors: [{ message: "SECRET ticket", extensions: { code } }] }));
    const calls = fakeLinear(() => ({ attachmentCreate: { success: true } }));
    await tracker.showTicketCount("i", 1, "https://x.test/fixes");
    expect(calls[0].variables).toEqual({ input: { issueId: "i", url: "https://x.test/fixes", title: "1 support ticket" } });
    refuse("INPUT_ERROR");
    const error = await tracker.showTicketCount("i", 2, "u").catch((e) => e);
    expect(error).toBeInstanceOf(ServiceRejectedError);
    expect(error.message).not.toContain("SECRET");
    refuse("RATELIMITED");
    await expect(tracker.showTicketCount("i", 2, "u")).rejects.toThrow(ServiceUnavailableError);
  });
  test("is not available before a team is chosen", async () => {
    await connect("org_a", { teamId: null });
    expect(await getTracker("org_a")).toBeNull();
  });
});

describe("signing in to Linear", () => {
  const callback = (query: string) => GET(new Request(`http://localhost/api/oauth/linear/callback?${query}`), { params: Promise.resolve({ provider: "linear" }) }).then((r) => new URL(r.headers.get("location")!).searchParams.get("result"));
  const start = async () => {
    const error = await connectLinear().catch((e) => e as Error) as Error;
    return new URL(error.message.replace("redirect ", ""));
  };
  test("works once, asks for little, and only for the admin who started it", async () => {
    const owner = await signedInUser("owner@acme.com"), org = await createOrg(owner, "acme");
    const admin = await joinOrg(owner, org.id, "admin@acme.com", "admin"), member = await joinOrg(owner, org.id, "m@acme.com", "member");
    fakeLinear((c) => c.query ? { organization: { id: WORKSPACE, name: "Acme Eng" }, teams: { nodes: [{ id: "t", name: "Core" }] } } : tokens());

    request.headers = member.headers;
    await expect(connectLinear()).rejects.toThrow(/permission/);
    request.headers = owner.headers;
    const url = await start(), state = url.searchParams.get("state");
    expect(url.searchParams.get("scope")).toBe("read,issues:create");
    request.headers = admin.headers;
    expect(await callback(`code=c&state=${state}`)).toBe("expired");
    request.headers = owner.headers;
    const again = (await start()).searchParams.get("state");
    expect(await callback(`code=c&state=${again}`)).toBe("connected");
    expect(await callback(`code=c&state=${again}`)).toBe("expired");
    expect(await callback("code=c&state=made-up")).toBe("expired");
    expect(await getConnection(org.id, "linear")).toMatchObject({ status: "active", settings: { workspace: "Acme Eng", teamId: "t" } });

    const sent: OutgoingEmail[] = [], { id } = (await getConnection(org.id, "linear"))!;
    const alert = () => alertConnection({ orgId: org.id, connectionId: id }, { send: async (m) => { sent.push(m); } });
    await alert();
    expect(sent).toEqual([]);
    await withTenant(org.id, (tx) => tx.update(connections).set({ status: "needs_attention" }));
    await alert();
    expect(sent.map((m) => m.to.split(", ").sort())).toEqual([["admin@acme.com", "owner@acme.com"]]);
  });
});

describe("webhooks", () => {
  const hook = (o: { delivery?: string; secret?: string; age?: number; org?: string; type?: string; action?: string; signed?: (raw: string) => string } = {}) => {
    const raw = JSON.stringify({ type: o.type ?? "Issue", action: o.action ?? "update", organizationId: o.org ?? WORKSPACE,
      webhookTimestamp: Date.now() - (o.age ?? 0), data: { id: "issue_1", title: "SECRET" } });
    const signature = createHmac("sha256", o.secret ?? "webhook-secret").update(o.signed?.(raw) ?? raw).digest("hex");
    return POST(new Request("http://localhost/api/webhooks/linear?org=org_b", { method: "POST", body: raw,
      headers: { "linear-signature": signature, "linear-delivery": o.delivery ?? "d1" } })).then((r) => r.status);
  };
  const events = (orgId = "org_a") => withTenant(orgId, (tx) => tx.select().from(webhookEvents));

  test("a wrong signature, an old message, or a signature of anything but the raw body is refused", async () => {
    await connect();
    expect(await hook({ secret: "wrong" })).toBe(401);
    expect(await hook({ age: 61_000 })).toBe(401);
    expect(await hook({ signed: (raw) => JSON.stringify(JSON.parse(raw), null, 1) })).toBe(401);
    expect(await events()).toEqual([]);
  });
  test("is stored once, without the issue's text, for the organisation that connected the workspace", async () => {
    await connect();
    expect(await hook()).toBe(200);
    expect(await hook()).toBe(200);
    expect(await hook({ org: "unknown", delivery: "d2" })).toBe(200);
    expect(await events("org_b")).toEqual([]);
    expect(await events()).toEqual([expect.objectContaining({ deliveryId: "d1", payload: { type: "Issue", action: "update", id: "issue_1" } })]);
  });
  test("a revoked app marks the connection", async () => {
    await connect();
    await hook({ type: "OAuthApp", action: "revoked" });
    expect((await rows())[0].status).toBe("needs_attention");
    expect(await queuedJobs("connection-alert")).toHaveLength(1);
  });
});
