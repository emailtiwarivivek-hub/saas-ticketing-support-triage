import type { Status, TicketEvent } from "./types";

export function nextStatus(current: Status, event: TicketEvent): Status {
  switch (event) {
    case "customer_message": return current === "new" ? "new" : "open";
    case "customer_confirmation":
    case "automated_message": return current;
    case "agent_reply":
    case "mark_pending": return "pending";
    case "mark_solved": return "solved";
    case "reopen": return "open";
  }
}
