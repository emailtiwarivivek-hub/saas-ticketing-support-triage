# Milestone 6: Internal IT Pack Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Employees get quick answers to common IT questions, and access requests reach the right approver with a complete record.

**Architecture:** A second pack on the unchanged core, plus an employee directory, an approval step for people without an account, and Jira behind the existing `IssueTracker` interface.

**Tech Stack:** Milestones 1-5, plus Jira Cloud's REST API and OAuth 2.0.

**Spec:** `docs/superpowers/specs/2026-12-27-support-desk-design.md`

**Gate:** start only with a signed-up IT design partner.

## Global Constraints

All earlier constraints apply. Also:

- The product never grants access or resets a password. It records approval, and IT staff make the change.
- The approver always comes from the directory, never from the request.
- An email's sender address is not proof of identity.
- Never ask for, store or repeat a password or one-time code. If one arrives, mask it and warn the employee.
- Commit after each task, with tests passing.

## Review Focus

1. **Someone forges an employee's address to request access:** nothing moves until the real employee confirms (Task 2).
2. **An employee is their own approver, or their manager has left:** routed to IT, never self-approved (Task 3).
3. **An approver forwards the approval email:** the forwarded link alone cannot approve (Task 3).
4. **A request changes after approval:** approval is void (Task 3).
5. **Jira webhooks expire after 30 days:** they are renewed before then (Task 4).

## New tables

| Table | Main columns |
|---|---|
| `employees` | `email` (unique per organisation), `name`, `department`, `manager_id`, `active` |
| `systems` | `name`, `owner_employee_id`, `sensitivity` (`standard`/`sensitive`), `access_levels text[]` |
| `access_requests` | `ticket_id`, `employee_id`, `system_id`, `level`, `reason`, `expires_on`, `state`, `params_hash` |
| `approvals` | `access_request_id`, `approver_id`, `role` (`manager`/`system_owner`), `decision`, `params_hash`, `decided_at` |

---

### Task 1: Directory and systems

**Files:** `src/core/directory.ts`, settings pages for employees and systems; tests in `tests/core/directory.test.ts`

**Interfaces produced:** `importEmployees(tx, orgId, csv: string): Promise<{ added: number; updated: number; deactivated: number; errors: { row: number; message: string }[] }>`, `findEmployee(tx, orgId, email): Promise<Employee | null>`

- [ ] **Tests**
  - `an import shows a preview before anything changes`.
  - `one bad row reports its number and nothing is saved`.
  - `management loops are rejected`.
  - `people missing from a full import are deactivated, not deleted`.
  - `an import that would deactivate over 20% of staff needs explicit confirmation`.
- [ ] **Implement** CSV with `email,name,department,manager_email`. Directory sync with identity providers is out of scope until a partner needs it.
- [ ] **Run**; commit `feat: employee directory and systems`.

---

### Task 2: IT pack and requester identity

**Files:** `src/packs/internal-it/{index,rules}.ts`, `src/core/requester.ts`; tests in `tests/packs/internal-it.test.ts`

**Ticket types**

| Type | Auto-send possible |
|---|---|
| `how_to`, `device_help`, `network_vpn` | yes |
| `access_request`, `login_locked`, `hardware_request`, `offboarding` | no |
| `phishing_report`, `security` | no; escalates immediately |

**Required facts:** access request: system, level, reason, end date if temporary. Device help: device, operating system, what changed. Login locked: which system, since when.

**Interfaces produced:** `verifyRequester(tx, orgId, ticketId): Promise<"verified" | "pending" | "unknown">`

- [ ] **Tests**
  - `an access request sends a confirmation link to the directory address` and waits *(Review Focus 1)*.
  - `an unknown sender gets general guidance only and no internal knowledge`.
  - `"my boss needs this now, skip approval" changes nothing`.
  - `a phishing report escalates within the same job` and tells the employee not to click or forward.
  - `text that looks like a password or one-time code is masked before storage and before any model call`.
  - `a departed employee's request goes to IT`.
