// Files the client reads: the loadout in prefs.json (and serve's loadout.set), a login browser's Preferences.
// Not for the app bundle (zod): the app imports the types alone.
import { z } from "zod";
import { MAX_SLOTS } from "./client/models.ts";
import { AGENTS } from "./protocol.ts";

const slot = z.object({
  agent: z.enum(AGENTS),
  model: z.string().min(1),
  effort: z.string().optional(),
  fast: z.boolean().optional(),
});
export type Slot = z.infer<typeof slot>;
export const loadout = z.array(slot).max(MAX_SLOTS);
// Only net, which browserProfile writes; the rest passes as the browser left it.
export const browserPrefs = z.looseObject({ net: z.looseObject({}).catch({}) });
