import { sql } from "drizzle-orm";
import { Pool } from "pg";
import { eraseContact, eraseOrg } from "../core/erase";
import { NotFoundError } from "../core/errors";
import { organization } from "./auth-schema";
import { systemDb, systemPool } from "./client";
import { withTenant } from "./tenant";
import { withDatabaseUrls } from "./urls";

/** The database that was replaced, if it can still be read. */
type Old = { app: string; system: string };

/**
 * Makes a restored database safe to start on. Work that was waiting at the restore point may have been done since,
 * so nothing of it may simply run again. Run it before the app and worker start.
 */
export async function afterRestore(old?: Old) {
  await checkRules();
  const done = { replies: 0, automaticReplies: 0, changes: 0, customersErased: 0, organisationsErased: 0 };
  for (const { id, name } of await systemDb.select({ id: organization.id, name: organization.name }).from(organization)) {
    const count = await withTenant(id, async (tx) => {
      const run = async (q: ReturnType<typeof sql>) => (await tx.execute(q)).rowCount ?? 0;
      return {
        // A person decides whether to send these again.
        replies: await run(sql`update app.messages set delivery = 'unknown' where org_id = ${id} and delivery in ('queued', 'sending')`),
        automaticReplies: await run(sql`update app.drafts set auto_send_at = null where org_id = ${id} and auto_send_at is not null and status = 'ready'`),
        // "running" makes the worker look for an earlier result before it changes anything.
        changes: await run(sql`update app.action_proposals set status = 'running' where org_id = ${id} and status = 'approved'`),
      };
    });
    done.replies += count.replies; done.automaticReplies += count.automaticReplies; done.changes += count.changes;
    if (!old) continue;
    const erased = await readOld(old, id);
    if (erased.org) { await eraseOrg(id, name, "after-restore"); done.organisationsErased++; continue; }
    for (const contactId of erased.contacts) {
      const again = await withTenant(id, (tx) => tx.execute(sql`select 1 from app.contacts where org_id = ${id} and id = ${contactId} and email not like 'erased-%'`));
      if (!again.rowCount) continue;
      await eraseContact(id, contactId, { type: "system", id: "after-restore" }).catch((e) => { if (!(e instanceof NotFoundError)) throw e; });
      done.customersErased++;
    }
  }
  return done;
}

async function checkRules(): Promise<void> {
  const { rows: [r] } = await systemPool.query<{ open: string | null; roles: number; strong: string | null }>(`select
    (select string_agg(relname, ', ') from pg_class where relnamespace = 'app'::regnamespace and relkind = 'r' and not (relrowsecurity and relforcerowsecurity)) as open,
    (select count(*)::int from pg_roles where rolname in ('support_owner', 'support_app', 'support_system')) as roles,
    (select string_agg(rolname, ', ') from pg_roles where rolname like 'support\\_%' and (rolsuper or rolbypassrls)) as strong`);
  if (r.open) throw new Error(`These tables do not separate organisations: ${r.open}`);
  if (r.roles !== 3) throw new Error("A database role is missing: support_owner, support_app and support_system are needed");
  if (r.strong) throw new Error(`These roles can read every organisation: ${r.strong}`);
}

/** Only right before this program opens more connections of its own. */
async function checkUnused(): Promise<void> {
  const { rowCount } = await systemPool.query(`select 1 from pg_stat_activity
    where datname = current_database() and usename in ('support_app', 'support_system') and pid <> pg_backend_pid()`);
  if (rowCount) throw new Error("Something is connected to this database. Stop the app and worker first.");
}

/** Only recorded erasures count, so pointing this at a wrong or empty database erases nothing. */
async function readOld(old: Old, orgId: string): Promise<{ org: boolean; contacts: string[] }> {
  const system = new Pool({ connectionString: old.system, max: 1 }), app = new Pool({ connectionString: old.app, max: 1 });
  try {
    const org = await system.query("select 1 from control.org_lookup where kind = 'retired_slug' and org_id = $1", [orgId]);
    await app.query("select set_config('app.org_id', $1, false)", [orgId]);
    const { rows } = await app.query<{ id: string }>("select data->>'contactId' as id from app.audit_events where org_id = $1 and action = 'contact.erased'", [orgId]);
    return { org: Boolean(org.rowCount), contacts: rows.map((r) => r.id) };
  } finally {
    await Promise.all([system.end(), app.end()]);
  }
}

if (process.argv[1]?.endsWith("after-restore.ts")) {
  const { OLD_APP_DATABASE_URL: app, OLD_SYSTEM_DATABASE_URL: system } = withDatabaseUrls(process.env);
  if (Boolean(app) !== Boolean(system)) throw new Error("Set both OLD_APP_DATABASE_URL and OLD_SYSTEM_DATABASE_URL, or neither");
  checkUnused().then(() => afterRestore(app && system ? { app, system } : undefined)).then((done) => {
    console.log("Ready to start.", done);
    if (!app) console.log("The old database was not read. Anyone erased after the restore point must be erased again by hand.");
    process.exit(0);
  }, (e) => { console.error("Do not start yet:", e.message); process.exit(1); });
}
