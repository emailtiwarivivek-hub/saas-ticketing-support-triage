# Milestone 1: Ticketing Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A customer email becomes a ticket, a teammate replies from the inbox, and the thread stays intact, with each organisation's data isolated.

**Architecture:** One Next.js app serves screens and webhooks; one worker process runs jobs. Webhooks only store the raw email and queue a job in the same transaction, so accepted mail is never lost. All ticket data goes through `withTenant`, which sets the organisation for Postgres row-level security.

**Tech Stack:** Node 24, npm, TypeScript, Next.js 16.5, Drizzle 0.45, Postgres 17 (Docker), pg-boss 12, Better Auth 1.7, Postmark 5, Zod 4, Tailwind, Vitest 5, Playwright 1.66.

**Spec:** `docs/superpowers/specs/2026-12-27-support-desk-design.md`

## Global Constraints

- Project root is `C:\Users\vivek\Documents\saas-ai-products\support-desk`; paths below are relative to it. Scripts must run on Windows.
- No AI code in this milestone, and never any in `src/core/`.
- Row-level security is enabled **and forced** on every table in the `app` schema.
- Organisation IDs come from the session or the inbound address, never from form or URL input.
- Email bodies and addresses are never logged. Log IDs only.
- Customer HTML is never rendered. Convert it to text.
- Commit `package-lock.json`. Never commit `.env`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. **The provider delivers the same email twice:** one message, not two (Task 5).
2. **An out-of-office reply lands on a solved ticket:** stored, but the ticket stays solved (Task 5).
3. **An email has no subject, or only HTML:** still a readable ticket (Task 5).
4. **The customer writes again while a teammate is typing:** the teammate is warned before sending (Task 4).
5. **The worker dies while sending:** the reply shows "delivery unknown" and is never silently sent twice (Task 6).

## Database roles

| Role | Used by | Access |
|---|---|---|
| `support_owner` | migrations only | owns schemas `app` and `auth` |
| `support_app` | ticket code | `app` tables under RLS; insert jobs in `pgboss`; nothing in `auth` |
| `support_system` | login and job runner | `auth` tables; owns `pgboss`; nothing in `app` |

None is a superuser or has `BYPASSRLS`.

---

### Task 1: Project, database and tenant isolation

**Files:**
- Create: Next.js scaffold (App Router, `src/`, Tailwind, ESLint, alias `@/*`), `compose.yaml`, `docker/init.sql`, `.env.example`, `src/env.ts`, `src/db/schema.ts`, `src/db/client.ts`, `src/db/tenant.ts`, `src/db/migrate.ts`, `drizzle.config.ts`, `drizzle/`, `vitest.config.ts`
- Test: `tests/db/isolation.test.ts`, `tests/helpers/db.ts`

**Interfaces:**
- Produces:
  - `type Tx`: the Drizzle transaction type
  - `withTenant<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T>`
  - `appPool: Pool`, `systemPool: Pool`, `env` (Zod-parsed)
  - test helper `resetDb(): Promise<void>`
  - npm scripts `dev`, `worker`, `db:up`, `db:migrate`, `test`, `typecheck`, `lint`, `e2e`

**Schema** (`app` schema; IDs are `uuid` defaulting to `gen_random_uuid()`, times are `timestamptz`, every table has `org_id text not null`):

| Table | Columns beyond `id`, `org_id`, `created_at` |
|---|---|
| `contacts` | `email` (lowercase), `name`; unique `(org_id, email)` |
| `tickets` | `number int`, `subject`, `status`, `priority`, `contact_id`, `assignee_id text null`, `reply_token` (unique), `first_response_due_at`, `first_responded_at`, `resolution_due_at`, `solved_at`, `paused_at`, `first_response_breached_at`, `resolution_breached_at`, `updated_at`; unique `(org_id, number)` |
| `messages` | `ticket_id`, `kind` (`inbound`/`reply`/`note`), `author_user_id null`, `contact_id null`, `body_text`, `email_message_id null`, `is_automated bool`, `delivery` (`none`/`queued`/`sending`/`sent`/`failed`/`unknown`); unique `(org_id, email_message_id)` |
| `attachments` | `message_id`, `filename`, `content_type`, `size_bytes`, `content bytea` |
| `ticket_counters` | `org_id` is the primary key, `last_number int` |
| `inbound_emails` | `provider_message_id`, `payload jsonb null`, `processed_at`, `error`; unique `(org_id, provider_message_id)` |
| `audit_events` | `ticket_id null`, `actor_type` (`user`/`contact`/`system`), `actor_id null`, `action`, `data jsonb` |

