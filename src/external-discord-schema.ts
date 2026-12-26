import { z } from 'zod'

import { list, n, obj } from './external-schema.ts'
import { bool as b, str as s } from './settings-schema.ts'

// Discord's REST API and Gateway.
export const discordError = obj({ code: n.nullish(), message: s.nullish(), retry_after: n.nullish() })
export const discordAny = z.unknown()
export const discordMe = obj({ id: s, username: s })
export const discordGateway = obj({ url: s, session_start_limit: obj({ remaining: n }) })
export const discordSent = obj({ id: s })
const user = obj({ id: s, bot: b.nullish() })
export const discordMessage = obj({
  id: s,
  type: n,
  channel_id: s,
  channel_type: n.nullish(),
  guild_id: s.nullish(),
  webhook_id: s.nullish(),
  author: user,
  content: s,
  mentions: list(obj({ id: s })),
  attachments: z.array(z.unknown()),
  message_reference: obj({ type: n.nullish(), message_id: s.nullish() }).nullish(), // type 1: a forward
})
export type DiscordMessage = z.infer<typeof discordMessage>
export const discordMessages = list(discordMessage)
// A line of the Gateway. t, s: an event's name and its number.
export const discordLine = obj({ op: n, t: s.nullish(), s: n.nullish(), d: z.unknown().optional() })
export const discordHello = obj({ heartbeat_interval: n })
export const discordReady = obj({ session_id: s, resume_gateway_url: s, user: obj({ id: s }) })
export const discordPress = obj({
  id: s,
  type: z.literal(3),
  token: s,
  channel_id: s,
  guild_id: s.nullish(),
  user: user.nullish(), // in a direct channel
  member: obj({ user }).nullish(), // on a server
  message: obj({ id: s }),
  data: obj({ custom_id: s }),
})
