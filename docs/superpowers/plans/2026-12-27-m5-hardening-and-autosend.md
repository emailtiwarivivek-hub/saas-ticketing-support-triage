# Milestone 5: Pilot Hardening and Auto-send Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The service is safe to rely on, and the agent may answer one proven, low-risk ticket type by itself.

**Architecture:** Auto-send is a decision made by tested code from recorded review results. Every automatic reply is delayed briefly, can be stopped, is labelled as AI and may be sampled for review. Quality problems switch it off automatically.

**Tech Stack:** Milestones 1-4, plus container hosting, managed Postgres and an error tracker. Choose the vendors in Task 5.

**Spec:** `docs/superpowers/specs/2026-12-27-support-desk-design.md`

**Order:** Tasks 4 and 5 are needed before milestone 3's partner goes live. Do them then; the rest follows milestone 4.

## Global Constraints

All earlier constraints apply. Also:

- An admin must switch auto-send on. Meeting the threshold only makes it available.
- Refunds, access changes, billing, security, legal and outage tickets can never auto-send.
- Stopping auto-send must work even if the model service is down.
- Commit after each task, with tests passing.

## Review Focus

1. **An admin presses stop while replies are waiting:** none of them go out (Task 2).
2. **Two automated systems start replying to each other:** we stop after one automatic reply (Task 2).
3. **Several tickets run at once near the spending cap:** the cap holds (Task 3).
4. **A deletion request covers data in logs, jobs and backups:** each has a stated outcome (Task 4).
5. **Quality falls slowly instead of all at once:** the rolling check still catches it (Task 1).

---

### Task 1: Earning and losing auto-send

**Changes made while building**

- What a teammate does with a draft (sends it, edits it, discards it) counts as its review. Admins can review any draft on the comparison page, and that review wins.
- There is no `autonomy_changes` table: `audit_events` already records each change with its reason. Reviews have no free-text note, because nothing would read it.
- Quality is checked when a review is saved and before every automatic reply, so there is no `review-autonomy` job.
- A new model or prompt always returns the type to approval, and 50 new reviews are needed. This is stricter than the plan, because the full evaluation cannot run without billing.
- Drafts that our own check blocked do not count.

**Files:** `src/core/autonomy.ts`, `src/worker/review-autonomy.ts`; modify the autonomy settings page; tests in `tests/core/autonomy.test.ts`

**New tables:** `draft_reviews` (`draft_id`, `reviewer_id`, `outcome`: `unchanged`/`minor`/`major`/`rejected`, `critical bool`, `note`), `autonomy_changes` (`ticket_type`, `from_mode`, `to_mode`, `reason`, `actor`)

**Interfaces produced:**
- `eligibility(reviews: Review[]): { eligible: boolean; reviewed: number; goodRate: number; critical: number; missing: string[] }`
- `shouldFallBack(recent: Review[]): { fallBack: boolean; reason?: string }`

**Rules**

| Rule | Value |
|---|---|
| Available when | the last 50 or more reviewed drafts of that type, on the current model and prompt version, are ≥ 95% unchanged or minor, with 0 critical |
| Sampling after that | 10% of automatic replies, at least 5 a week |
| Falls back when | any critical error; or more than 3 of the last 40 sampled replies are major, rejected or reopened |
| New model or prompt | rerun evaluations; if any measure falls below its exit value, return to approval mode |

- [x] **Tests**
  - `49 reviews are not enough`; `50 with 47 good is 94% and not eligible`; `50 with 48 good is eligible`.
  - `one critical error blocks eligibility until 50 newer reviews`.
  - `a type with canAutoSend false is never eligible`.
  - `slow decline crosses the 40-reply window and falls back` *(Review Focus 5)*.
  - `fallback happens without a person and notifies admins`.
  - `a member cannot enable auto-send`.
- [x] **Implement** as pure functions plus a job after each review. Show the count beside every rate; 48 good out of 50 is encouraging, not proof.
- [x] **Run**; commit `feat: earned auto-send`.

---

### Task 2: Sending automatically

**Changes made while building**

- `gate()` returns the reasons against sending; an empty list means "auto". Refusals are in the audit log.
- The organisation's stop returns every automatic type to approval, so it needs no setting of its own. Any member can use it.
- "Use reply" also stops a waiting reply. An out-of-office message cancels one too.
- Answering "human" is a fixed rule, and it holds for the rest of that ticket: teammates get a brief, and no draft is written.

