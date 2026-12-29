# Milestone 4: Zendesk Connector Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A team can keep Zendesk and still get triage, cited drafts, the engineering loop and verified resolution.

**Architecture:** Zendesk remains the source of truth for its tickets. We keep a mirrored copy, run the same agent pipeline on it, and write back internal notes and approved replies. A helpdesk interface keeps Zendesk details out of the core.

**Tech Stack:** Milestones 1-3, plus Zendesk's Ticketing API, webhooks and OAuth.

**Spec:** `docs/superpowers/specs/2026-12-27-support-desk-design.md`

## Global Constraints

Milestones 1-3 constraints apply. Also:

- Use a global OAuth client with refresh tokens and Zendesk's required integration headers. API tokens are not allowed for apps serving several customers ([rules](https://support.zendesk.com/hc/en-us/articles/9590471542170)).
- For Zendesk tickets, we never send email ourselves; Zendesk does.
- Never overwrite a Zendesk change we have not read.
- Commit after each task, with tests passing.

## Built on 28 December 2026, before the gate

The user asked for this milestone before a partner needed it. Tasks 1-4 and the automated part of task 5 are done, against a stand-in. Task 0, the sandbox run, the load run and Zendesk's review still need real accounts. Choices made while building:

- `write-back` carries `{ orgId, ticketId, messageId? }`. Every comment we write is a row in `messages`; its ID is the marker in the audit's metadata, and is always looked for before writing.
- `addComment` takes the public comments we have read instead of one last ID, and uses `safe_update` with the time read before them. Zendesk documents a 409 for this.
- A status change is remembered in `tickets.status_from` until Zendesk has it. If someone there changed it first, theirs counts.

## Review Focus

1. **Our own note triggers Zendesk's webhook:** it is ignored, so there is no loop (Task 2).
2. **An agent answers in Zendesk while our draft awaits approval:** the draft is withdrawn (Task 3).
3. **A private Zendesk note is imported:** it never becomes customer-visible or reaches the drafter as customer text (Task 2).
4. **The customer's Zendesk is at its rate limit:** we slow down; nothing is lost (Task 1).
5. **Zendesk tickets are merged or deleted:** our copy follows (Task 2).

---

### Task 0: Registration (starts during milestone 1; you do this)

- [ ] Create a Zendesk developer account and sandbox.
- [ ] Request a global OAuth client and read the current review checklist.
- [ ] Prepare what review usually needs: privacy policy, support contact, description of data used, security answers, test login.
- [ ] Submit once Task 3 works in the sandbox. Until approval, connect only our own sandbox.

---

### Task 1: Connection and client

**Files:** `src/connectors/helpdesk.ts`, `src/connectors/zendesk/{oauth,client,webhook}.ts`, routes under `src/app/api/{oauth,webhooks}/zendesk/`; tests in `tests/connectors/zendesk/`

**Interfaces produced:**

```ts
interface Helpdesk {
  getTicket(externalId: string): Promise<ExternalTicket | null>;
  listChangedSince(cursor: string | null): Promise<{ ids: string[]; next: string | null }>;
  addComment(externalId: string, input: { body: string; public: boolean; idempotencyKey: string;
    expectedLastCommentId: string }): Promise<{ commentId: string }>;   // throws ConflictError
  setStatus(externalId: string, status: Status): Promise<void>;
}
type ExternalTicket = { externalId: string; subject: string; status: Status; updatedAt: Date;
  requester: { externalId: string; email: string | null; name: string };
  comments: { externalId: string; authorId: string; isStaff: boolean; public: boolean; body: string; createdAt: Date }[] };
```

- [x] **Tests**
  - `an expiring access token is refreshed once, even with parallel requests`, and the new refresh token is saved before use.
  - `429 waits for the time Zendesk gives, then continues` *(Review Focus 4)*.
  - `background sync uses at most half of the plan's request allowance`.
  - `webhook signature covers timestamp + raw body`; stale or wrong signatures return 401.
  - `the subdomain must be a plain Zendesk subdomain`, so requests cannot be sent elsewhere.
  - `disconnecting removes our webhook and deletes the credentials`.
- [x] **Implement** on milestone 3's `connections` and `webhook_events`. Zendesk's published limits run from 200 requests a minute (Team) to 700 (Enterprise). Read response headers instead of assuming a plan.
- [x] **Run**; commit `feat: zendesk connection`.

