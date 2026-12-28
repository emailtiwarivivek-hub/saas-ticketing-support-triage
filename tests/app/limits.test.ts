import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as upload } from "../../src/app/api/knowledge/route";
import { POST as linearWebhook } from "../../src/app/api/webhooks/linear/route";
import { createOrg, signedInUser } from "../helpers/auth";
import { resetDb } from "../helpers/db";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers, cookies: async () => ({ set: () => {} }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));

beforeEach(async () => { await resetDb(); request.headers = new Headers(); });

/** Sends up to 40 MB without saying how much, and counts what was read. */
function endless(path: string, headers: Record<string, string> = {}) {
  const seen = { bytes: 0 };
  const body = new ReadableStream<Uint8Array>({ pull(c) {
    if (seen.bytes >= 40_000_000) return c.close();
    seen.bytes += 100_000; c.enqueue(new Uint8Array(100_000));
  } });
  return { seen, request: new Request(`http://localhost:3000${path}`, { method: "POST", headers, body, duplex: "half" } as RequestInit) };
}

test("a stranger cannot make the server hold a huge body", async () => {
  for (const [path, post] of [["/api/webhooks/linear", linearWebhook], ["/api/auth/sign-in/email", authPost]] as const) {
    const { seen, request } = endless(path, { "content-type": "application/json" });
    expect((await post(request)).status).toBe(413);
    expect(seen.bytes).toBeLessThan(2_000_000);
  }
});

test("an upload that hides its size stops at the limit", async () => {
  const owner = await signedInUser("owner@acme.com");
  await createOrg(owner, "acme");
  request.headers = owner.headers;
  const { seen, request: big } = endless("/api/knowledge", { "content-type": "multipart/form-data; boundary=x" });
  expect((await upload(big)).status).toBe(413);
  expect(seen.bytes).toBeLessThan(22_000_000);
});
