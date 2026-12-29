# Support desk

A shared support inbox: customer emails become tickets, teammates answer from the inbox, and each organisation's data stays separate.
An AI agent sorts each new message, looks up answers, and drafts a reply with sources. A person sends every reply, until a ticket type has earned automatic replies and an admin turns them on.
The build order is in [docs/ROADMAP.md](docs/ROADMAP.md).

## Requirements

Node 24 or later, Docker, and Google Chrome (for the browser tests).

## First run

```
npm install
cp .env.example .env
npm run db:up
npm run db:migrate
npm run dev        # http://localhost:3100
npm run worker     # in a second terminal: reads incoming mail and sends replies
```

With `EMAIL_MODE=file`, nothing is really sent. Every email, including the sign-up link, is a JSON file in `.outbox/`.

`docker/init.sql` runs only when the database volume is first created.

## The agent

For each customer message, the worker:

1. sorts the ticket (type, priority), and applies fixed rules for security, legal, outages, danger, VIPs and "I want a person";
2. for those, writes a short brief for a teammate and stops;
3. for the rest, searches the knowledge base, the customer's account and solved tickets, and drafts a reply;
4. checks every claim in the draft against its sources in a separate call. An unsupported claim blocks the draft.

It uses Google Gemini. Put a key from https://aistudio.google.com/apikey in `.env` as `GEMINI_API_KEY`.
Without one, or while Gemini is overloaded, tickets work as usual and show "AI unavailable". The worker tries again for about an hour.

Ticket text is sent to Google. **On the free tier, Google uses it to improve its products, so use the paid tier for real customers.**
The free tier also allowed only 20 requests a day for `gemini-helium` on 2026-12-28. A drafted ticket takes about 5.
Add help articles under Knowledge first: drafts state only what is written there. Tokens and cost per call are in `app.agent_runs`.
Models and prices are in `src/agent/models.ts`.

Add customer companies under Companies, by their email domain. For a VIP, a person answers every ticket.
Customers can also write through the public form at `/form/{organisation}`.

## Settings

| Variable | Meaning |
|---|---|
| `OWNER_DATABASE_URL` | Used by `db:migrate` only. Do not give it to the app or worker in production. |
| `APP_DATABASE_URL` | Ticket data, limited to one organisation at a time by row-level security |
| `SYSTEM_DATABASE_URL` | Logins and the job queue |
| `APP_URL` | Public address of the app |
| `BETTER_AUTH_SECRET` | At least 32 random characters: `openssl rand -base64 32` |
| `CLIENT_IP_HEADER` | The header in which the host's proxy puts the visitor's address. `x-forwarded-for` unless set. Visitors must not be able to set it. |
| `INBOUND_DOMAIN` | Customers write to `{organisation}@INBOUND_DOMAIN` |
| `SYSTEM_EMAIL_FROM` | Sender of sign-up and invitation emails |
| `GEMINI_API_KEY`, `MODEL` | For the agent. A new model needs a price in `src/agent/models.ts`. |
| `AI_MONTHLY_LIMIT_USD` | The most all organisations together may spend on AI in a month. $100 unless set. |
| `CREDENTIALS_KEYS` | Encrypts the access of connected services: `openssl rand -base64 32`. To change it, add the new key after a comma. |
| `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET`, `LINEAR_WEBHOOK_SECRET` | Optional, see Linear below |
| `JIRA_CLIENT_ID`, `JIRA_CLIENT_SECRET` | Optional, see Jira below |
| `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET` | Optional, see Shopify below |
| `ZENDESK_CLIENT_ID`, `ZENDESK_CLIENT_SECRET`, `ZENDESK_MARKETPLACE_*` | Optional, see Zendesk below |
| `EMAIL_MODE` | `file` or `postmark` |
| `POSTMARK_SERVER_TOKEN` | Needed when `EMAIL_MODE=postmark` |
| `POSTMARK_WEBHOOK_USER`, `POSTMARK_WEBHOOK_PASSWORD` | Protect the webhook; choose a long random password |

To run it in production, see [docs/runbook.md](docs/runbook.md). `render.yaml` sets everything up on Render. There, `DATABASE_HOST`, `DATABASE_NAME` and `*_DATABASE_PASSWORD` replace the database addresses, and `ADMIN_DATABASE_URL` lets the database changes create our three database users.

## Checks

```
npm test
npm run typecheck
npm run lint
npm run e2e        # builds the app, then drives it in Chrome on ports 3101 to 3106
npm run rehearse   # runs the real image with the settings of render.yaml, on a new database in Docker; port 3105
npm run load       # imports 10,000 Zendesk tickets and receives 1,000 emails at once, with stand-ins; ports 3101 to 3106
npm run drill      # causes outages and a restore on purpose, with stand-ins; ports 3101 to 3104
```

Tests empty the `support_test_*` and `support_e2e` databases. They never touch `support`, and never call the real Gemini API.

## Postmark

1. Verify `INBOUND_DOMAIN` as a sending domain (DKIM and Return-Path).
2. Point the domain's MX record at Postmark and set it as the server's inbound domain.
3. Set the inbound webhook to `https://USER:PASSWORD@your-app/api/webhooks/postmark`.
4. Set `EMAIL_MODE=postmark` and the server token.
5. Send one email from Gmail and one from Outlook, reply to both, and check that each conversation stays in one thread. Local tests cannot prove this.

## Linear

Optional. It links bug reports to one engineering issue and lists the affected customers under Fixes when that issue is completed.