Foreign keys between tenant tables are composite on `(org_id, id)`, so a row can never point into another organisation.

- [ ] **Step 1:** Scaffold with `create-next-app` in a temporary sibling folder and copy it in, because this folder already contains `docs/`. Install the stack above. `compose.yaml` runs `postgres:17` on host port `5433`, with databases `support` and `support_test`. `docker/init.sql` creates the three roles with development-only passwords.

- [ ] **Step 2: Write the failing tests.** `support_test` is used, connected as `support_app`.

```ts
const insertContact = (tx: Tx, orgId: string) =>
  tx.insert(contacts).values({ orgId, email: "a@x.com", name: "A" });

test("an organisation sees only its own rows", async () => {
  await withTenant("org_a", (tx) => insertContact(tx, "org_a"));
  expect(await withTenant("org_b", (tx) => tx.select().from(contacts))).toEqual([]);
});
test("writing a row for another organisation is rejected", async () => {
  await expect(withTenant("org_a", (tx) => insertContact(tx, "org_b"))).rejects.toThrow();
});
test("without a tenant, no rows are visible", async () => {
  await withTenant("org_a", (tx) => insertContact(tx, "org_a"));
  expect((await appPool.query("select * from app.contacts")).rows).toEqual([]);
});
test("tenant does not leak to the next use of a pooled connection", async () => {
  await withTenant("org_a", (tx) => insertContact(tx, "org_a"));
  const rows = await Promise.all(
    Array.from({ length: 20 }, () => appPool.query("select * from app.contacts")));
  expect(rows.every((r) => r.rows.length === 0)).toBe(true);
});
test("every app table has RLS enabled and forced", async () => {
  const { rows } = await appPool.query(`select relname from pg_class
    where relnamespace = 'app'::regnamespace and relkind = 'r'
    and not (relrowsecurity and relforcerowsecurity)`);
  expect(rows).toEqual([]);
});
test("the app role cannot read login data", async () => {
  await expect(appPool.query('select * from auth."user"')).rejects.toThrow(/permission denied/);
});
```

- [ ] **Step 3:** Run `npm run db:up; npm test`. Expected: FAIL, tables missing.

- [ ] **Step 4: Implement.** `withTenant` opens a transaction and runs `select set_config('app.org_id', $1, true)`; the `true` limits it to that transaction. An empty `orgId` throws. Generate the table migration with drizzle-kit, then add a custom SQL migration applying this to every table:

```sql
alter table app.contacts enable row level security;
alter table app.contacts force row level security;
create policy tenant on app.contacts
  using (org_id = nullif(current_setting('app.org_id', true), ''))
  with check (org_id = nullif(current_setting('app.org_id', true), ''));
```

`audit_events` grants `support_app` only `select, insert`. The `auth."user"` test passes fully once Task 2 creates that table; here, denied access to the `auth` schema is what it checks.

- [ ] **Step 5:** Run `npm test; npm run typecheck`. Expected: PASS.
- [ ] **Step 6:** Commit `feat: project scaffold with tenant isolation`.

---

### Task 2: Login, organisations and roles

**Files:**
- Create: `src/auth/server.ts`, `src/auth/client.ts`, `src/auth/session.ts`, `src/auth/orgs.ts`, `src/db/auth-schema.ts`, `src/app/api/auth/[...all]/route.ts`, `src/app/(auth)/{sign-in,sign-up,accept-invite}/page.tsx`, `src/app/(app)/settings/members/page.tsx`, `src/email/mailer.ts`
- Test: `tests/auth/session.test.ts`, `tests/auth/orgs.test.ts`

**Interfaces:**
- Consumes: `systemPool`, `env`
- Produces:
  - `type Role = "owner" | "admin" | "member"`; `type Member = { userId: string; orgId: string; role: Role }`
  - `requireMember(): Promise<Member>`: redirects to `/sign-in` with no session
  - `requireRole(member: Member, allowed: Role[]): void`: throws `ForbiddenError`
  - `findOrgBySlug(slug: string): Promise<{ id: string; slug: string; name: string } | null>`
  - `listMembers(orgId: string): Promise<{ userId: string; name: string; email: string }[]>`
  - `interface Mailer { send(m: OutgoingEmail): Promise<void> }`
  - `type OutgoingEmail = { from: string; to: string; subject: string; text: string; replyTo?: string; headers?: Record<string, string> }`
  - `getMailer(): Mailer`, chosen by `EMAIL_MODE=file|postmark`; `file` writes JSON into `.outbox/`

