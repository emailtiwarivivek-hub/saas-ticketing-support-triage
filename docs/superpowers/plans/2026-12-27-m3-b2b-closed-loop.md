# Milestone 3: B2B Pack and Closed Loop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Tickets about one bug link to one Linear issue, each affected customer is updated when it is fixed, and every resolution is recorded honestly. The first partner then goes live.

**Architecture:** The agent proposes actions as stored records. Ordinary code checks policy, a person approves, and a worker performs the exact approved action. Issue trackers sit behind one interface so Jira can be added in milestone 6.

**Tech Stack:** Milestones 1-2, plus Linear's GraphQL API and webhooks.

**Spec:** `docs/superpowers/specs/2026-12-27-support-desk-design.md`

**Gate:** milestone 0's interview decision must be "continue" before this starts.

## Global Constraints

Milestones 1-2 constraints apply. Also:

- The model cannot run a write action. It can only create a proposal.
- An approval covers the exact stored parameters. Any change needs a new approval.
- "Issue completed" does not mean "released". A teammate confirms before customers are told.
- Silence is recorded as `unconfirmed`, never as a success.
- Commit after each task, with tests passing.

## Review Focus

1. **An email security scanner opens the "Yes, it's solved" link:** nothing is recorded (Task 5).
2. **A customer replies "thanks!" to a solved ticket:** it does not reopen (Task 5).
3. **An issue is completed, reopened and completed again:** no duplicate customer updates (Task 4).
4. **Two teammates approve the same proposal at once:** it runs once (Task 2).
5. **The Linear connection is revoked:** tickets keep working, and an admin sees what to fix (Task 1).

## New tables

| Table | Main columns |
|---|---|
| `connections` | `provider`, `external_org_id`, `credentials_encrypted`, `key_version`, `status` (`active`/`needs_attention`), `settings jsonb` |
| `webhook_events` | `provider`, `delivery_id`, `payload jsonb`, `processed_at`; unique `(org_id, provider, delivery_id)` |
| `action_proposals` | `ticket_id`, `action`, `params jsonb`, `params_hash`, `reason`, `status` (`proposed`/`approved`/`rejected`/`running`/`done`/`failed`/`unknown`), `idempotency_key`, `decided_by`, `result jsonb` |
| `issues` | `connection_id`, `external_id`, `key`, `url`, `title`, `state`; unique `(org_id, connection_id, external_id)` |
| `issue_links` | `issue_id`, `ticket_id`; unique together |
| `resolutions` | `ticket_id`, `state`, `evidence`, `handled_by` (`human`/`ai_assisted`/`ai_auto`), `solved_at`, `settled_at` |
| `autonomy_settings` | `ticket_type`, `mode` (`shadow`/`approve`/`auto`); unique `(org_id, ticket_type)` |

**Finding the organisation before a tenant is known.** Webhooks and customer links arrive with no organisation set, so row-level security would hide the row that identifies it. Task 1 adds one small table outside the tenant schema:

- `control.org_lookup`: `kind` (`linear`/`zendesk`/`jira`/`shopify`/`resolution_link`/`verify_link`/`approval_link`), `key_hash`, `org_id`, `target_id`, `expires_at`; unique `(kind, key_hash)`. It holds hashes and IDs only.
- `findOrg(kind: LookupKind, key: string): Promise<{ orgId: string; targetId: string } | null>` is the only way to read it. Everything afterwards runs in `withTenant`.
- `support_app` may insert and delete rows; only `support_system` may read them. Later milestones reuse this for Zendesk, Jira, Shopify and approval links.

---

## Changes made while building

Checked against Linear's documentation on 2026-12-28.

- Linear access is only `read` and `issues:create`. The ticket count is an attachment on the issue instead of a comment, because editing comments needs broad write access.
- The drafts of a fix update are not written by the model. The customer gets the teammate's own words in a fixed frame, so there are no claims to check.
- Answer links are made from a secret and the resolution's ID instead of being random, so no table holds a usable link and sending again uses the same one. They still expire after 30 days.
- Only messages that might be thanks are checked by the model. All others reopen the ticket at once. If the check fails, the ticket reopens.
- A ticket solved without any reply, such as spam, asks the customer nothing.
- The interview gate was skipped at the owner's request. Nothing here has been checked with customers yet.

### Task 1: Linear connection

**Files:** `src/connectors/{crypto,connections}.ts`, `src/connectors/issue-tracker.ts`, `src/connectors/linear/{oauth,client,webhook}.ts`, routes under `src/app/api/{oauth,webhooks}/linear/`, settings page; tests in `tests/connectors/`

**Interfaces produced:**