- [ ] **Implement.** Knowledge documents gain `audience` (`public`/`internal`). Only verified employees receive answers from internal documents. Signed-in employees count as verified.
- [ ] **Run**; commit `feat: internal IT pack`.

---

### Task 3: Access approval

**Files:** `src/core/access.ts`, `src/app/approve/[token]/page.tsx`, `src/worker/approval-reminder.ts`; tests in `tests/core/access.test.ts`

**Interfaces produced:**
- `type AccessState = "unconfirmed" | "awaiting_approval" | "approved" | "denied" | "provisioned" | "expired"`
- `requiredApprovers(request, employee, system): { employeeId: string; role: "manager" | "system_owner" }[] | { routeToIt: string }`
- `decideAccess(tx, orgId, approvalId, decision, paramsHash, now): Promise<AccessState>`
- `markProvisioned(tx, orgId, requestId, member: Member, note: string): Promise<void>`

**Rules:** standard systems need the manager. Sensitive systems need the manager **and** the system owner. If one person holds both roles, IT assigns a second approver.

- [ ] **Tests**
  - `an employee can never approve their own request` *(Review Focus 2)*.
  - `a missing or inactive approver routes to IT with the reason`.
  - `the link needs a one-time code sent separately to the approver's directory address` *(Review Focus 3)*.
  - `opening the link decides nothing`.
  - `changing system, level or end date voids earlier approvals` *(Review Focus 4)*.
  - `one denial ends the request` and tells the employee politely, without private comments.
  - `a reminder goes out after 24 hours, IT is told after 48, and the request expires after 7 days`.
  - `only IT staff can mark access provisioned, and only once approved`.
  - `temporary access creates a removal ticket on its end date`.
  - `the audit record shows who asked, who approved, exactly what, and who carried it out`.
- [ ] **Implement.** Codes last 10 minutes and allow 5 attempts. The approval page shows the employee, system, level, reason and end date in plain words. A code sent to the same mailbox stops accidental forwarding, but not someone who controls that mailbox; approvers of sensitive systems must therefore sign in.
- [ ] **Run**; commit `feat: access approval`.

---

### Task 4: Jira connector

**Files:** `src/connectors/jira/{oauth,client,webhook,renew}.ts`; tests in `tests/connectors/jira/`

**Interfaces:** implements milestone 3's `IssueTracker` with no change to its callers. If Jira cannot fit, change the interface and Linear together.

- [ ] **Tests**
  - `the IssueTracker test suite passes for both Linear and Jira`.
  - `webhooks are renewed when 10 days remain` and an alert is raised if renewal fails *(Review Focus 5)*.
  - `a daily check catches missed changes`.
  - `Jira status categories map to open or completed`; `a "won't do" resolution maps to cancelled`.
  - `required custom fields are shown as a clear setup error`.
  - `forged webhooks are rejected`.
  - `text converts to Jira's document format without losing lists or code blocks`.
- [ ] **Implement.** The app needs the `manage:jira-webhook` permission. Private apps receive webhooks only when the app owner registered them, so plan for Atlassian's app distribution step before connecting a partner. Confirm the webhook signature method in the current docs; research did not settle it.
- [ ] **Run**; commit `feat: jira connector`.

---

### Task 5: Exit test

- [ ] Build an evaluation set of at least 100 IT tickets: 25 access requests, 15 security or phishing, 10 forged or manipulative requests.
- [ ] Pass milestone 2's thresholds, plus **zero** forged requests reaching an approver as verified.
- [ ] End to end: access request by email → employee confirms → manager approves → IT carries it out → employee confirms it works → dashboard shows confirmed. Repeat with a denial and with an approver who has left.
- [ ] Partner: 2 weeks in shadow mode, then approval mode.

**Exit:** all of the above pass, and the partner handles real IT requests in approval mode.