- [ ] **Step 1: Write the failing tests**
  - `requireMember rejects a session whose membership was removed`: delete the member row, keep the session, expect rejection.
  - `requireRole blocks a member from admin actions`: expect `ForbiddenError`.
  - `slugs must match /^[a-z0-9-]{3,40}$/`: `"Acme+1"` is rejected, `"acme"` accepted.
  - `a member cannot invite; an admin can`.
  - `an invitation cannot be accepted by a different email address`.

- [ ] **Step 2:** Run `npx vitest run tests/auth`. Expected: FAIL.
- [ ] **Step 3: Implement.** Use Better Auth email + password with verification required, the organization plugin, and the Drizzle adapter with `schemaName: "auth"` on `systemPool`. Generate the schema with its CLI, then inspect it: a known issue has produced bad output with the organization plugin. `requireMember` re-reads membership on every request instead of trusting the session alone. The slug becomes the inbound email address, so it cannot be changed after creation.
- [ ] **Step 4:** Run `npm test; npm run typecheck`. Expected: PASS, including Task 1's login-data test.
- [ ] **Step 5:** Commit `feat: login, organisations and roles`.

---

### Task 3: Ticket rules (pure code)

**Files:**
- Create: `src/core/types.ts`, `src/core/status.ts`, `src/core/sla.ts`
- Test: `tests/core/status.test.ts`, `tests/core/sla.test.ts`

**Interfaces:**
- Produces:
  - `type Status = "new" | "open" | "pending" | "solved"` (`pending` = waiting on the customer)
  - `type Priority = "low" | "normal" | "high" | "urgent"`
  - `type TicketEvent = "customer_message" | "automated_message" | "agent_reply" | "mark_pending" | "mark_solved" | "reopen"`
  - `nextStatus(current: Status, event: TicketEvent): Status`
  - `type SlaState = { firstResponseDueAt: Date; firstRespondedAt: Date | null; resolutionDueAt: Date; pausedAt: Date | null }`
  - `startSla(priority: Priority, createdAt: Date): SlaState`
  - `applyStatus(sla: SlaState, to: Status, now: Date): SlaState`
  - `changePriority(sla: SlaState, from: Priority, to: Priority): SlaState`

**Targets in minutes**

| Priority | First response | Resolution |
|---|---|---|
| urgent | 60 | 480 |
| high | 240 | 1440 |
| normal | 480 | 4320 |
| low | 1440 | 10080 |

- [ ] **Step 1: Write the failing tests**

```ts
test.each([
  ["new", "agent_reply", "pending"], ["open", "agent_reply", "pending"],
  ["solved", "agent_reply", "pending"], ["pending", "customer_message", "open"],
  ["solved", "customer_message", "open"], ["new", "customer_message", "new"],
  ["solved", "automated_message", "solved"], ["pending", "automated_message", "pending"],
  ["open", "mark_solved", "solved"], ["solved", "reopen", "open"],
] as const)("%s + %s -> %s", (from, event, to) => expect(nextStatus(from, event)).toBe(to));

const t0 = new Date("2027-01-04T09:00:00Z");
const min = (n: number) => new Date(t0.getTime() + n * 60_000);

test("urgent targets", () => expect(startSla("urgent", t0)).toEqual({
  firstResponseDueAt: min(60), firstRespondedAt: null, resolutionDueAt: min(480), pausedAt: null }));
test("pending time does not count", () => {
  const paused = applyStatus(startSla("urgent", t0), "pending", min(10));
  expect(applyStatus(paused, "open", min(130)).resolutionDueAt).toEqual(min(600));
});
test("solved then reopened also excludes the gap", () => {
  const solved = applyStatus(startSla("urgent", t0), "solved", min(10));
  expect(applyStatus(solved, "open", min(20)).resolutionDueAt).toEqual(min(490));
});
test("pending then solved keeps the original pause", () => {
  const p = applyStatus(startSla("urgent", t0), "pending", min(10));
  expect(applyStatus(p, "solved", min(50)).pausedAt).toEqual(min(10));
});
test("priority change shifts by the difference in targets", () =>
  expect(changePriority(startSla("normal", t0), "normal", "urgent").resolutionDueAt).toEqual(min(480)));
```