**Files:** `src/core/gate.ts`, `src/worker/auto-send.ts`; tests in `tests/core/gate.test.ts`, `tests/worker/auto-send.test.ts`

**Interfaces produced:** `gate(input: GateInput): { decision: "auto" | "approve" | "human"; reasons: string[] }`

**All must be true for `auto`:** mode is `auto`; triage confidence is high; no escalation reason; claim check passed with at least one citation; no action proposed; customer is not angry; account is not VIP; no automatic reply has already been sent on this ticket; within the spending limit; global stop is off.

- [x] **Tests**
  - `changing any single condition prevents auto` (one test per condition).
  - `stop cancels replies already waiting` *(Review Focus 1)*.
  - `a new customer message during the delay cancels the reply`.
  - `a second customer message goes to a person` *(Review Focus 2)*.
  - `the message says it was written by AI and how to reach a person`.
  - `replying "human" always works and pauses AI on that ticket`.
  - `the gate is checked again immediately before sending`.
- [x] **Implement** a 2-minute delay using a `startAfter` job. Teammates see "Sending in 1:40" with "Stop". The global stop is one row in `control.flags`, which `support_app` can read but not change. The organisation stop is a tenant setting.
- [x] **Run**; commit `feat: guarded automatic replies`.

---

### Task 3: Spending limits

**Changes made while building**

- Built before Tasks 1 and 2, because the gate needs it.
- The month's cost is the sum of `agent_runs`, so there is no second total that could disagree. `budgets` holds the limit and `spend_reservations` the calls in progress.
- Input is estimated from its size in bytes, which never guesses too low, instead of an extra counting request.

**Files:** `src/core/budget.ts`; modify `src/agent/client.ts`, settings page; tests in `tests/core/budget.test.ts`

**Interfaces produced:** `reserve(orgId: string, estimateUsd: number): Promise<Reservation>` (throws `BudgetExceededError`), `settle(r: Reservation, actualUsd: number): Promise<void>`

- [x] **Tests**
  - `20 parallel calls near the cap never pass it` *(Review Focus 3)*.
  - `a crashed call's reservation is released after 15 minutes`.
  - `at the cap, tickets continue without AI`; `admins are told at 80% and 100%, once each`.
  - `one ticket cannot spend more than $1`.
- [x] **Implement** with a monthly row per organisation, updated atomically. Reserve from the maximum output tokens plus counted input tokens.
- [x] **Run**; commit `feat: spending limits`.

---

### Task 4: Export, retention and deletion

**Changes made while building**

- An erased ticket keeps its row with number, dates, type and state, without any text. This is what lets past results stay the same.
- Exports are made while they download and are never stored, so there is no link that must expire. Only admins can download one.
- Waiting jobs of an erased customer hold only IDs. They stay, and do nothing except let the resolution settle.
- Text by other people that names the customer cannot be erased safely by a program. The ticket numbers are shown to the admin.
- The support address of a deleted organisation stays blocked, because its customers may still write to it.
- Files that `EMAIL_MODE=file` leaves in `.outbox/` are not erased. That mode is for development only.

**Files:** `src/core/{export,retention,erase}.ts`, `src/app/(app)/settings/data/page.tsx`; tests in `tests/core/data-rights.test.ts`

**Interfaces produced:** `exportOrg(orgId): Promise<string>`, `eraseContact(orgId, contactId, actor): Promise<EraseReport>`, `eraseOrg(orgId, actor): Promise<void>`, `applyRetention(orgId, now): Promise<void>`

| Where data lives | On deletion |
|---|---|
| Tickets, messages, attachments, drafts, briefs | removed |
| Waiting jobs, stored webhooks and `control.org_lookup` rows | removed |
| Audit events | kept with IDs only; no message text or address |
| Metrics | counts kept; no personal data |
| Backups | expire on schedule; the date is shown |
| Linear and Zendesk | listed for the customer to delete there |
| Google and Postmark | follow their retention terms; link and check at launch |

- [x] **Tests**
  - `after eraseContact, a full-database search for the address and message text finds nothing` *(Review Focus 4)*.
  - `a table added later without an erase rule fails the test suite`.
  - `export contains every tenant table for one organisation and nothing from another`.
  - `erasing an organisation needs an owner to type its name`.
  - `retention removes solved tickets after the chosen period`; the default is 24 months.
