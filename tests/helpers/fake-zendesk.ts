import { createHmac, randomUUID } from "node:crypto";

type Comment = { id: number; author_id: number; public: boolean; plain_body: string; created_at: string; attachments: { file_name: string }[]; key?: string };
type Ticket = { id: number; subject: string; status: string; created_at: string; updated_at: string; requester_id: number; tags: string[]; followup_ids: number[]; comments: Comment[]; source?: number };
export const CUSTOMER = 1, AGENT = 2, ADMIN = 3, CHATTER = 4;

/** A small Zendesk that keeps its tickets in memory and answers like the real one, for tests and the browser tests. */
export class FakeZendesk {
  users = [
    { id: CUSTOMER, name: "Dana Reyes", email: "dana@x.com" as string | null, role: "end-user" }, { id: AGENT, name: "Sam Agent", email: "sam@acme.com", role: "agent" },
    { id: ADMIN, name: "Ada Admin", email: "ada@acme.com", role: "admin" }, { id: CHATTER, name: "Chat visitor", email: null, role: "end-user" },
  ];
  tickets = new Map<number, Ticket>();
  webhooks: { id: string; endpoint: string }[] = [];
  requests: { method: string; path: string; body: Record<string, unknown> | null; headers: Headers }[] = [];
  readonly secret = "zendesk-signing-secret";
  headers: Record<string, string> = {};
  connectedAs = ADMIN;
  /** Two at a time, so that every test also covers reading further pages. */
  pageSize = 2;
  private ids = 100;
  private clock = Date.now();

  /** Zendesk's times have whole seconds. Each change gets a later one. */
  private tick(at?: Date | string) { this.clock = Math.max(this.clock + 1000, Date.now()); return new Date(Math.floor((at ? new Date(at).getTime() : this.clock) / 1000) * 1000).toISOString().replace(".000", ""); }
  add(o: { subject?: string; body?: string; by?: number; status?: string; at?: Date | string } = {}): number {
    const id = this.ids++, at = this.tick(o.at), by = o.by ?? CUSTOMER;
    this.tickets.set(id, { id, subject: o.subject ?? "Export stops", status: o.status ?? "new", created_at: at, updated_at: at, requester_id: by, tags: [], followup_ids: [],
      comments: [{ id: this.ids++, author_id: by, public: true, plain_body: o.body ?? "Why does my export stop?", created_at: at, attachments: [] }] });
    return id;
  }
  comment(id: number, body: string, o: { by?: number; public?: boolean; files?: string[]; key?: string } = {}): number {
    const t = this.tickets.get(id)!, by = o.by ?? CUSTOMER, at = this.tick(), commentId = this.ids++;
    t.comments.push({ id: commentId, author_id: by, public: o.public ?? true, plain_body: body, created_at: at, attachments: (o.files ?? []).map((file_name) => ({ file_name })), key: o.key });
    t.updated_at = at;
    if (by === CUSTOMER ? t.status !== "new" : t.status === "new" && o.public !== false) t.status = "open";
    return commentId;
  }
  set(id: number, change: Partial<Pick<Ticket, "status" | "subject" | "tags">>) { Object.assign(this.tickets.get(id)!, change, { updated_at: this.tick() }); }
  bodies(id: number, isPublic: boolean) { return this.tickets.get(id)!.comments.filter((c) => c.public === isPublic).map((c) => c.plain_body); }
  /** What Zendesk would send about a ticket. */
  event(id: number, o: { type?: string; eventId?: string; at?: Date; secret?: string } = {}) {
    const raw = JSON.stringify({ id: o.eventId ?? randomUUID(), type: `zen:event-type:${o.type ?? "ticket.comment_added"}`, detail: { id: String(id) }, event: {} }), time = (o.at ?? new Date()).toISOString();
    return { raw, headers: { "content-type": "application/json", "x-zendesk-webhook-signature-timestamp": time,
      "x-zendesk-webhook-signature": createHmac("sha256", o.secret ?? this.secret).update(time + raw).digest("base64") } };
  }

