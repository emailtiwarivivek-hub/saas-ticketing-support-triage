import { ConnectionLostError, ServiceRejectedError, ServiceUnavailableError } from "../../src/connectors/errors";
import { getTracker, listTrackers } from "../../src/connectors/issue-tracker";
import { getConnection } from "../../src/connectors/connections";
import { queuedJobs, resetDb } from "../helpers/db";
import { connectJira, fakeJira } from "../helpers/jira";
import { connect as connectLinear, fakeLinear, node } from "../helpers/linear";

type Service = { broken?: "unauthorized" | "refused" | "down"; finish: (id: string, how: "completed" | "cancelled") => void; counts: () => string[] };

/** A small Linear that remembers its issues. */
function linearService(): Service {
  const issues: ReturnType<typeof node>[] = [], links = new Map<string, string>();
  const service: Service = {
    finish: (id, how) => { issues.find((i) => i.id === id)!.state.type = how === "completed" ? "completed" : "canceled"; }, counts: () => [...links.values()] };
  fakeLinear((c) => {
    if (c.url.endsWith("token")) return service.broken ? Response.json({}, { status: 400 }) : { access_token: "n", refresh_token: "r", expires_in: 9999 };
    if (service.broken) return service.broken === "refused" ? Response.json({ errors: [{ message: "SECRET", extensions: { code: "INPUT_ERROR" } }] }) : new Response("SECRET", { status: service.broken === "down" ? 503 : 401 });
    const input = c.variables.input as { id: string; title: string; url: string };
    if (c.query.includes("issueCreate")) { issues.push(node({ id: input.id, key: `ENG-${issues.length + 1}`, title: input.title })); return { issueCreate: { issue: issues.at(-1) } }; }
    if (c.query.includes("attachmentCreate")) { links.set(input.url, input.title); return { attachmentCreate: { success: true } }; }
    if (c.query.includes("searchIssues")) return { searchIssues: { nodes: issues.filter((i) => String(c.variables.term).split(" ").some((w) => i.title.includes(w))) } };
    return { issues: { nodes: issues.filter((i) => i.id === c.variables.id) } };
  });
  return service;
}
function jiraService(): Service {
  const jira = fakeJira();
  const service: Service = {
    finish: (id, how) => jira.finish(id, how === "completed" ? "Done" : "Won't Do"), counts: () => jira.issues.flatMap((i) => i.links.map((l) => l.object.title)) };
  jira.control.before = (_, path) => !service.broken ? undefined : path === "/oauth/token" ? Response.json({}, { status: 403 })
    : new Response("SECRET", { status: { down: 503, unauthorized: 401, refused: 400 }[service.broken] });
  return service;
}

beforeEach(resetDb);
afterEach(() => vi.unstubAllGlobals());

describe.each([
  { name: "linear" as const, connect: () => connectLinear(), start: linearService },
  { name: "jira" as const, connect: () => connectJira(), start: jiraService },
])("every issue tracker: $name", ({ name, connect, start }) => {
  const KEY = "3f0f5e0e-0000-4000-8000-000000000001";
  const ready = async () => { await connect(); const service = start(); return { service, tracker: (await getTracker("org_a"))! }; };

  test("creates an issue once, finds it by our key, by its ID and by its words", async () => {
    const { tracker } = await ready();
    expect(await tracker.findByIdempotencyKey(KEY)).toBeNull();
    const made = await tracker.createIssue({ title: "Printer jams daily", body: "It jams.", idempotencyKey: KEY });
    expect(made).toMatchObject({ title: "Printer jams daily", state: "open", url: expect.stringMatching(/^https:\/\//), key: expect.stringMatching(/^[A-Z]+-1$/) });
    expect(await tracker.findByIdempotencyKey(KEY)).toEqual(made);
    expect(await tracker.getIssue(made.externalId)).toEqual(made);
    expect(await tracker.search("printer jams")).toEqual([made]);
  });
  test("reads whether an issue was fixed or dropped, and a missing one is null", async () => {
    const { tracker, service } = await ready();
    const { externalId } = await tracker.createIssue({ title: "T", body: "B", idempotencyKey: KEY });
    service.finish(externalId, "completed");
    expect((await tracker.getIssue(externalId))!.state).toBe("completed");
    service.finish(externalId, "cancelled");
    expect((await tracker.getIssue(externalId))!.state).toBe("cancelled");
    expect(await tracker.getIssue("99")).toBeNull();
  });
  test("shows one ticket count that is updated in place", async () => {
    const { tracker, service } = await ready();
    const { externalId } = await tracker.createIssue({ title: "T", body: "B", idempotencyKey: KEY });
    await tracker.showTicketCount(externalId, 1, "https://desk.test/fixes");
    await tracker.showTicketCount(externalId, 3, "https://desk.test/fixes");
    expect(service.counts()).toEqual(["3 support tickets"]);
  });
  test("tells an outage, a refusal and lost access apart, without the service's own words", async () => {
    const { tracker, service } = await ready();
    for (const [broken, error] of [["down", ServiceUnavailableError], ["refused", ServiceRejectedError], ["unauthorized", ConnectionLostError]] as const) {
      service.broken = broken;
      const thrown = await tracker.search("anything").catch((e) => e);
      expect(thrown).toBeInstanceOf(error);
      expect(thrown.message).not.toContain("SECRET");
    }
    expect((await getConnection("org_a", name))!.status).toBe("needs_attention");
    expect(await queuedJobs("connection-alert")).toHaveLength(1);
    expect(await getTracker("org_a")).toBeNull();
  });
});

test("with both connected, new issues go to Linear, and both are watched", async () => {
  await connectJira();
  await connectLinear();
  expect((await listTrackers("org_a")).map((t) => t.constructor.name)).toEqual(["LinearTracker", "JiraTracker"]);
  expect((await getTracker("org_a"))!.constructor.name).toBe("LinearTracker");
});
