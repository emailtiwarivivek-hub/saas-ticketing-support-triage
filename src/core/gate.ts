import type { Mode } from "../db/schema";
import type { Triage } from "../packs/types";
import type { Status } from "./types";

export type GateInput = {
  mode: Mode; canAutoSend: boolean; typeUnchanged: boolean; triage: Pick<Triage, "confidence" | "sentiment"> | null; escalationReasons: string[];
  checksPass: boolean; citations: number; openProposals: number; tier: "standard" | "vip"; status: Status;
  automaticReplies: number; withinBudget: boolean; stopped: boolean;
};

// Every one of these must be true before a reply goes out without a person.
const RULES: [reason: string, allows: (i: GateInput) => boolean][] = [
  ["automatic replies are off for this type", (i) => i.mode === "auto"],
  ["this type always needs a person", (i) => i.canAutoSend],
  ["the type was changed", (i) => i.typeUnchanged],
  ["the request was unclear", (i) => i.triage?.confidence === "high"],
  ["the customer is angry", (i) => i.triage !== null && i.triage.sentiment !== "angry"],
  ["it was escalated", (i) => !i.escalationReasons.length],
  ["VIP customer", (i) => i.tier !== "vip"],
  ["a claim has no source", (i) => i.checksPass],
  ["it cites no source", (i) => i.citations > 0],
  ["an action waits for approval", (i) => !i.openProposals],
  ["the ticket is not waiting for us", (i) => i.status === "new" || i.status === "open"],
  ["AI has already answered this ticket once", (i) => !i.automaticReplies],
  ["the spending limit is reached", (i) => i.withinBudget],
  ["automatic replies are stopped everywhere", (i) => !i.stopped],
];

/** Why this draft must not go out by itself. Empty means it may. */
export const gate = (input: GateInput): string[] => RULES.filter(([, allows]) => !allows(input)).map(([reason]) => reason);