---

### Task 2: Reading tickets

**Files:** `src/connectors/zendesk/{map,sync}.ts`, `src/worker/{sync-ticket,reconcile}.ts`; modify the `tickets` schema; tests in `tests/connectors/zendesk/sync.test.ts`

**Schema:** `tickets` gains `source` (`native`/`zendesk`), `connection_id`, `external_id`, `external_updated_at`; unique `(org_id, connection_id, external_id)`. `messages` gains `external_id`.

| Zendesk status | Ours |
|---|---|
| new | `new` |
| open | `open` |
| pending, on-hold | `pending` |
| solved, closed | `solved` |

- [x] **Tests**
  - `a webhook only signals a change; the ticket is always fetched fresh`.
  - `events out of order or repeated end in the same state`.
  - `our own comments are recognised and do not start the agent` *(Review Focus 1)*.
  - `private comments import as notes and are excluded from draft context` *(Review Focus 3)*.
  - `merged and deleted tickets are closed here and their drafts withdrawn` *(Review Focus 5)*.
  - `reconciliation picks up a change whose webhook never arrived`.
  - `connecting imports 90 days of history without running the agent on it`.
  - `our SLA timers and email do not run for Zendesk tickets`.
  - `a requester without an email address still syncs`.
- [x] **Implement.** Reconcile every 10 minutes with Zendesk's incremental export, saving the cursor in the same transaction as the results.
- [x] **Run**; commit `feat: zendesk ticket sync`.

---

### Task 3: Notes and approved replies

**Files:** `src/connectors/zendesk/write.ts`, `src/worker/write-back.ts`; modify the ticket screen; tests in `tests/connectors/zendesk/write.test.ts`

**Interfaces produced:** job `write-back { orgId, ticketId, kind: "draft_note" | "reply" | "status", refId }`

- [x] **Tests**
  - `in shadow mode, nothing is written to Zendesk`.
  - `in approve mode, one private note holds the draft, sources and a link to approve`.
  - `an approved reply is public, exactly as approved, and appears once`.
  - `a new Zendesk comment since the draft raises ConflictError and withdraws the draft` *(Review Focus 2)*.
  - `after a timeout, existing comments are checked for our marker before retrying`.
  - `if still unclear, the state is unknown and a person decides`.
  - `a closed Zendesk ticket shows a clear message` instead of failing repeatedly.
- [x] **Implement.** Use Zendesk's protected update (`safe_update` with the last seen time) so a ticket that changed is rejected. Confirm its exact behaviour in the Tickets API reference and sandbox; research did not verify it. If it proves insufficient, re-fetch immediately before writing and document the small remaining window.
- [x] **Run**; commit `feat: zendesk notes and approved replies`.

---

### Task 4: Closed loop and verified resolution for Zendesk

- [x] **Tests**
  - `fix updates go out as Zendesk public replies`.
  - `solving in Zendesk starts resolution tracking here`.
  - `the confirmation link is posted once, and its answer appears as a private note`.
  - `"No" reopens the Zendesk ticket`; `if it is closed, a follow-up is opened`.
  - `the dashboard can be split by native and Zendesk`.
- [x] **Implement** by routing replies through one `deliver(ticket, message)` function that picks email or Zendesk from `ticket.source`. Teams already using Zendesk's satisfaction survey can switch our question off; those tickets are then reported as unconfirmed unless other evidence exists.
- [x] **Run**; commit `feat: closed loop for zendesk tickets`.

---

### Task 5: Exit test

- [x] Automated: run the full flow against recorded Zendesk responses, with duplicate, late and missing webhooks.
- [ ] Sandbox: 50 tickets including merges, private notes, attachments and simultaneous agent replies. Expect no duplicate public replies, no loops and no lost tickets.
- [x] Load: import 10,000 tickets while live tickets continue. Live tickets appear within 1 minute. (29 December 2026, `npm run load`, with a stand-in without Zendesk's limits on requests: imported in 3 minutes, live tickets within 1.1 seconds. With real limits the import takes longer.)
- [ ] Submit for Zendesk review and record the date and feedback.

**Exit:** the sandbox run is clean. A partner connects only after Zendesk approves the app.