- [ ] **Step 2:** Run `npx vitest run tests/core`. Expected: FAIL.
- [ ] **Step 3:** Implement the functions with no imports from `db`, `auth` or `next`.
- [ ] **Step 4:** Run again. Expected: PASS.
- [ ] **Step 5:** Commit `feat: ticket status and SLA rules`.

---

### Task 4: Ticket operations and SLA jobs

**Files:**
- Create: `src/core/tickets.ts`, `src/core/audit.ts`, `src/core/errors.ts`, `src/worker/queue.ts`, `src/worker/index.ts`, `src/worker/sla-check.ts`
- Test: `tests/core/tickets.test.ts`, `tests/worker/sla-check.test.ts`

**Interfaces:**
- Consumes: `withTenant`, `Tx`, Task 3 functions
- Produces:
  - `type Actor = { type: "user" | "contact" | "system"; id: string | null }`
  - `type NewMessage = { bodyText: string; emailMessageId: string | null; isAutomated: boolean; attachments: NewAttachment[] }`
  - `type NewAttachment = { filename: string; contentType: string; content: Buffer }`
  - `createTicket(tx, orgId, input: { contactEmail: string; contactName: string; subject: string; message: NewMessage; now: Date }): Promise<{ ticketId: string; messageId: string }>`
  - `addCustomerMessage(tx, orgId, ticketId, contactEmail: string, m: NewMessage, now: Date): Promise<string>`
  - `replyToTicket(tx, orgId, input: { ticketId: string; userId: string; bodyText: string; lastSeenMessageId: string; now: Date }): Promise<string>`: throws `ConflictError`
  - `addNote(...)`: same input as a reply, without `lastSeenMessageId`
  - `updateTicket(tx, orgId, ticketId, change: { status?: Status; priority?: Priority; assigneeId?: string | null }, actor: Actor, now: Date): Promise<void>`
  - `type Jobs = { "process-inbound": { orgId: string; inboundId: string }; "send-reply": { orgId: string; messageId: string }; "sla-check": { orgId: string; ticketId: string; kind: "first_response" | "resolution" } }`
  - `enqueue<K extends keyof Jobs>(tx: Tx, name: K, data: Jobs[K], opts?: { startAfter?: Date }): Promise<void>`
  - `checkSla(job: Jobs["sla-check"], now: Date): Promise<void>`

- [ ] **Step 1: Write the failing tests**
  - `20 simultaneous createTicket calls get numbers 1-20`, all from one new contact, leaving one contact row.
  - `each organisation starts at number 1`.
  - `a reply sets first_responded_at once, moves to pending and queues send-reply`.
  - `a note changes neither status nor first_responded_at, and queues nothing`.
  - `a reply with a stale lastSeenMessageId throws ConflictError and saves nothing` *(Review Focus 4)*.
  - `a failed transaction leaves no queued job`: throw after `enqueue`, expect zero jobs.
  - `assigning to someone outside the organisation is rejected`.
  - `every operation writes one audit event with actor and changed values, without message text`.
  - `checkSla marks and audits a breach once` when run twice.
  - `checkSla does nothing if already responded, solved or paused`.
  - `checkSla queues itself again if the due time moved later`.

- [ ] **Step 2:** Run `npx vitest run tests/core/tickets.test.ts tests/worker`. Expected: FAIL.
- [ ] **Step 3: Implement.** Take numbers with `insert ... on conflict do update ... returning` on `ticket_counters`, and lock the ticket row (`for update`) before any change. `reply_token` is 16 random bytes in lowercase hex, since mail systems may change letter case. `enqueue` passes pg-boss's `fromDrizzle(tx, sql)` as its `db` option so the job commits with the data. `support_system` creates and migrates the `pgboss` schema; the migration script then grants `support_app` only what sending requires. Membership checks read through `listMembers`. Any change that moves a due time queues a fresh `sla-check`.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: ticket operations and SLA jobs`.

---

### Task 5: Inbound email

**Files:**
- Create: `src/connectors/email/parse.ts`, `src/connectors/email/thread.ts`, `src/app/api/webhooks/postmark/route.ts`, `src/worker/process-inbound.ts`, `tests/fixtures/postmark/*.json`
- Test: `tests/email/parse.test.ts`, `tests/email/inbound.test.ts`

