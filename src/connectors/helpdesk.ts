import type { Status } from "../core/types";
import { activeConnection } from "./connections";
import { ZendeskHelpdesk } from "./zendesk/client";

export type ExternalComment = {
  externalId: string; author: { externalId: string; name: string; email: string | null }; isStaff: boolean; public: boolean;
  body: string; files: string[]; createdAt: Date;
};
export type ExternalTicket = {
  externalId: string; subject: string; status: Status; createdAt: Date; updatedAt: Date;
  /** Nothing can be added to it any more. */
  closed: boolean;
  /** Merged into another ticket. */
  merged: boolean;
  requester: { externalId: string; name: string; email: string | null };
  /** Oldest first. */
  comments: ExternalComment[];
};
export type StatusChange = { from: Status; to: Status };

/** Another system that owns the ticket and talks to the customer. */
export interface Helpdesk {
  readonly connectionId: string;
  /** Null when it was deleted. */
  getTicket(externalId: string): Promise<ExternalTicket | null>;
  /** `since` counts only without a cursor. */
  listChangedSince(cursor: string | null, since: Date): Promise<{ changes: { externalId: string; updatedAt: Date }[]; next: string; done: boolean }>;
  /**
   * `known` holds the public comments we have read. With any other one there, this throws ConflictError and writes nothing.
   * `status` is changed too, unless someone there already changed it from `from`.
   */
  addComment(externalId: string, input: { body: string; public: boolean; idempotencyKey: string; known?: ReadonlySet<string>; status?: StatusChange }): Promise<{ commentId: string }>;
  /** Comments we wrote: our idempotency key and their comment ID. */
  ownComments(externalId: string): Promise<Map<string, string>>;
  /** False when someone there changed it first. */
  setStatus(externalId: string, change: StatusChange): Promise<boolean>;
  /** A new ticket about a closed one, with a private comment. Does nothing if there is one already. */
  openFollowUp(externalId: string, body: string): Promise<void>;
}

/** Null when it is disconnected or needs attention. `background` work leaves half of the allowed requests to live tickets. */
export async function getHelpdesk(orgId: string, background = false): Promise<{ helpdesk: Helpdesk; startedAt: Date } | null> {
  const c = await activeConnection(orgId, "zendesk");
  return c && { helpdesk: new ZendeskHelpdesk(orgId, c.id, c.account, background), startedAt: new Date(c.settings.startedAt!) };
}