```ts
interface IssueTracker {
  createIssue(input: { title: string; body: string; idempotencyKey: string }): Promise<ExternalIssue>;
  findByIdempotencyKey(key: string): Promise<ExternalIssue | null>;
  search(query: string): Promise<ExternalIssue[]>;
  getIssue(externalId: string): Promise<ExternalIssue | null>;
  showTicketCount(externalId: string, count: number, url: string): Promise<void>;
}
type ExternalIssue = { externalId: string; key: string; url: string; title: string; state: "open" | "completed" | "cancelled" };
```

- `encrypt(orgId, plain): { value: string; keyVersion: number }`, `decrypt(orgId, value, keyVersion): string`
- `getTracker(orgId: string): Promise<IssueTracker | null>`

- [x] **Tests**
  - `credentials are unreadable in the database and never returned to the browser`.
  - `OAuth state is single-use and tied to the member who started it`.
  - `a wrong signature, or a webhookTimestamp over 60 seconds old, returns 401`.
  - `the signature is checked on the raw body`.
  - `the same delivery twice is processed once`.
  - `a webhook finds its organisation by the connected Linear workspace, not by a value in the URL`.
  - `the app role cannot list control.org_lookup`; `an unknown or expired key returns null`.
  - `one external workspace cannot be connected to two organisations`.
  - `a revoked token marks the connection needs_attention and alerts admins once` *(Review Focus 5)*.
- [x] **Implement** AES-256-GCM with the key in the environment and the organisation ID as authenticated data. Request the least access Linear offers for creating issues and comments. Confirm OAuth scopes, token refresh and webhook setup in Linear's current docs first; research confirmed only the signature rules.
- [x] **Run**; commit `feat: linear connection`.

---

### Task 2: Action proposals

**Files:** `src/core/actions.ts`, `src/worker/run-action.ts`, proposal card in the ticket screen; tests in `tests/core/actions.test.ts`

**Interfaces produced:**
- `defineAction<P>(def: { name: string; params: z.ZodType<P>; describe(p: P): string; policy(ctx: PolicyContext, p: P): { allowed: boolean; reason?: string }; execute(ctx: ActionContext, p: P, key: string): Promise<ActionResult>; findExisting(ctx: ActionContext, key: string): Promise<ActionResult | null> }): Action<P>`
- `propose(tx, orgId, ticketId, action: string, params: unknown, reason: string): Promise<string>`
- `decide(tx, orgId, proposalId, member: Member, decision: "approve" | "reject", paramsHash: string): Promise<void>`
- the agent's `propose_action` tool, limited to the pack's `actions`

- [x] **Tests**
  - `approval with a different paramsHash is refused`.
  - `two simultaneous approvals run the action once` *(Review Focus 4)*.
  - `policy is checked when proposed and again just before running`.
  - `after a crash, findExisting is called before trying again`; if that cannot tell, status is `unknown`.
  - `the approval card shows real parameters from describe(), not the model's wording`.
  - `an action outside the pack is refused`.
  - `proposal, decision and result are all audited`.
- [x] **Implement** with a row lock on the proposal and `params_hash` as SHA-256 of canonical JSON.
- [x] **Run**; commit `feat: approved actions`.

---

### Task 3: One bug, one issue

**Files:** `src/packs/b2b-saas/actions.ts`, `src/core/issues.ts`, `src/agent/match-issue.ts`; tests in `tests/packs/b2b-issues.test.ts`

**Interfaces produced:**
- actions `link_issue { externalId }` and `create_issue { title, steps, expected, actual, environment, ticketId }`
- `candidateIssues(tx, orgId, tracker, ticket): Promise<ExternalIssue[]>`, at most 8
- `matchIssue(client, ticket, candidates): Promise<{ externalId: string | null; reason: string }>`

- [x] **Tests**
  - `a similar open issue leads to link_issue, not create_issue`.
  - `matchIssue can only return an ID from the candidate list`.
  - `missing reproduction details lead to a question for the customer before create_issue`.
  - `the issue body has no customer email address or attachment`, and links back to the ticket.
  - `linking a further ticket updates one count on the issue`. It is a Linear attachment, updated by URL, because editing comments needs broad write access.
  - `without a Linear connection, the bug ticket still gets a normal draft`.
- [x] **Implement.** Candidates come from linked issues in our database and from Linear search. The teammate always sees the candidate list and can choose another.
- [x] **Run**; commit `feat: deduplicated engineering issues`.

---

### Task 4: Tell every affected customer

**Files:** `src/worker/issue-changed.ts`, `src/core/fix-updates.ts`, `src/app/(app)/fixes/page.tsx`; tests in `tests/core/fix-updates.test.ts`

**Interfaces produced:**
- `onIssueChanged(job: { orgId: string; eventId: string }): Promise<void>`
- `sendFixUpdates(tx, orgId, input: { issueId: string; releaseNote: string; ticketIds: string[]; userId: string }): Promise<void>`