  answer(method: string, path: string, body: Record<string, unknown> | null = null, headers = new Headers()): Response {
    this.requests.push({ method, path, body, headers });
    const json = (value: unknown, status = 200) => Response.json(value, { status, headers: this.headers });
    const url = new URL(path, "http://z"), [, ticketId, what] = /^\/api\/v2\/tickets\/(\d+)(?:\/(\w+))?\.json$/.exec(url.pathname) ?? [];
    const page = (name: string, items: unknown[]) => {
      const from = Number(url.searchParams.get("page[after]") ?? 0), to = from + this.pageSize, more = to < items.length;
      return json({ [name]: items.slice(from, to), users: this.users, meta: { has_more: more, after_cursor: more ? String(to) : null } });
    };
    if (url.pathname === "/oauth/tokens") return json({ access_token: `access-${this.ids++}`, refresh_token: `refresh-${this.ids++}`, expires_in: 7200 });
    if (url.pathname === "/api/v2/users/me.json") return json({ user: this.users.find((u) => u.id === this.connectedAs) });
    if (url.pathname === "/api/v2/webhooks" && method === "GET") return json({ webhooks: this.webhooks });
    if (url.pathname === "/api/v2/webhooks") { const w = { id: `wh-${this.ids++}`, endpoint: (body!.webhook as { endpoint: string }).endpoint }; this.webhooks.push(w); return json({ webhook: w }, 201); }
    if (url.pathname.endsWith("/signing_secret")) return json({ signing_secret: { algorithm: "SHA256", secret: this.secret } });
    if (method === "DELETE") { this.webhooks = this.webhooks.filter((w) => !url.pathname.endsWith(w.id)); return new Response(null, { status: 204 }); }
    if (url.pathname === "/api/v2/incremental/tickets/cursor.json") {
      const since = Number(url.searchParams.get("cursor") ?? Number(url.searchParams.get("start_time")) * 1000);
      const all = [...this.tickets.values()].filter((t) => Date.parse(t.updated_at) > since).sort((a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at)), items = all.slice(0, this.pageSize);
      return json({ tickets: items.map(({ comments, ...t }) => (void comments, t)), after_cursor: String(items.length ? Date.parse(items.at(-1)!.updated_at) : since), end_of_stream: all.length <= this.pageSize });
    }
    if (url.pathname === "/api/v2/tickets.json") {
      const t = body!.ticket as { via_followup_source_id: number; requester_id: number; subject: string; comment: { body: string; public: boolean } };
      const id = this.add({ subject: t.subject, by: t.requester_id, body: t.comment.body });
      Object.assign(this.tickets.get(id)!.comments[0], { public: t.comment.public, author_id: this.connectedAs });
      this.tickets.get(id)!.source = t.via_followup_source_id;
      this.tickets.get(t.via_followup_source_id)!.followup_ids.push(id);
      return json({ ticket: { id } }, 201);
    }
    const ticket = this.tickets.get(Number(ticketId));
    if (!ticket) return json({ error: "RecordNotFound" }, 404);
    if (what === "comments") return page("comments", ticket.comments);
    if (what === "audits") return page("audits", ticket.comments.map((c) => ({ metadata: { system: {}, custom: c.key ? { support_desk: c.key } : {} }, events: [{ id: c.id, type: "Comment" }] })));
    if (method === "PUT") {
      const change = body!.ticket as { status?: string; comment?: { body: string; public: boolean }; metadata?: { support_desk: string }; safe_update?: boolean; updated_stamp?: string };
      if (ticket.status === "closed") return json({ error: "RecordInvalid" }, 422);
      if (change.safe_update && Date.parse(ticket.updated_at) > Date.parse(change.updated_stamp!)) return json({ error: "UpdateConflict" }, 409);
      const id = change.comment && this.comment(ticket.id, change.comment.body, { by: this.connectedAs, public: change.comment.public, key: change.metadata?.support_desk });
      if (change.status) this.set(ticket.id, { status: change.status });
      return json({ ticket: { id: ticket.id }, audit: { metadata: {}, events: id ? [{ id, type: "Comment" }] : [] } });
    }
    const { comments, ...rest } = ticket;
    return void comments, json({ ticket: rest, users: this.users });
  }
}