- [x] **Implement**; exports are private, and links expire after 24 hours.
- [x] **Run**; commit `feat: export, retention and deletion`.

---

### Task 5: Hosting, backups and monitoring

**Changes made while building**

- pg-boss already writes a worker heartbeat every 30 seconds, so there is no `heartbeat.ts`. The checks are in `src/core/health.ts`.
- One address, `/api/health/problems`, names every problem. An outside uptime monitor watches it, so alerts still work when our worker or email is down.
- A connection needing attention stays an email to that organisation's admins, because only they can fix it.
- CI runs the free, rules-only evaluation. The full one costs money and is run by hand when `src/agent/` or `src/packs/` changes.
- CI runs on GitHub and passes.
- `npm run drill` rehearses the restore and the failure drills of Task 6 on one computer and in CI. Both must be repeated on the host, with its own backups.
- The restore needed a tool, `src/db/after-restore.ts`: waiting automatic replies and approved changes could have run twice, and erased people would have come back.
- The drill found that replies were not tried again when Postmark could not be reached at all. Fixed.
- Host: Render, in Frankfurt until the first customer's region is known. About $36 a month to start, compared with about $51 on Fly.io, whose managed Postgres documents only three fixed database roles. Prices of 28 December 2026.
- `render.yaml` describes everything, and `npm run rehearse` runs the real image with it, on a new database without a superuser. It found that the database changes needed settings they do not have on a host. Fixed.
- Sign-in limits counted all visitors behind several proxies as one. `CLIENT_IP_HEADER` now names the header to trust.
- The app and worker refuse the example secrets outside localhost, because the repository is public.

**Files:** `Dockerfile`, `src/app/api/health/route.ts`, `src/worker/heartbeat.ts`, `.github/workflows/ci.yml`, `docs/runbook.md`

- [x] **Choose a host.** Requirements: containers for app and worker, managed Postgres with point-in-time restore, a region that suits the partner, support for non-superuser roles and forced RLS. Compare two options on cost and region, then ask the owner before creating accounts.
- [ ] Separate staging and production, each with its own keys and email domain. Secrets stay in the host's secret store.
- [x] CI runs unit, database, browser and type checks on every change. Evaluations run when `src/agent/` or `src/packs/` changes.
- [x] Database changes are backward compatible with the running version, so a rollback is safe.
- [x] **Alerts:** oldest waiting job over 5 minutes; no worker heartbeat for 2 minutes; inbound email errors; replies in `unknown`; model failures over 10%; a connection needing attention. Test each alert by causing it.
- [ ] **Restore drill:** restore yesterday's backup into a new database, run the isolation tests, record time taken. Aim for at most 1 hour of lost data and 4 hours to recover.
- [x] **Runbook:** stop all auto-send, model outage, email outage, suspected data leak, key rotation, restore.
- [ ] Commit `feat: production setup`.

---

### Task 6: Security review and exit test

- [x] Review against: tenant isolation, prompt injection, webhook forgery, file handling, server-side requests, sign-in and invitations, secrets, log contents. Fix every high-severity finding.
- [x] Protect against a compromised account: rate-limit sign-in, offer two-factor sign-in, and require it for admins who control auto-send.

**Found and fixed in the review**

- High: a small hostile PDF could stop the worker for every organisation. PDFs are now read in a separate process, for 30 seconds at most.
- High: the Linear webhook, sign-in and uploads read bodies of any size into memory. They now stop at a limit.
- Medium: password guessing was limited per IP address only. Now also 10 attempts per account in 15 minutes.
- Medium: invitations could be used to send spam. Now 30 an hour per IP address, and 5 organisations per person.
- Low: headers against framing and leaking links; sign-in errors are logged without details.
- Medium: free accounts could together run up an unlimited AI bill. `AI_MONTHLY_LIMIT_USD` now limits all organisations together.

- [ ] Run failure drills in staging: stop the worker, block the model API, block Postmark, expire a connection. No ticket is lost in any of them.
- [ ] With the partner, enable auto-send for `how_to` only. Review every automatic reply for the first 2 weeks.

**Exit:** `how_to` auto-send runs for 2 weeks and at least 50 replies with no critical error, the restore drill passes, and no high-severity finding is open. If volume is too low for 50 replies, extend the period instead of lowering the bar.
