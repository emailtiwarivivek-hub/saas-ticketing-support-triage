import { z } from "zod";
import { ConflictError } from "../../core/errors";
import { withTenant } from "../../db/tenant";
import { accessToken, needsAttention } from "../connections";
import { ConnectionLostError, ServiceUnavailableError, TicketClosedError } from "../errors";
import type { ExternalComment, ExternalTicket, Helpdesk, StatusChange } from "../helpdesk";
import { call, type Call } from "./api";
import { toStatus } from "./map";

// https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/, checked 2026-12-28

const id = z.number().int().transform(String);
const user = z.object({ id, name: z.string(), email: z.string().nullish(), role: z.string().nullish() });
const ticket = z.object({
  id, subject: z.string().nullish(), raw_subject: z.string().nullish(), status: z.string(), created_at: z.coerce.date(), updated_at: z.string(),
  requester_id: id, tags: z.array(z.string()).nullish(), followup_ids: z.array(id).nullish(),
});
const comment = z.object({
  id, author_id: z.number().int().transform(String), public: z.boolean(), plain_body: z.string().nullish(), body: z.string().nullish(), created_at: z.coerce.date(),
  attachments: z.array(z.object({ file_name: z.string() })).nullish(),
});
const paged = { meta: z.object({ has_more: z.boolean(), after_cursor: z.string().nullish() }) };
const audit = z.object({
  metadata: z.object({ custom: z.object({ support_desk: z.string().optional() }).nullish().catch(null) }).nullish(),
  events: z.array(z.object({ id, type: z.string() })),
});
const MARK = "support_desk", TRIES = 3;

export class ZendeskHelpdesk implements Helpdesk {
  constructor(private orgId: string, readonly connectionId: string, private subdomain: string, private background: boolean) {}

  private async request<T>(path: string, schema: z.ZodType<T>, options: Call = {}): Promise<T | null> {
    const { orgId, connectionId, subdomain } = this, how = { ...options, background: this.background };
    const token = await accessToken(orgId, connectionId);
    let result = await call(subdomain, token, path, how);
    if (result === "unauthorized") result = await call(subdomain, await accessToken(orgId, connectionId, token), path, how);
    if (result === "unauthorized") {
      await withTenant(orgId, (tx) => needsAttention(tx, orgId, connectionId));
      throw new ConnectionLostError();
    }
    return result === null ? null : schema.parse(result);
  }

  /** Follows the cursor rather than the links in the answer, so requests cannot be sent elsewhere. */
  private async all<T extends { meta: { has_more: boolean; after_cursor?: string | null } }>(path: string, schema: z.ZodType<T>): Promise<T[]> {
    const pages: T[] = [];
    for (let after = ""; ;) {
      const page = await this.request(`${path}page[size]=100${after && `&page[after]=${encodeURIComponent(after)}`}`, schema);
      if (!page) return pages;
      pages.push(page);
      if (!page.meta.has_more || !page.meta.after_cursor) return pages;
      after = page.meta.after_cursor;
    }
  }

  private read = (externalId: string) => this.request(`/api/v2/tickets/${externalId}.json?include=users`, z.object({ ticket, users: z.array(user).nullish() }));

  private async comments(externalId: string): Promise<ExternalComment[]> {
    const pages = await this.all(`/api/v2/tickets/${externalId}/comments.json?include=users&`, z.object({ comments: z.array(comment), users: z.array(user).nullish(), ...paged }));
    const users = new Map(pages.flatMap((p) => p.users ?? []).map((u) => [u.id, u]));
    return pages.flatMap((p) => p.comments).map((c) => {
      const author = users.get(c.author_id);
      return {
        externalId: c.id, public: c.public, createdAt: c.created_at, body: c.plain_body ?? c.body ?? "", files: (c.attachments ?? []).map((a) => a.file_name),
        author: { externalId: c.author_id, name: author?.name ?? "Unknown", email: author?.email ?? null },
        // Anyone we cannot name counts as a customer, so their text is never treated as ours.
        isStaff: author?.role === "agent" || author?.role === "admin",
      };
    });
  }

