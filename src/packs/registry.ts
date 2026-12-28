import { b2bSaas } from "./b2b-saas";
import type { Pack } from "./types";

// shortcut: every organisation uses this pack, store a choice per organisation when a second pack exists.
export const defaultPack: Pack = b2bSaas;