```
Fixes ready to announce
ENG-214 Export fails over 50,000 rows     Completed today     3 customers
Is this live for customers?  What changed: [ ____________ ]
[x] #42 Dana   [x] #45 Sam   [x] #51 Lee      [Review 3 messages]
```

- [x] **Tests**
  - `completing an issue lists its linked tickets and sends nothing`.
  - `three tickets create three separate messages`; no customer sees another.
  - `complete, reopen, complete does not send twice` *(Review Focus 3)*.
  - `a cancelled issue never produces a "fixed" message`.
  - `webhooks arriving out of order end in the correct state`: always re-read the issue from Linear.
  - `a daily check catches a missed webhook`.
- [x] **Implement.** Messages use the release note the teammate wrote; the model may adapt tone but adds no new claims, and the claim check runs with the note as its source. Record what was announced per ticket and completion.
- [x] **Run**; commit `feat: customer updates when fixes ship`.

---

### Task 5: Verified resolution

**Files:** `src/core/resolution.ts`, `src/app/resolved/[token]/page.tsx`, `src/worker/settle-resolution.ts`; tests in `tests/core/resolution.test.ts`

**Interfaces produced:**
- `type ResolutionState = "awaiting" | "confirmed" | "unconfirmed" | "reopened"`
- `type Evidence = "customer_link" | "customer_message" | "system" | null`
- `recordResolution(tx, orgId, ticketId, event: "solved" | "customer_yes" | "customer_no" | "customer_message" | "system_proof" | "timeout", now: Date): Promise<ResolutionState>`

| From | Event | To |
|---|---|---|
| none | solved | `awaiting` |
| `awaiting` | customer says yes, or system proof | `confirmed` |
| `awaiting` | 7 days pass | `unconfirmed` |
| `unconfirmed` | customer says yes later | `confirmed` |
| any | customer says no, or sends a new problem | `reopened` |

- [x] **Tests**
  - One per row above.
  - `opening the link changes nothing; only pressing the button does` *(Review Focus 1)*.
  - `a thanks-only message keeps the ticket solved and records customer_message`; `if that check fails, the ticket reopens` *(Review Focus 2)*.
  - `"thanks, but it still fails" reopens`.
  - `solving again starts a new resolution and keeps the old one`.
  - `at most one confirmation request is sent per resolution`.
- [x] **Implement.** Add `customer_confirmation` to `TicketEvent`; it leaves the status unchanged. Tokens are random, single-purpose, and expire after 30 days. The message asks one question: "Did this solve your problem?" with Yes and No.
- [x] **Run**; commit `feat: verified resolution`.

---

### Task 6: Results dashboard and modes

**Files:** `src/core/metrics.ts`, `src/app/(app)/results/page.tsx`, `src/app/(app)/settings/autonomy/page.tsx`; tests in `tests/core/metrics.test.ts`

**Interfaces produced:** `getMetrics(tx, orgId, range): Promise<Metrics>`, `getMode(tx, orgId, ticketType): Promise<"shadow" | "approve" | "auto">`

- [x] **Tests**
  - `confirmed, unconfirmed, reopened and awaiting are separate and add up to all solved tickets`.
  - `the headline rate is confirmed / all settled`, with its count shown.
  - `every number opens the list of tickets behind it`.
  - `an organisation with no data sees an explanation, not 0%`.
  - `new organisations start in shadow for every type`.
  - `in shadow mode, only admins see drafts`, on a comparison page.
  - `auto cannot be selected in this milestone`.
- [x] **Implement.** Show volume, first response, resolution states, reopen rate, drafts sent unchanged / lightly edited / rewritten, and AI cost. Export to CSV.
- [x] **Run**; commit `feat: honest results dashboard`.

---

### Task 7: Exit test and first partner

- [x] **End-to-end test:** three emails about one bug → one issue with three links → issue completed → teammate confirms release → three updates → one customer says yes, one says no, one is silent → dashboard shows 1 confirmed, 1 reopened, 1 unconfirmed.
- [ ] **Real check:** repeat once with a test Linear workspace and live Postmark.
- [ ] **Before real customer data:** complete milestone 5's Task 5 (hosting, backups, restore) and Task 4 (export and delete). These are pulled forward because a partner's data cannot wait for them.
- [ ] **Agree in writing with the partner:** what data is processed and by whom, including Google and Postmark; how to delete it; how to reach you. Get legal advice on the wording.
- [ ] **Record a two-week baseline:** first response, reopen rate and volume, from their existing tool.
- [ ] **Shadow mode** for at least 2 weeks and 100 tickets. Review drafts with the partner weekly.
- [ ] **Approval mode** when at least 70% of drafts are usable with no or minor edits, and no critical error is open.

**Exit:** the end-to-end test passes, and the partner uses approval mode on real tickets.
