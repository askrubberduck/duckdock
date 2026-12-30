// Files the client reads: the loadout in prefs.json (and serve's loadout.set), a login browser's Preferences.
// Not for the app bundle (zod): the app imports the types alone.
import { z } from 'zod'

import { MAX_SLOTS } from '../client/agents/models.ts'
import { type AgentId, AGENTS, isAgentId } from '../protocol/base.ts'
import { agentConfig, rule } from './settings.ts'

// The shape of an AgentConfig, its model said ('': an agent over ACP that lists none runs its own); unknown keys
// dropped, not refused (another client's prefs.json).
const slot = z.object({
  ...agentConfig.shape,
  agent: rule<AgentId>(AGENTS.join(', '), isAgentId),
  model: z.string(),
})
export type Slot = z.infer<typeof slot>
export const loadout = z.array(slot).max(MAX_SLOTS)
export const clipboardFiles = z.object({
  names: z.array(z.string().min(1)).min(1),
  change: z.number().int().optional(),
})
export type ClipboardFiles = z.infer<typeof clipboardFiles>
export const clipboardPaths = z.object({ paths: z.array(z.string()), change: z.number().int() })
// Only net, which browserProfile writes; the rest passes as the browser left it.
export const browserPrefs = z.looseObject({ net: z.looseObject({}).catch({}) })
// `tailscale status --json`, the one field Prepare server reads: this node's MagicDNS name (a trailing dot).
export const tailscaleStatus = z.object({ Self: z.object({ DNSName: z.string() }).optional() })