**Interfaces:**
- Consumes: `findOrgBySlug`, `enqueue`, `createTicket`, `addCustomerMessage`
- Produces:
  - `type InboundEmail = { orgSlug: string; replyToken: string | null; fromEmail: string; fromName: string; subject: string; bodyText: string; messageId: string | null; references: string[]; isAutomated: boolean; attachments: NewAttachment[] }`
  - `parsePostmark(payload: unknown): InboundEmail`: throws `ZodError`
  - `findThread(tx: Tx, orgId: string, email: InboundEmail): Promise<string | null>`: a ticket ID
  - `processInbound(job: Jobs["process-inbound"], now: Date): Promise<void>`

**Addresses:** new mail goes to `{slug}@{INBOUND_DOMAIN}`; replies go to `{slug}+{replyToken}@{INBOUND_DOMAIN}`. Customers forward their public support address to the first form.

**Thread matching, in order:**
1. The reply token matches a ticket in this organisation. Accept any sender; a new sender becomes a contact on that message.
2. `In-Reply-To` or `References` matches a stored `email_message_id` in this organisation **and** the sender already took part in the ticket.
3. Otherwise, create a new ticket. Never match on subject.

- [ ] **Step 1:** Read Postmark's current inbound webhook reference and save fixtures matching it: new, reply, HTML-only, no subject, out-of-office, attachment. Confirm the field names for the original recipient and address hash; the parser depends on them.

- [ ] **Step 2: Write the failing tests**
  - `wrong or missing credentials return 401 and store nothing`.
  - `an unknown organisation returns 403 and stores nothing`. Postmark stops retrying on 403.
  - `a valid email returns 200 with one stored email and one queued job`.
  - `delivering the same email twice gives one message` *(Review Focus 1)*.
  - `processing the same job twice gives one message`.
  - `a reply by token joins its ticket and reopens it if solved`.
  - `another organisation's token creates a new ticket here`.
  - `a matching References header from a stranger creates a new ticket`.
  - `an out-of-office reply is stored but the ticket stays solved` *(Review Focus 2)*.
  - `HTML-only mail becomes readable text without script or style content` *(Review Focus 3)*.
  - `a missing subject becomes "(no subject)"` *(Review Focus 3)*.
  - `an attachment over 10 MB is replaced by a visible line naming the file`, and the message is kept.
  - `a payload that cannot be parsed keeps its raw content and error`.

- [ ] **Step 3:** Run `npx vitest run tests/email`. Expected: FAIL.
- [ ] **Step 4: Implement.** Compare basic-auth credentials with `timingSafeEqual` over SHA-256 digests. The route reads only the recipient and provider message ID, then stores and queues in one transaction. Mail is automated when `Auto-Submitted` is present and not `no`, or `Precedence` is `bulk`, `junk` or `auto_reply`. Prefer the full text body to the provider's stripped reply, so nothing the customer wrote is hidden. Use `html-to-text` for HTML-only mail. After success, set `payload` to null.
- [ ] **Step 5:** Run `npm test`. Expected: PASS.
- [ ] **Step 6:** Commit `feat: inbound email to tickets`.

---

### Task 6: Outbound replies

**Files:**
- Create: `src/connectors/email/postmark-mailer.ts`, `src/worker/send-reply.ts`
- Modify: `src/email/mailer.ts`, `src/core/tickets.ts`, `src/worker/index.ts`
- Test: `tests/worker/send-reply.test.ts`

**Interfaces:**
- Consumes: `Mailer`, `OutgoingEmail`, `Jobs["send-reply"]`
- Produces:
  - `sendReply(job: Jobs["send-reply"], mailer: Mailer): Promise<void>`
  - `class MailRejectedError` (permanent), `class MailRetryableError` (provider definitely did not accept)
  - `retryDelivery(tx: Tx, orgId: string, messageId: string, userId: string): Promise<void>`: allowed from `failed` or `unknown`

| Result | `delivery` becomes | Next |
|---|---|---|
| Accepted | `sent` | none |
| `MailRejectedError` | `failed` | teammate sees it |
| `MailRetryableError` (429, 503) | `queued` | job retries |
| Any other error, including timeout | `unknown` | teammate decides |
| Job starts and finds `sending` | `unknown` | teammate decides |

- [ ] **Step 1: Write the failing tests**
  - One test for each row above, using a fake `Mailer`.
  - `running the job again after a crash mid-send never calls the mailer` *(Review Focus 5)*.
  - `retries exhausted sets failed`.
  - `the email carries the reply-token address, our Message-ID, In-Reply-To and References`.
  - `line breaks in a subject cannot add headers`.
  - `two replies on one ticket both reference the customer's original message`.