1. Create an app at https://linear.app/settings/api/applications/new with the callback URL `{APP_URL}/api/oauth/linear/callback`.
2. Turn on webhooks for it, for Issues, with the URL `{APP_URL}/api/webhooks/linear`. Linear must be able to reach this address, so `localhost` does not work. Without webhooks, a daily check still finds completed issues.
3. Put the client ID, client secret and webhook secret in `.env`, then restart the app and worker.
4. An owner or admin connects under Connections and chooses the team for new issues.

This has only been tested against a stand-in for Linear, not the real service.

## Jira

Optional, and used like Linear. If both are connected, new issues go to Linear.

1. Create an OAuth 2.0 app at https://developer.atlassian.com/console/myapps/ with the callback URL `{APP_URL}/api/oauth/jira/callback`. Give it the Jira API permissions `read:jira-work`, `write:jira-work` and `manage:jira-webhook`.
2. Put its client ID and secret in `.env`, then restart the app and worker.
3. An owner or admin connects under Connections and chooses the project for new issues.
4. Our webhook is added by itself and renewed when 10 of its 30 days remain. **While the app is private, Jira sends webhooks only if the app's owner made the connection.** Turn on sharing for the app before connecting others. A daily check finds what webhooks miss.

If the project requires a field that we do not fill in, creating an issue fails and names the field.

This has only been tested against a stand-in for Jira, not the real service.

## Zendesk

Optional. A team keeps working in Zendesk. Its tickets are copied here, suggested replies appear there as private notes, and approved replies are sent by Zendesk. Zendesk's own timers and email rules stay in charge.

1. Create an OAuth client in Zendesk with the redirect URL `{APP_URL}/api/oauth/zendesk/callback`. To serve several Zendesk customers it must be a global one, which Zendesk reviews.
2. Put its identifier and secret in `.env`, then restart the app and worker. The `ZENDESK_MARKETPLACE_*` values come from Zendesk's marketplace portal.
3. An owner or admin here, who is also an admin in Zendesk, connects under Connections. Tickets of the last 90 days are copied first, without starting the AI on them.
4. Our webhook is added by itself. If Zendesk refuses it, or cannot reach `APP_URL`, changes are still found every 10 minutes.

A reply is not sent if someone wrote to the customer in Zendesk meanwhile. Files stay in Zendesk; only their names are shown here.

This has only been tested against a stand-in for Zendesk, not the real service.

## Online shops with Shopify

Choose "Online shop" under AI, connect Shopify under Connections, then set the return policy and refund limits. Both are linked from the AI page. Without limits nothing can be refunded.

- Orders are read live. Anyone can write an address into an email, so a shopper learns only the general state of an order with their address. For everything else they must open a link that we send to the address on the order. Someone who gives another person's order number gets the same reply as for a number that does not exist.
- The AI only says which items a refund is about. Shopify calculates the amount, our rules check it, and a teammate approves that exact amount. If the order changed since, nothing is paid and the new amount needs its own approval.
- Refunds cover items, not shipping costs, and stock stays as it is. Cancelling and changing an address are done by a person in Shopify.
- Limits count refunds made here in the last 24 hours, not those made in Shopify itself.

To set it up:

1. Create an app at https://dev.shopify.com with the redirect URL `{APP_URL}/api/oauth/shopify/callback`, and allow the scopes listed in `src/connectors/shopify/oauth.ts`. Serving several shops needs Shopify's review.
2. Request access to protected customer data, with the email address. Until Shopify approves it, orders cannot be matched to shoppers, and the Connections page says so.
3. Set the three privacy webhooks (`customers/data_request`, `customers/redact`, `shop/redact`) to `{APP_URL}/api/webhooks/shopify` in the app's settings, for the whole app. The one for uninstalling is added when a shop connects.
4. Put the client ID and secret in `.env`, then restart the app and worker.

Shopify shows an app only the orders of the last 60 days, unless you also request older ones.

This has only been tested against a stand-in for Shopify, not the real service.

## Internal IT teams

Choose "Internal IT" under AI. Then upload the full list of employees, and add the systems they can ask for. Both are linked from that page.

- Someone who asks for access gets a link to confirm it. Then their manager must approve, and for a sensitive system its owner too. An approver needs the link and a separate code; for sensitive systems they must also sign in with the address in the list.
- We never grant access. IT sets it up and says so on the ticket. Temporary access opens a new ticket on its last day.
- IT hears about a request nobody answers after 2 days, and it ends after 7.
- Articles marked "Only employees" are used only for people who confirmed that they wrote the message.
- Passwords, one-time codes and card numbers are removed from messages before they are stored, for every kind of team. This looks for common wordings, so it can miss some.

## Who sees AI drafts

New organisations start with "Only compare": drafts are written but only admins see them, under Results. Turn on drafts for each ticket type under AI. A person sends every reply in both settings.

## Automatic replies

Off by default, and possible only for how-to questions and feature requests. An admin can turn them on for a type once 95% of its last 50 reviewed drafts were good and none had a serious mistake. That admin also needs two-step sign-in, under Security.
Using, editing or discarding a draft counts as its review. Each automatic reply waits 2 minutes, can be stopped, says it was written by AI, and is sent once per ticket at most. The rules are in `src/core/gate.ts`.
Automatic replies turn themselves off after a serious mistake, too many bad ones, or a change of model or prompts.

## Spending limits

Each organisation has a monthly limit for AI, $25 unless an admin changes it under AI, and $500 at most. One ticket can cost at most $1. All organisations together share `AI_MONTHLY_LIMIT_USD`. At a limit, tickets continue without AI.
