import { createHash } from "node:crypto";
import type { Pack } from "../packs/types";
import { CHECK_PROMPT } from "./check";
import { MODEL, THINKING } from "./models";
import { investigatePrompt } from "./prompts/investigate";
import { triagePrompt } from "./prompts/triage";

/** Changes with anything that decides how a draft turns out. Reviews of one version say nothing about another. */
export const agentVersion = (pack: Pack): string => createHash("sha256")
  .update(JSON.stringify([MODEL, THINKING, triagePrompt(pack), investigatePrompt(pack), CHECK_PROMPT])).digest("hex").slice(0, 12);
