export const STATUSES = ["new", "open", "pending", "solved"] as const;
export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;

/** `pending` means waiting on the customer. */
export type Status = (typeof STATUSES)[number];
export type Priority = (typeof PRIORITIES)[number];
export type TicketEvent =
  | "customer_message" | "customer_confirmation" | "automated_message" | "agent_reply" | "mark_pending" | "mark_solved" | "reopen";
