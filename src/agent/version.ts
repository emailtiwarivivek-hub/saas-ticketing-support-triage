import { createHash } from "node:crypto";
import { defaultPack } from "../packs/registry";
import { CHECK_PROMPT } from "./check";
import { MODEL, THINKING } from "./models";
import { INVESTIGATE_PROMPT } from "./prompts/investigate";
import { triagePrompt } from "./prompts/triage";

/** Changes with anything that decides how a draft turns out. Reviews of one version say nothing about another. */
export const AGENT_VERSION = createHash("sha256")
  .update(JSON.stringify([MODEL, THINKING, triagePrompt(defaultPack), INVESTIGATE_PROMPT, CHECK_PROMPT])).digest("hex").slice(0, 12);
