import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { organization, twoFactor } from "better-auth/plugins";
import { systemDb } from "../db/client";
import * as schema from "../db/auth-schema";
import { findOrg } from "../db/org-lookup";
import { env } from "../env";
import { getMailer } from "../email/mailer";
import { isValidSlug } from "./orgs";
import { allowSignIn, clearSignIns } from "./sign-in-limit";

const mail = (to: string, subject: string, text: string) =>
  getMailer().send({ from: env.SYSTEM_EMAIL_FROM, to, subject, text });

export const auth = betterAuth({
  appName: "Support desk",
  baseURL: env.APP_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(systemDb, { provider: "pg", schema }),
  advanced: { ipAddress: { ipAddressHeaders: [env.CLIENT_IP_HEADER] } },
  // Stored in Postgres so limits survive restarts and apply across app instances.
  rateLimit: {
    storage: "database",
    // Invitations go to any address from our domain, so they must not be useful for spam.
    customRules: { "/organization/invite-member": { window: 3600, max: 30 } },
  },
  // Without the details, which can hold email addresses.
  logger: { log: (level, message, ...details) =>
    console[level === "error" ? "error" : "warn"]("sign-in:", message, ...details.filter((d) => d instanceof Error).map((e) => e.name)) },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-in/email" && !await allowSignIn(String(ctx.body?.email)))
        throw new APIError("TOO_MANY_REQUESTS", { message: "Too many attempts for this address. Wait 15 minutes, or reset your password." });
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-in/email" && !(ctx.context.returned instanceof Error)) await clearSignIns(String(ctx.body.email));
    }),
  },
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    minPasswordLength: 12,
    revokeSessionsOnPasswordReset: true,
    onPasswordReset: ({ user }) => clearSignIns(user.email),
    sendResetPassword: ({ user, url }) =>
      mail(user.email, "Reset your password", `Choose a new password:\n${url}\n\nIf you did not ask for this, ignore this email.`),
  },
  emailVerification: {
    sendOnSignUp: true,
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: ({ user, url }) =>
      mail(user.email, "Confirm your email address", `Confirm your address to finish signing up:\n${url}`),
  },
  plugins: [
    organization({
      disableOrganizationDeletion: true,
      organizationLimit: 5,
      cancelPendingInvitationsOnReInvite: true,
      requireEmailVerificationOnInvitation: true,
      sendInvitationEmail: (d) =>
        mail(d.email, `Join ${d.organization.name} on Support desk`,
          `${d.inviter.user.name} invited you to join ${d.organization.name}.\n${env.APP_URL}/accept-invite?id=${d.id}`),
      organizationHooks: {
        beforeCreateOrganization: async ({ organization }) => {
          if (!isValidSlug(organization.slug ?? ""))
            throw new APIError("BAD_REQUEST", { message: "Use 3-40 lowercase letters, numbers or hyphens for the address." });
          // Customers of a deleted organisation may still write to its address, so nobody else can have it.
          if (await findOrg("retired_slug", organization.slug!))
            throw new APIError("BAD_REQUEST", { message: "This address is taken. Choose another one." });
        },
        // The slug is the inbound email address, so changing it would lose mail.
        beforeUpdateOrganization: async ({ organization }) => {
          if (organization.slug !== undefined)
            throw new APIError("BAD_REQUEST", { message: "The address cannot be changed." });
        },
      },
    }),
    twoFactor(),
    nextCookies(),
  ],
});
