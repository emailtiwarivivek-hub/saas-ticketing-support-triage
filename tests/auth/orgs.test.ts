import { auth } from "../../src/auth/server";
import { findOrgBySlug, isMember, isValidSlug, listMembers } from "../../src/auth/orgs";
import { createOrg, joinOrg, signedInUser } from "../helpers/auth";
import { resetDb } from "../helpers/db";

beforeEach(resetDb);

test("slugs must match /^[a-z0-9-]{3,40}$/", async () => {
  const owner = await signedInUser("owner@acme.com");
  expect(isValidSlug("acme\n")).toBe(false);
  await expect(createOrg(owner, "Acme+1")).rejects.toThrow(/lowercase/);
  const org = await createOrg(owner, "acme");
  expect(await findOrgBySlug("acme")).toEqual({ id: org.id, slug: "acme", name: "acme" });
  expect(await findOrgBySlug("other")).toBeNull();
});

test("a slug cannot be changed, but a name can", async () => {
  const owner = await signedInUser("owner@acme.com");
  const org = await createOrg(owner, "acme");
  const update = (data: { slug?: string; name?: string }) =>
    auth.api.updateOrganization({ body: { organizationId: org.id, data }, headers: owner.headers });
  await expect(update({ slug: "other" })).rejects.toThrow(/cannot be changed/);
  await update({ name: "Acme Ltd" });
  expect((await findOrgBySlug("acme"))?.name).toBe("Acme Ltd");
});

test("a member cannot invite; an admin can", async () => {
  const owner = await signedInUser("owner@acme.com");
  const org = await createOrg(owner, "acme");
  const dana = await joinOrg(owner, org.id, "dana@acme.com", "member");
  const lee = await joinOrg(owner, org.id, "lee@acme.com", "admin");
  const invite = (by: { headers: Headers }) => auth.api.createInvitation({
    body: { email: "new@acme.com", role: "member", organizationId: org.id }, headers: by.headers });
  await expect(invite(dana)).rejects.toThrow(/not allowed/i);
  expect((await invite(lee)).email).toBe("new@acme.com");
  expect((await listMembers(org.id)).map((m) => m.email)).toEqual(["dana@acme.com", "lee@acme.com", "owner@acme.com"]);
});

test("an invitation cannot be accepted by a different email address", async () => {
  const owner = await signedInUser("owner@acme.com");
  const org = await createOrg(owner, "acme");
  const invite = await auth.api.createInvitation({
    body: { email: "dana@acme.com", role: "member", organizationId: org.id }, headers: owner.headers });
  const eve = await signedInUser("eve@x.com");
  await expect(auth.api.acceptInvitation({ body: { invitationId: invite.id }, headers: eve.headers }))
    .rejects.toThrow(/not the recipient/i);
  expect(await isMember(org.id, eve.id)).toBe(false);
});

test("an unconfirmed email address cannot sign in", async () => {
  const body = { email: "a@x.com", password: "correct horse battery", name: "A" };
  await auth.api.signUpEmail({ body });
  await expect(auth.api.signInEmail({ body })).rejects.toThrow(/not verified/i);
});