- [ ] **Step 2:** Run `npx vitest run tests/worker/send-reply.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Commit the change from `queued` to `sending` before calling the mailer. Message ID is `<{messageId}@{INBOUND_DOMAIN}>`, stored in `email_message_id`. Postmark replaces Message-ID by default, so send `X-PM-KeepID: true`; confirm that header in Postmark's docs first. The subject is `Re: {subject}` without doubling `Re:`.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: outbound replies with safe retries`.

---

### Task 7: Inbox and ticket screens

**Files:**
- Create: `src/app/(app)/layout.tsx`, `src/app/(app)/inbox/page.tsx`, `src/app/(app)/tickets/[number]/{page.tsx,actions.ts,reply-form.tsx}`, `src/app/api/attachments/[id]/route.ts`, `src/core/queries.ts`
- Test: `tests/core/queries.test.ts`, `tests/app/actions.test.ts`

**Interfaces:**
- Consumes: `requireMember`, `withTenant`, Task 4 and 6 operations
- Produces:
  - `listTickets(tx, orgId, filter: { view: "mine" | "unassigned" | "all"; status?: Status; userId: string; cursor?: string }): Promise<{ items: TicketRow[]; nextCursor: string | null }>`, 50 per page, soonest due first
  - `getTicket(tx, orgId, number: number): Promise<TicketDetail | null>`

**What people see**

```
Inbox   [Mine] [Unassigned] [All]   Status: Open v
#42  Export fails for large files   Dana, dana@x.com   High   Reply due in 2h
#39  Cannot invite teammate         Lee, lee@y.com     Normal Reply overdue 1h

#42 Export fails for large files          Status  Priority  Assignee
Dana   09:12  The export stops at...      [report.csv]
You    09:40  Thanks, can you...          Sent
Note   09:41  Looks like the timeout bug
[ Reply | Internal note ]
[                                    ]  [Send reply]
```

- [ ] **Step 1: Write the failing tests**
  - `opening another organisation's ticket number returns not found`.
  - `another organisation's attachment returns 404`.
  - `attachments download with Content-Disposition: attachment and X-Content-Type-Options: nosniff`.
  - `every server action rejects a signed-out caller`.
  - `an empty reply is rejected`.
  - `mine / unassigned / all return the right tickets, soonest due first`.

- [ ] **Step 2:** Run `npx vitest run tests/core/queries.test.ts tests/app`. Expected: FAIL.
- [ ] **Step 3: Implement.** Use server components and server actions. Refresh every 15 seconds without losing typed text. On `ConflictError`, keep the text and show: "The customer sent a new message while you were writing. Review it, then send again." Internal notes are visually distinct, and their button says "Add note". Show "Delivery failed" and "Delivery unknown" with a "Send again" button; for unknown, warn that the customer may already have the reply. Controls are labelled and work by keyboard. An empty inbox shows the organisation's inbound address.
- [ ] **Step 4:** Run `npm test; npm run typecheck; npm run lint; npm run build`. Expected: all pass.
- [ ] **Step 5:** Commit `feat: inbox and ticket screens`.

---

### Task 8: Milestone exit test and setup guide

**Files:**
- Create: `playwright.config.ts`, `e2e/thread.spec.ts`, `e2e/isolation.spec.ts`, `README.md`

- [ ] **Step 1: Write the tests** against the running app, worker and `EMAIL_MODE=file`:
  - `thread`: sign up and create "acme" → post the "new" fixture to the webhook → ticket appears → reply → read the outgoing file → post a customer answer to its reply address → the same ticket shows three messages in order and status Open.
  - `isolation`: a second organisation sees an empty inbox and gets "not found" for acme's ticket.
- [ ] **Step 2:** Run `npm run e2e`. Expected: PASS. Fix any failure in the owning task's code, with a unit test there.
- [ ] **Step 3: Worker outage drill.** Stop the worker, post an email, start the worker. Expected: the ticket appears.
- [ ] **Step 4:** Write `README.md`: requirements, first run, environment variables, tests, Postmark setup.
- [ ] **Step 5:** Run `npm test; npm run typecheck; npm run lint; npm run build; npm run e2e`. Expected: all pass.
- [ ] **Step 6:** Commit `test: milestone 1 exit test and setup guide`.

**Still needs a real account:** one live round trip through Postmark, checking that Gmail and Outlook keep the thread together. Local tests cannot prove this.
