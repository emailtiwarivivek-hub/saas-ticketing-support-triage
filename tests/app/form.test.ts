import { submitForm } from "../../src/connectors/form/submit";
import { organization } from "../../src/db/auth-schema";
import { systemDb } from "../../src/db/client";
import { formSubmissions, messages, tickets } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { processInbound } from "../../src/worker/process-inbound";
import { queuedJobs, resetDb } from "../helpers/db";

const now = new Date();
beforeEach(async () => {
  await resetDb();
  await systemDb.insert(organization).values({ id: "org_acme", slug: "acme", name: "Acme", createdAt: now });
});
const good = { name: "Dana", email: "Dana@x.com", subject: "Export stops", message: "Why?", website: "" };
const send = (change = {}, ip = "1.1.1.1", at = now) => submitForm("acme", { ...good, ...change }, ip, at);

test("the web form creates a ticket through the same path as email", async () => {
  expect(await send({ message: "Why\0?" })).toEqual({});
  const [{ data }] = await queuedJobs("process-inbound");
  await processInbound(data, now);
  const saved = await withTenant("org_acme", async (tx) => [await tx.select().from(tickets), await tx.select().from(messages)]);
  expect(saved).toMatchObject([[{ number: 1, subject: "Export stops" }], [{ bodyText: "Why?", kind: "inbound" }]]);
  expect(await queuedJobs("run-agent")).toHaveLength(1);
  expect(JSON.stringify(await withTenant("org_acme", (tx) => tx.select().from(formSubmissions)))).not.toMatch(/x\.com|1\.1\.1\.1/);
});

test("5 per address and 20 per IP each hour, even when sent at once", async () => {
  const same = await Promise.all(Array.from({ length: 7 }, (_, i) => send({ email: i % 2 ? "dana@x.com" : "DANA@x.com" }, `2.2.2.${i}`)));
  expect(same.filter((r) => r.error)).toHaveLength(2);
  for (let i = 0; i < 20; i++) expect(await send({ email: `p${i}@x.com` }, "3.3.3.3")).toEqual({});
  expect((await send({ email: "p20@x.com" }, "3.3.3.3")).error).toMatch(/Too many/);
  expect(await send({}, "3.3.3.3", new Date(now.getTime() + 3_600_001))).toEqual({});
});

test("filled hidden fields, bad input and unknown forms are refused", async () => {
  expect((await send({ website: "spam" })).error).toBe("Your message could not be sent.");
  expect((await send({ email: "nope" })).error).toBe("Enter a valid email address.");
  expect((await send({ message: "  " })).error).toBe("Write a message.");
  expect((await submitForm("nobody", good, "1.1.1.1", now)).error).toMatch(/no longer/);
  expect(await queuedJobs("process-inbound")).toEqual([]);
});