  async getTicket(externalId: string): Promise<ExternalTicket | null> {
    const found = await this.read(externalId);
    if (!found || found.ticket.status === "deleted") return null;
    const { ticket: t, users } = found, requester = users?.find((u) => u.id === t.requester_id);
    return {
      externalId: t.id, subject: t.raw_subject || t.subject || "(no subject)", status: toStatus(t.status), closed: t.status === "closed",
      merged: t.tags?.includes("closed_by_merge") ?? false, createdAt: t.created_at, updatedAt: new Date(t.updated_at),
      requester: { externalId: t.requester_id, name: requester?.name ?? "Unknown", email: requester?.email ?? null },
      comments: await this.comments(externalId),
    };
  }

  async listChangedSince(cursor: string | null, since: Date) {
    // Zendesk refuses a start less than a minute ago.
    const start = Math.floor(Math.min(since.getTime(), Date.now() - 120_000) / 1000);
    const page = await this.request(`/api/v2/incremental/tickets/cursor.json?${cursor ? `cursor=${encodeURIComponent(cursor)}` : `start_time=${start}`}`,
      z.object({ tickets: z.array(z.object({ id, updated_at: z.coerce.date() })), after_cursor: z.string().nullish(), end_of_stream: z.boolean() }));
    if (!page) throw new ServiceUnavailableError("no export");
    return { changes: page.tickets.map((t) => ({ externalId: t.id, updatedAt: t.updated_at })), next: page.after_cursor ?? cursor ?? "", done: page.end_of_stream || !page.after_cursor };
  }

  async addComment(externalId: string, input: Parameters<Helpdesk["addComment"]>[1]): Promise<{ commentId: string }> {
    const { known, status } = input;
    for (let i = 1; ; i++) {
      const now = await this.open(externalId);
      // Read after the ticket's time, and Zendesk refuses the change if anything happened after that time.
      if (known && (await this.comments(externalId)).some((c) => c.public && !known.has(c.externalId))) throw new ConflictError();
      try {
        const saved = await this.request(`/api/v2/tickets/${externalId}.json`, z.object({ audit }), { method: "PUT", body: { ticket: {
          comment: { body: input.body, public: input.public }, metadata: { [MARK]: input.idempotencyKey },
          ...(status && toStatus(now.status) === status.from && { status: status.to }),
          ...(known && { safe_update: true, updated_stamp: now.updated_at }),
        } } });
        const commentId = saved?.audit.events.find((e) => e.type === "Comment")?.id;
        if (!commentId) throw new ServiceUnavailableError("no comment in the answer");
        return { commentId };
      } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
        if (i === TRIES) throw new ServiceUnavailableError("keeps changing");
      }
    }
  }

  async ownComments(externalId: string): Promise<Map<string, string>> {
    const pages = await this.all(`/api/v2/tickets/${externalId}/audits.json?`, z.object({ audits: z.array(audit), ...paged }));
    return new Map(pages.flatMap((p) => p.audits).flatMap((a) => {
      const key = a.metadata?.custom?.support_desk, commentId = a.events.find((e) => e.type === "Comment")?.id;
      return key && commentId ? [[key, commentId] as const] : [];
    }));
  }

  async setStatus(externalId: string, { from, to }: StatusChange): Promise<boolean> {
    for (let i = 1; ; i++) {
      const now = await this.open(externalId), status = toStatus(now.status);
      if (status === to) return true;
      if (status !== from) return false;
      try {
        await this.request(`/api/v2/tickets/${externalId}.json`, z.unknown(), { method: "PUT", body: { ticket: { status: to, safe_update: true, updated_stamp: now.updated_at } } });
        return true;
      } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
        if (i === TRIES) throw new ServiceUnavailableError("keeps changing");
      }
    }
  }

  async openFollowUp(externalId: string, body: string): Promise<void> {
    const found = await this.read(externalId);
    if (!found || found.ticket.followup_ids?.length) return;
    await this.request("/api/v2/tickets.json", z.unknown(), { method: "POST", body: { ticket: {
      via_followup_source_id: Number(externalId), requester_id: Number(found.ticket.requester_id), subject: found.ticket.raw_subject || found.ticket.subject || "Follow-up", comment: { body, public: false },
    } } });
  }

  private async open(externalId: string) {
    const found = await this.read(externalId);
    if (!found || ["closed", "deleted"].includes(found.ticket.status)) throw new TicketClosedError();
    return found.ticket;
  }
}
