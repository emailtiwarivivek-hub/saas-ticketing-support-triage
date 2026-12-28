# Runbook

For whoever runs the service. Nothing is hosted yet, so steps that depend on the host say so.

## What runs

One image, built from `Dockerfile`:

| Part | Command | Database settings it gets |
|---|---|---|
| App | the default, port 3100 | app, system |
| Worker | `node --import tsx src/worker/index.ts` | app, system |
| Database changes | `node --import tsx src/db/migrate.ts` | owner, system |

Settings are listed in the README. Keep them in the host's secret store. The secrets in `.env.example` are public, so the app and worker refuse to start with them anywhere but on localhost. Staging and production have their own keys, database and email domain.

## Release

1. Run the database changes. 2. Replace the worker. 3. Replace the app.

Every database change must work with the version that is still running: add first, and remove a column only in a later release, once nothing uses it. Then going back means starting the previous image. Never undo a database change by hand.

## Monitoring

- `/api/health`: this copy of the app reaches its database. The host uses it to decide on restarts.
- `/api/health/problems`: answers 503 and names the problems. Point an uptime monitor at it, every minute, and let it alert by something other than our own email domain.

| Problem | Means | Do |
|---|---|---|
| `worker-down` | No worker heartbeat for 2 minutes. No email is read or sent. | Read the worker's log and restart it. Waiting jobs are kept. |
| `jobs-waiting` | A job has been due for over 5 minutes | With `worker-down`, fix that first. Otherwise the worker is overloaded: start a second one. |
| `inbound-email` | An email from the last day was not turned into a ticket | See "Email outage" |
| `replies-unknown` | We cannot tell whether a reply was sent, in the last day | A teammate checks Postmark's activity, then uses "Send again" on the ticket only if it was not sent |
| `model-failures` | Over 10% of the last hour's model calls failed, from 10 calls | See "Model outage" |
| `ai-limit` | All organisations together used 80% of `AI_MONTHLY_LIMIT_USD`. At 100% the AI stops for everyone and tickets go on without it. | Look for an organisation that spends unusually much. Then raise the limit and restart the app and worker, or wait for the next month (UTC). |
| `check-failed` | The check itself failed | Usually the database. Look at `/api/health`. |

A Linear connection that needs attention is not listed: its organisation's admins get an email, because only they can fix it.
Logs hold IDs and error types, never email text or addresses. Keep it that way.

## Stop the AI

**Automatic replies, everywhere, at once** (with the owner database role; works while the model or worker is down):

- Stop: `insert into control.flags values ('auto_send_stopped') on conflict do nothing`
- Allow again: `delete from control.flags where name = 'auto_send_stopped'`

Waiting replies are not sent and stay as drafts. One organisation stops its own under AI, "Stop all automatic replies".

**Drafts too:** empty `GEMINI_API_KEY` and restart the worker. Tickets then show "AI unavailable" and work as usual.

## Model outage

Do nothing at first: each ticket is tried again for about an hour. Tell teams that drafts are late. Error codes are in `app.agent_runs.error_code`; 429 means the Gemini quota is used up. Tickets that ran out of tries stay without a draft, and people answer them.

## Email outage

- **Postmark is down:** replies are tried 5 more times over about 15 minutes, then marked "Delivery failed" with a "Send again" button. If the connection breaks while sending, we cannot know: the reply is marked unknown and is not sent again by itself. Incoming email waits at Postmark, which sends it again.
- **An email could not be read:** the raw email stays in `app.inbound_emails`, with the field names in `error`. Fix the reader, then queue a `process-inbound` job for that row.

## Suspected data leak

1. Note the time and what was seen. Do not delete logs.
2. If one organisation may see another's data, stop the app and worker now.
3. Change the keys that may have leaked, see below.
4. Find what was reached: `app.audit_events`, the host's request logs, `auth.session`.
5. Tell the owner the same day. Whether and when customers and authorities must be told is a legal question with short deadlines, so ask at once.

## Someone cannot sign in

- **Too many attempts:** 10 wrong passwords block an address for 15 minutes. Resetting the password opens it at once.
- **Lost phone and backup codes:** confirm who they are in another way than by email. Then, with the owner database role, for their user ID: `delete from auth.two_factor where user_id = '…'; update auth."user" set two_factor_enabled = false where id = '…'; delete from auth.session where user_id = '…'`

## Before opening sign-up to everyone

- Set `AI_MONTHLY_LIMIT_USD` to what you can afford. Anyone can create an organisation, so a stranger could still use it up and pause the AI for everyone.
- Set a budget at Google too. A call that fails or times out counts as free here, but Google may charge for it.
- The host's proxy must replace `x-forwarded-for`, or limits per IP address can be avoided.

## Changing keys

| Key | How | Effect |
|---|---|---|
| Database passwords | `alter role … password`, then restart | Short interruption |
| `BETTER_AUTH_SECRET` | Replace and restart | Everyone signs in again. "Is it solved?" links that were already sent stop working. |
| `CREDENTIALS_KEYS` | Add the new key after a comma, keep the old ones | None. An old key that leaked still opens old rows, so those organisations must also connect again. |
| `LINEAR_CLIENT_SECRET`, `LINEAR_WEBHOOK_SECRET` | Change in Linear, then here | Webhooks fail until both match. The daily check catches up. |
| `POSTMARK_WEBHOOK_PASSWORD` | Change here, then in Postmark's webhook address | Postmark sends again what was refused |
| `POSTMARK_SERVER_TOKEN`, `GEMINI_API_KEY` | Make a new one, replace, restart, delete the old one | None |

## Restore

Goal: lose at most 1 hour of data, and be back within 4 hours. Practised only on one computer with a small database, by `npm run drill`. Practise it with the host's own backups before the first customer.

1. Stop the app and worker.
2. Restore to a point in time into a **new** database. Do not overwrite the old one.
3. Point `APP_DATABASE_URL` and `SYSTEM_DATABASE_URL` at the new database. If the old one can still be read, set `OLD_APP_DATABASE_URL` and `OLD_SYSTEM_DATABASE_URL` too.
4. Run `node --import tsx src/db/after-restore.ts`, before the app and worker start. If it says "Do not start yet", fix that first. It
   - checks the database roles, and that every table separates organisations;
   - marks waiting replies as unknown and stops waiting automatic ones, because they may have been sent already. A person decides on each;
   - lets approved changes in Linear first look for an earlier result;
   - erases again every customer and organisation that was erased after the restore point, as recorded in the old database. Without the old database, do this by hand.
5. Start the app and worker, and check `/api/health/problems`. `replies-unknown` is expected.
6. Emails that arrived after the restore point are missing. Find them in Postmark's activity or in the old database.
7. Look at the AI costs of this month at Google: ours start again from the restore point.
8. Write down how long it took.

## Practise failures

`npm run drill` takes a few minutes, uses the browser tests' database and stand-ins for Gemini, Postmark and Linear, and costs nothing. It stops and kills the worker, makes Gemini and Postmark unreachable, expires a Linear connection, and restores a backup. Each time it checks that no ticket is lost and nothing is sent twice. GitHub runs it on every push.
