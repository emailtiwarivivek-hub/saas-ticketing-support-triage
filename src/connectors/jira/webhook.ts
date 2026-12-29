import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { ConnectionSettings } from "../../db/schema";
import { env } from "../../env";
import { call } from "./api";

// https://developer.atlassian.com/cloud/jira/platform/webhooks/, checked 2026-12-28

type Registered = Pick<ConnectionSettings, "webhookId" | "webhookExpiresAt">;
type Site = Pick<ConnectionSettings, "cloudId" | "teams" | "webhookId">;
const LASTS_MS = 30 * 86_400_000;

/** Empty when Jira refuses. Changes are then found once a day. */
export async function addWebhook(token: string, { cloudId, teams }: Site): Promise<Registered> {
  if (!teams.length) return {};
  try {
    const { webhookRegistrationResult: [made] } = z.object({ webhookRegistrationResult: z.array(z.object({ createdWebhookId: z.number().optional() })) })
      .parse(await call(cloudId!, token, "/webhook", { method: "POST", body: { url: new URL("/api/webhooks/jira", env.APP_URL).href, webhooks: [{
        // A filter is required, and it may name projects but not our label.
        jqlFilter: `project in (${teams.map((t) => t.id).join(", ")})`, events: ["jira:issue_updated", "jira:issue_deleted"] }] } }));
    return made?.createdWebhookId ? { webhookId: String(made.createdWebhookId), webhookExpiresAt: new Date(Date.now() + LASTS_MS).toISOString() } : {};
  } catch (e) {
    console.error("jira webhook not added", { error: e instanceof Error ? e.name : "unknown" });
    return {};
  }
}

/** Another 30 days, or a new webhook if this one is gone. Empty when neither works. */
export async function renewWebhook(token: string, site: Site): Promise<Registered> {
  if (site.webhookId) try {
    const { expirationDate } = z.object({ expirationDate: z.string() }).parse(await call(site.cloudId!, token, "/webhook/refresh", { method: "PUT", body: { webhookIds: [Number(site.webhookId)] } }));
    const until = new Date(expirationDate.replace(/([+-]\d\d)(\d\d)$/, "$1:$2"));
    if (until.getTime() > Date.now()) return { webhookId: site.webhookId, webhookExpiresAt: until.toISOString() };
  } catch { /* a new one below */ }
  await removeWebhook(token, site);
  return addWebhook(token, site);
}

export async function removeWebhook(token: string, { cloudId, webhookId }: Pick<ConnectionSettings, "cloudId" | "webhookId">): Promise<void> {
  if (webhookId) await call(cloudId!, token, "/webhook", { method: "DELETE", body: { webhookIds: [Number(webhookId)] } }).catch(() => {});
}

const claims = z.object({ exp: z.number().optional(), iat: z.number().optional() });
const event = z.object({ timestamp: z.number(), webhookEvent: z.string(), issue: z.object({ id: z.string().regex(/^\d+$/), self: z.url() }) });
const MAX_AGE_MS = 24 * 3_600_000;

/** Checks the token that Jira signs with our client secret, then reads which issue changed. Null means it must not be trusted. */
export function readWebhook(raw: string, authorization: string | null, secret: string | undefined, now: Date): { site: string; type: string; issueId: string; timestamp: number } | null {
  const [head, payload, signature, ...rest] = /^(?:Bearer|JWT) (\S+)$/i.exec(authorization ?? "")?.[1].split(".") ?? [];
  if (!secret || !signature || rest.length) return null;
  const read = (part: string): unknown => { try { return JSON.parse(Buffer.from(part, "base64url").toString()); } catch { return null; } };
  if ((read(head) as { alg?: string } | null)?.alg !== "HS256") return null;
  const expected = createHmac("sha256", secret).update(`${head}.${payload}`).digest(), given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const claimed = claims.safeParse(read(payload)), seconds = now.getTime() / 1000;
  if (!claimed.success || (claimed.data.exp !== undefined && claimed.data.exp < seconds) || (claimed.data.iat !== undefined && claimed.data.iat > seconds + 300)) return null;
  const body = event.safeParse(read(Buffer.from(raw).toString("base64url")));
  // Jira repeats failed messages for some hours.
  if (!body.success || Math.abs(now.getTime() - body.data.timestamp) > MAX_AGE_MS) return null;
  const { issue, webhookEvent, timestamp } = body.data;
  return { site: new URL(issue.self).hostname, type: webhookEvent, issueId: issue.id, timestamp };
}
