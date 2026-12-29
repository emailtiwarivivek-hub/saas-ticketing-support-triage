# Support desk: complete plan

Start here. The [product design](superpowers/specs/2026-12-27-support-desk-design.md) explains why; each milestone plan explains what to build and how to prove it works.

## Order of work

```
M0 Interviews ────────────┐ (decision before M3)
M1 Ticketing core → M2 Triage + drafts → M3 Closed loop ─→ first partner live
                                            ↑                      ↓
                         M5 tasks 4-5 (hosting, data rights)   M4 Zendesk
                                                                   ↓
                                                     M5 rest: auto-send
                                                          ↓             ↓
                                                    M6 IT pack    M7 E-commerce
```

| # | Milestone | What people can do when it is finished |
|---|---|---|
| 0 | [Interviews](research/interview-kit.md) | Decide whether to continue, on evidence |
| 1 | [Ticketing core](superpowers/plans/2026-12-27-m1-ticketing-core.md) | Run support from a shared inbox by email |
| 2 | [Triage and drafts](superpowers/plans/2026-12-27-m2-triage-and-drafts.md) | Review sourced draft replies on sorted tickets |
| 3 | [B2B closed loop](superpowers/plans/2026-12-27-m3-b2b-closed-loop.md) | Link bugs to Linear, tell every customer when fixed, see verified results |
| 4 | [Zendesk](superpowers/plans/2026-12-27-m4-zendesk-connector.md) | Use all of this without leaving Zendesk |
| 5 | [Hardening and auto-send](superpowers/plans/2026-12-27-m5-hardening-and-autosend.md) | Let AI answer one proven ticket type, safely |
| 6 | [Internal IT](superpowers/plans/2026-12-27-m6-internal-it-pack.md) | Handle access requests with proper approval |
| 7 | [E-commerce](superpowers/plans/2026-12-27-m7-ecommerce-pack.md) | Answer order questions; approve correct refunds |

Milestones 6 and 7 do not depend on each other. Start whichever has a partner first.

## Stop or continue

| Before | Continue only if | Otherwise |
|---|---|---|
| M3 | At least 6 of 10 interviewees raise one of our problems unprompted, and 2 agree to pilot | Change the positioning |
| M4 | The first partner uses approval mode weekly | Fix what stops them |
| M4 | A partner or serious prospect uses Zendesk | Skip to M5; build the helpdesk they do use |
| Auto-send | The M5 thresholds are met | Stay in approval mode; it is still useful |
| M6, M7 | A partner in that segment has signed up | Do not build it |
| After pilot | At least 2 of 3 partners will pay | Rethink price or segment |

## What you need to arrange

| Start during | Task | Why then |
|---|---|---|
| Now | Book 10 interviews; ask for sample tickets | Results decide M3; M2 needs the tickets |
| M1 | Domain for email, Postmark account | Final live email check |
| M1 | Zendesk developer account and OAuth client request | Outside review; timing is not ours |
| M2 | Gemini API key on the paid tier, with a spending limit | First AI work |
| M3 | Linear test workspace | Building the connection |
| M3 | Hosting account; legal advice on data terms and AI disclosure | Needed before real customer data |
| M6 | Jira site and Atlassian app distribution | Partner connection |
| M7 | Shopify partner account and customer data request | Outside review |

## Rules that apply throughout

1. Code decides; the model proposes.
2. Silence is never counted as success.
3. A person is always one step away.
4. One organisation can never reach another's data.
5. If AI fails, the ticket goes to a person.

## Where each promise is built

| Promise in the design | Built in |
|---|---|
| Verified resolution | M3 tasks 5-6; M4 task 4 for Zendesk |
| Handoff without repeating | M2 tasks 3 and 5 |
| Closed loop with engineering | M3 tasks 1, 3, 4; M6 task 4 for Jira |
| Earned autonomy | M3 task 6; M5 tasks 1-2 |
| Tenant isolation | M1 task 1, checked by every later milestone |
| Untrusted input | M2 tasks 1, 4, 7 |
| Approved actions | M3 task 2; M6 task 3; M7 task 4 |
| Export and deletion | M5 task 4 |
| AI disclosure | M2 task 6; M5 task 2 |

## Facts to confirm when building

These could not be fully confirmed during planning. Each is also marked in its plan. M4, M6 and M7 are now confirmed in the providers' docs, but not yet against real accounts.

- **M1:** Postmark field names and the header that preserves message IDs
- **M3:** Linear sign-in permissions, token refresh and webhook setup
- **M4:** exact behaviour of Zendesk's protected ticket update
- **M6:** Jira webhook signature method
- **M7:** that the idempotency requirement covers the exact refund call we use

Prices, limits and provider rules were checked on 27 December 2026. Check them again at the start of each milestone.

## Keeping the plans honest

**State on 29 December 2026:** M1-M7 are built and tested against stand-ins. At the user's request, M4, M6 and M7 were built before their gates were met. No milestone has passed its exit test with real customers or real accounts. Each plan says what is open.

M2-M7 are complete, but they are based on assumptions that interviews and pilots will test. Before starting each one, reread it against what was learned and update it first.
