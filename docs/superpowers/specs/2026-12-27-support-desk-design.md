# Triage ticketing + customer support agent: product and build plan

## Context

You want a triage ticketing system with a support agent that fills a real market gap. You chose:

- **Customers:** B2B SaaS, e-commerce and internal IT helpdesk
- **Shape:** a small ticketing core plus connectors to existing helpdesks
- **Goal:** a pilot with real customers
- **Builder:** you + Claude, in TypeScript

The workspace is empty apart from an empty `gtm-platform/` folder, which this plan leaves alone.

**Intended outcome:** 2-3 design partners handle real tickets in the product, and we can show how many were *verifiably* resolved.

## The market gap

| What the market shows | What we build |
|---|---|
| Some vendors count silence as an "assumed resolution" and bill it like a confirmed one ([destinationCRM](https://www.destinationcrm.com/Articles/Web-Exclusives/Viewpoints/Per-Resolution-Pricing-Is-Training-AI-Support-Vendors-to-Optimize-for-the-Wrong-Number-176567.aspx)) | **Verified resolution.** Confirmed, unconfirmed and reopened are always reported separately |
| 87% of customers say access to a human is essential ([Gartner, Aug 2026](https://www.gartner.com/en/newsroom/press-releases/2026-08-04-gartner-survey-finds-87-percent-of-customers-say-companies-using-genai-for-customer-service-must-provide-access-to-a-human-agent0)). Among those who escalated, 47% were frustrated by repeating themselves ([Clutch](https://clutch.co/resources/how-ai-reshaping-customer-support)) | **Handoff without repeating.** A human is always one step away and receives a brief: the problem, what was tried, evidence, next step |
| Support and engineering tools are often disconnected, so context is retyped ([Hiver](https://hiverhq.com/blog/cross-team-coordination-in-b2b-support), a vendor) | **Closed loop.** Ticket → deduplicated engineering issue → fix ships → every affected customer is told |
| Only 20% of service leaders have cut headcount because of AI ([Gartner](https://www.gartner.com/en/newsroom/press-releases/2025-12-02-gartner-survey-finds-only-20-percent-of-customer-service-leaders-report-ai-driven-headcount-reduction)) | **Earned autonomy.** The agent helps staff first, and gains auto-send one ticket type at a time, on measured accuracy |

**Positioning:** "The support agent that proves it solved the problem."

**Caveat:** much of this evidence comes from vendors, and competitors have some of these features (Plain and Linear already link tickets to issues). The bet is on the combination, for teams too small for Sierra or Decagon. Milestone 0 tests that bet.

## Key decisions

1. **One core, three industry packs, shipped in order.** A pack is configuration plus actions: ticket types, fields, routing rules, tools and test cases. Building all three at once would give three shallow products.
   - **B2B SaaS first:** strongest fit with the closed loop.
   - **Internal IT second:** reuses the approval flow for access requests.
   - **E-commerce third:** most crowded market, moves money, and Shopify requires [protected customer data access](https://shopify.dev/docs/apps/launch/protected-customer-data).
2. **The model proposes; code decides.** Permissions, spending limits, SLAs and must-escalate rules are ordinary tested code. The model can never execute a write action itself.
3. **Silence is never success.** A ticket is *verified* only when the customer confirms, or a connected system proves the requested outcome.

**Not in the pilot:** voice, WhatsApp/social, self-serve billing, a visual workflow builder, model fine-tuning, SOC 2 certification, languages other than English.

## How a ticket flows

```
Email / web form / Zendesk
  → Triage         type, urgency, sentiment, missing info, possible duplicate
  → Rules (code)   SLA, VIP, must-escalate (security, legal, outage, "I want a human")
  → Investigate    search knowledge, look up account, find similar tickets/issues
  → Draft          reply with a source for each factual claim
  → Check          are the claims supported? is an action within policy?
  → Gate           shadow | human approves | auto-send (set per ticket type)
  → Verify         confirmed | unconfirmed | reopened
```

**Screens:** inbox; ticket view (conversation, draft, sources, actions to approve, handoff brief); knowledge; autonomy settings; results dashboard.

**Auto-send unlock (starting values, tune in pilot):** at least 50 reviewed drafts for that ticket type, 95% sent with no or minor edits, and zero critical errors. It drops back to approval automatically if quality falls. Refunds and access grants always need approval in the pilot.

## Technical design

New project: `C:\Users\vivek\Documents\saas-ai-products\support-desk\`, with its own git repository.

| Area | Choice |
|---|---|
| App | Next.js + TypeScript for UI, API and webhooks, plus one worker process |
| Data | Postgres + Drizzle. Row-level security on every tenant table |
| Jobs | pg-boss (Postgres-backed), so no Redis |
| Knowledge search | Postgres full-text first. Add pgvector only if tests show missed answers |
| Email / login | Postmark inbound and outbound; Better Auth with organisations and roles |
| Tests | Vitest, Playwright, and an agent evaluation runner |

```
support-desk/src/
  app/         screens, API routes, webhook endpoints
  core/        tickets, SLA, routing, policy, verification, audit (no AI here)
  agent/       triage.ts  investigate.ts  check.ts  tools/  prompts/
  packs/       b2b-saas/  internal-it/  ecommerce/
  connectors/  email/  linear/  zendesk/  jira/  shopify/
  db/          schema, migrations, row-level security
  worker/      job handlers
evals/         test tickets and scoring
```

**Main tables:** organizations, members, accounts, contacts, tickets, messages, knowledge_docs, knowledge_chunks, agent_runs, action_proposals, issue_links, autonomy_settings, resolutions, audit_events.

**Two interfaces hold it together:**
- `Pack`: ticket types, fields, rules, allowed tools, evaluation set
- `Connector`: receive event, fetch ticket, post reply, post internal note, update status

### Models

| Step | Model | Notes |
|---|---|---|
| Triage | `gemini-helium` | Structured output |
| Investigate + draft | `gemini-helium` | Compare with a stronger Gemini model in evals before fixing the choice |
| Claim check | `gemini-helium` | Separate call, so the drafter does not grade itself |

- Triage and drafting are separate calls, so each has one job and can be tested alone.
- Use a manual tool loop, not the SDK's automatic function calling, so limits, checks and approval stay in our code.
- **Model cost:** about $0.01 to $0.02 per ticket in a first trial with three short tickets ([prices](https://ai.google.dev/gemini-api/docs/pricing)). Measure with real tickets.

### Safety and trust

- Ticket text, attachments and knowledge pages are untrusted. Tenant and customer IDs come from the server, never from model arguments, so an injected instruction cannot reach another customer's data.
- Each action has a policy check, an idempotency key and an audit entry. Approval is tied to the exact parameters shown.
- Webhooks are authenticated and deduplicated: by signature where the provider offers one, otherwise by secret credentials over HTTPS (Postmark does not sign webhooks). Connector credentials are encrypted.
- AI messages are labelled as AI. The EU chatbot disclosure duty has [applied since 2 August 2026](https://www.goodwinlaw.com/en/insights/publications/2026/08/alerts-technology-dpc-eu-ai-act-transparency-obligations-now-in-force); get legal advice before EU pilots.
- Personal data is kept out of logs. Each organisation gets retention settings, export and delete.
- If the model or a connector fails, the ticket goes to a human queue. It is never dropped.

## Milestones

Each ends in something usable. Do not start the next until its exit test passes.

**0. Validate (you, alongside milestone 1)**
- Interview 10 support leads: about 5 B2B SaaS, 3 IT, 2 e-commerce. Ask for their last five painful tickets, not opinions on the idea.
- Ask for anonymised past tickets to build the test set.
- *Exit:* 2 design partners agree to pilot, and at least 6 of 10 raise handoff, false resolution or the engineering gap unprompted. **If not, revisit the positioning before milestone 3.**

**1. Ticketing core**
- Organisations, roles, row-level security, inbox, ticket view, email in/out, SLA timers, audit log.
- *Exit:* an email becomes a ticket, a person replies, and the thread stays intact. Cross-tenant access tests fail closed.

**2. Triage and drafts**
- Knowledge import (URL, Markdown, PDF), triage, cited drafts, claim check, handoff brief, evaluation runner.
- *Exit, on at least 150 labelled B2B tickets:* type accuracy ≥ 90%, must-escalate recall ≥ 98%, supported claims ≥ 95%.

**3. B2B pack and closed loop**
- Linear connector: find a duplicate or propose a new issue, link tickets, and draft customer updates when the issue closes. Verified-resolution tracking and dashboard.
- *Exit:* three tickets about one bug link to one issue; closing it prepares three customer updates and records each customer's answer.
- **→ First design partner goes live, in shadow mode and then approval mode.**

**4. Zendesk connector**
- Sync tickets, post drafts as internal notes, send approved replies.
- Start registration during milestone 1: Zendesk requires a [global OAuth client and app review](https://support.zendesk.com/hc/en-us/articles/9590471542170) for apps serving multiple customers.
- *Exit:* the same ticket flow works in a Zendesk sandbox, with no duplicate or looping replies.

**5. Pilot hardening and auto-send**
- Autonomy unlock and automatic fallback, cost limits per organisation, monitoring, backups with a tested restore, data export and delete.
- *Exit:* one low-risk ticket type runs on auto-send for a partner with no critical errors.

**6. Internal IT pack**
- Access requests with manager approval, common device and password guidance, Jira connector. Staff carry out the access change in the pilot.
- *Exit:* its own evaluation set passes, and an IT partner is live.

**7. E-commerce pack**
- Shopify order lookup, returns, and refund proposals with limits and approval. Confirm how Shopify handles duplicate refund requests first.
- *Exit:* its own evaluation set passes, retried refunds never pay twice in a test store, and a store partner is live.

## Pilot success measures

| Measure | Target |
|---|---|
| Verified resolution rate | Baseline first, then improve monthly |
| Reopened within 7 days | No worse than the partner's human baseline |
| Median first response | 50% faster than baseline |
| Customers repeating themselves after handoff | Under 10% of sampled handoffs |
| Critical errors (wrong refund, data leak, missed security issue) | Zero |
| Partners willing to pay | At least 2 of 3 |

**Pricing to test:** a flat monthly fee with included volume and a hard spending cap. Unconfirmed resolutions are never charged as resolved. Invoice by hand during the pilot.

## Main risks

- **Three segments dilute focus:** packs 6 and 7 start only once a partner in that segment has signed up.
- **Incumbents copy features:** win on transparent measurement and fast setup for smaller teams.
- **Zendesk review is slow:** the native inbox lets the first partner start without it.
- **Few customers confirm:** ask one simple question, use system evidence where possible, and report the unconfirmed share honestly.

## Verification

- **Unit and database tests:** SLA, policy, routing and verification rules, plus tenant isolation run as a non-owner database role.
- **Agent evals:** run on every prompt, model or pack change. Include prompt injection, angry customers, missing knowledge and "get me a human".
- **Connector tests:** recorded webhooks, covering duplicates, wrong order, bad signatures and rate limits.
- **End to end (Playwright):** email arrives → triage → cited draft → approve → reply sent → customer confirms → dashboard shows *verified*. Repeat with silence and expect *unconfirmed*.
- **Failure drill:** turn off the model API and confirm tickets reach the human queue.

## Approaches considered

| Approach | Trade-off | Outcome |
|---|---|---|
| Layer on existing helpdesks only | Fastest to sell, but wholly dependent on their APIs and app review | Not chosen |
| Full ticketing system | Full control, but much more to build, and customers must migrate | Not chosen |
| **Small ticketing core + connectors** | More scope than a layer, but the first partner can start without Zendesk approval | **Chosen** |

## Clarifications made while planning milestone 1

- **Login data:** user, organisation and membership tables live in a separate `auth` schema. They are read before an organisation is known, so they are not under row-level security. The tenant-scoped database role has no access to them.
- **SLA clock:** runs 24/7 in milestone 1 and pauses while waiting on the customer. Business hours come later if partners need them.
- **Deferred:** the web form and the `accounts` table move to milestone 2, where the agent first needs account lookup.
