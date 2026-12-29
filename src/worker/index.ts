import { PgBoss } from "pg-boss";
import { getMailer } from "../email/mailer";
import { env } from "../env";
import { runAgent } from "../agent/pipeline";
import { sendAutomatically } from "../core/auto-send";
import { checkAllAccess, sendAccessMail } from "./access";
import { alertAutonomy } from "./autonomy-alert";
import { alertBudget } from "./budget-alert";
import { alertConnection } from "./connection-alert";
import { applyRetentionToAll } from "../core/retention";
import { checkThanks } from "./check-thanks";
import { checkAllIssues, onIssueChanged } from "./issue-changed";
import { settleResolution } from "./settle-resolution";
import { showIssueCount } from "./issue-count";
import { runAction } from "./run-action";
import { importDocJob } from "./import-doc";
import { processInbound } from "./process-inbound";
import { QUEUES, type Jobs } from "./queue";
import { reconcile } from "./reconcile";
import { sendReply } from "./send-reply";
import { alertSpike, checkRefund, handlePrivacy, sendOrderMail } from "./shop";
import { syncTicket } from "./sync-ticket";
import { writeBack } from "./write-back";
import { checkSla } from "./sla-check";

const boss = new PgBoss({ connectionString: env.SYSTEM_DATABASE_URL, migrate: false, createSchema: false });
boss.on("error", (e) => console.error("job queue:", e.message));

const handle = <K extends keyof Jobs>(name: K, run: (data: Jobs[K], lastAttempt: boolean) => Promise<void>) =>
  // Without burstWhenBatchFull each worker would wait a second after every job, so a rush would take minutes.
  boss.work<Jobs[K]>(name, { localConcurrency: 4, pollingIntervalSeconds: 1, burstWhenBatchFull: true }, async ([job]) => {
    try {
      await run(job.data, job.retryCount >= QUEUES[name].retryLimit!);
    } catch (e) {
      // The error text may quote an email, so log only its type.
      const error = e instanceof Error ? e.name : "unknown";
      console.error("job failed", { name, id: job.id, error });
      throw new Error(error);
    }
  });

async function main() {
  await boss.start({ attempts: 10 });
  await handle("process-inbound", (job) => processInbound(job, new Date()));
  await handle("send-reply", (job, lastAttempt) => sendReply(job, getMailer(), lastAttempt));
  await handle("import-doc", importDocJob);
  await handle("run-agent", (job) => runAgent(job));
  await handle("run-action", runAction);
  await handle("issue-count", showIssueCount);
  await handle("issue-changed", onIssueChanged);
  await handle("check-issues", checkAllIssues);
  await boss.schedule("check-issues", "17 3 * * *");
  await handle("apply-retention", () => applyRetentionToAll(new Date()));
  await boss.schedule("apply-retention", "41 2 * * *");
  await handle("check-thanks", (job) => checkThanks(job));
  await handle("settle-resolution", (job) => settleResolution(job, new Date()));
  await handle("connection-alert", (job) => alertConnection(job, getMailer()));
  await handle("auto-send", (job) => sendAutomatically(job, new Date()));
  await handle("autonomy-alert", (job) => alertAutonomy(job, getMailer()));
  await handle("budget-alert", (job) => alertBudget(job, getMailer()));
  await handle("sync-ticket", (job) => syncTicket(job));
  await handle("sync-history", (job) => syncTicket(job, true));
  await handle("write-back", writeBack);
  await handle("reconcile", reconcile);
  await boss.schedule("reconcile", "*/10 * * * *");
  await handle("access-mail", (job) => sendAccessMail(job, getMailer(), new Date()));
  await handle("access-check", () => checkAllAccess(new Date()));
  await boss.schedule("access-check", "*/15 * * * *");
  await handle("order-mail", (job) => sendOrderMail(job, getMailer()));
  await handle("check-refund", (job) => checkRefund(job, new Date()));
  await handle("shop-privacy", (job) => handlePrivacy(job, getMailer()));
  await handle("spike-alert", (job) => alertSpike(job, getMailer()));
  await handle("sla-check", (job) => checkSla(job, new Date()));
  console.log("Worker started.");
}

for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => boss.stop().then(() => process.exit(0), () => process.exit(1)));

main().catch((e) => { console.error("worker could not start:", e.message); process.exit(1); });
