import { b2bSaas } from "./b2b-saas";
import { ecommerce } from "./ecommerce";
import { internalIt } from "./internal-it";
import type { Pack } from "./types";

export const DEFAULT_PACK = b2bSaas;
export const PACKS: Pack[] = [b2bSaas, internalIt, ecommerce];
export const findPack = (id: string | undefined): Pack => PACKS.find((p) => p.id === id) ?? DEFAULT_PACK;
/** A ticket keeps its type when the organisation changes to another pack. */
export const typeLabel = (key: string): string => PACKS.flatMap((p) => p.ticketTypes).find((t) => t.key === key)?.label ?? key;
