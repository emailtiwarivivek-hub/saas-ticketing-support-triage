import type { Status } from "../../core/types";

const STATUS: Record<string, Status> = { new: "new", open: "open", pending: "pending", hold: "pending", solved: "solved", closed: "solved", deleted: "solved" };
/** Zendesk's fixed statuses. Custom ones always belong to one of these, and it is what the API gives. */
export const toStatus = (zendesk: string): Status => STATUS[zendesk] ?? "open";
