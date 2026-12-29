import type { QueueOptions } from "pg-boss";

// Apart from queue.ts, which needs the app's settings: database changes run without them.
export type Jobs = {
  "process-inbound": { orgId: string; inboundId: string };
  "send-reply": { orgId: string; messageId: string };
  "import-doc": { orgId: string; docId: string };
  "run-agent": { orgId: string; ticketId: string; messageId: string };
  "run-action": { orgId: string; proposalId: string };
  "issue-count": { orgId: string; issueId: string };
  "issue-changed": { orgId: string; eventId: string };
  "apply-retention": Record<string, never>;
  "check-issues": Record<string, never>;
  "check-thanks": { orgId: string; ticketId: string; messageId: string };
  "settle-resolution": { orgId: string; ticketId: string; resolutionId: string };
  /** With `webhook`: it still works, but we no longer hear about changes at once. */
  "connection-alert": { orgId: string; connectionId: string; webhook?: true };
  "auto-send": { orgId: string; draftId: string };
  "autonomy-alert": { orgId: string; ticketType: string; reason: string };
  "budget-alert": { orgId: string; percent: 80 | 100 };
  /** Reads one ticket again from the system that owns it. */
  "sync-ticket": { orgId: string; externalId: string };
  /** The same for old tickets, more slowly, so live ones are not held up. */
  "sync-history": { orgId: string; externalId: string };
  /** Finds changes whose webhook never came. Without an organisation: all of them. */
  "reconcile": { orgId?: string };
  /** Sends a message to the system that owns the ticket. Without one: only the ticket's status. */
  "write-back": { orgId: string; ticketId: string; messageId?: string };
  /** Emails about access: `id` is an approval, or for "it" the access request. */
  "access-mail": { orgId: string; kind: "approve" | "remind" | "code" | "it"; id: string };
  "access-check": Record<string, never>;
  /** Asks the owner of an order whether they wrote to us. `id` is a ticket_orders row. */
  "order-mail": { orgId: string; id: string };
  "check-refund": { orgId: string; proposalId: string };
  "shop-privacy": { orgId: string; eventId: string };
  "spike-alert": { orgId: string; type: string; tickets: number };
  "sla-check": { orgId: string; ticketId: string; kind: "first_response" | "resolution" };
};

export const QUEUES: Record<keyof Jobs, QueueOptions> = {
  "process-inbound": { retryLimit: 8, retryDelay: 5, retryBackoff: true },
  "send-reply": { retryLimit: 5, retryDelay: 30, retryBackoff: true, expireInSeconds: 120 },
  "import-doc": { retryLimit: 2, retryDelay: 30, retryBackoff: true, expireInSeconds: 180 },
  // Five retries over about an hour, for when the model service is down.
  "run-agent": { retryLimit: 5, retryDelay: 120, retryBackoff: true, expireInSeconds: 1800 },
  "run-action": { retryLimit: 5, retryDelay: 15, retryBackoff: true, expireInSeconds: 120 },
  "issue-count": { retryLimit: 5, retryDelay: 60, retryBackoff: true },
  "issue-changed": { retryLimit: 8, retryDelay: 15, retryBackoff: true, expireInSeconds: 60 },
  "apply-retention": { retryLimit: 2, retryDelay: 600, expireInSeconds: 3600 },
  "check-issues": { retryLimit: 2, retryDelay: 600 },
  "check-thanks": { retryLimit: 5, retryDelay: 15, retryBackoff: true, expireInSeconds: 600 },
  "settle-resolution": { retryLimit: 5, retryDelay: 30, retryBackoff: true },
  "connection-alert": { retryLimit: 5, retryDelay: 30, retryBackoff: true },
  "auto-send": { retryLimit: 3, retryDelay: 15, retryBackoff: true },
  "autonomy-alert": { retryLimit: 5, retryDelay: 30, retryBackoff: true },
  "budget-alert": { retryLimit: 5, retryDelay: 30, retryBackoff: true },
  "sync-ticket": { retryLimit: 8, retryDelay: 10, retryBackoff: true, expireInSeconds: 600 },
  "sync-history": { retryLimit: 8, retryDelay: 60, retryBackoff: true, expireInSeconds: 900 },
  "reconcile": { retryLimit: 3, retryDelay: 60, retryBackoff: true, expireInSeconds: 1800 },
  "write-back": { retryLimit: 5, retryDelay: 20, retryBackoff: true, expireInSeconds: 600 },
  // A code is of no use after ten minutes.
  "access-mail": { retryLimit: 5, retryDelay: 15, retryBackoff: true },
  "access-check": { retryLimit: 2, retryDelay: 60, expireInSeconds: 1800 },
  "order-mail": { retryLimit: 5, retryDelay: 15, retryBackoff: true },
  "check-refund": { retryLimit: 8, retryDelay: 60, retryBackoff: true },
  "shop-privacy": { retryLimit: 8, retryDelay: 60, retryBackoff: true },
  "spike-alert": { retryLimit: 5, retryDelay: 30, retryBackoff: true },
  "sla-check": { retryLimit: 5, retryDelay: 30, retryBackoff: true },
};
