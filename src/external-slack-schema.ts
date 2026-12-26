import { z } from 'zod'

import { list, obj } from './external-schema.ts'
import { bool as b, str as s } from './settings-schema.ts'

// Slack's Web API and Socket Mode. ok false: error says why.
export const slackError = obj({ ok: b, error: s.nullish() })
export const slackAny = obj({})
export const slackWho = obj({ user_id: s, user: s, team: s.nullish() })
export const slackOpen = obj({ url: s })
export const slackSent = obj({ ts: s })
const message = obj({
  type: s.nullish(),
  subtype: s.nullish(),
  user: s.nullish(),
  bot_id: s.nullish(),
  text: s.nullish(),
  ts: s.nullish(),
  thread_ts: s.nullish(),
  channel: s.nullish(),
  channel_type: s.nullish(),
  files: z.array(z.unknown()).nullish(),
})
export type SlackMessage = z.infer<typeof message>
export const slackMessages = obj({
  messages: list(message),
  response_metadata: obj({ next_cursor: s.nullish() }).nullish(),
})
// A line of the socket: hello, disconnect, or an envelope that waits for its receipt.
export const slackLine = obj({
  type: s,
  reason: s.nullish(),
  envelope_id: s.nullish(),
  payload: z.unknown().optional(),
})
export const slackEvent = obj({ event: message })
export const slackPress = obj({
  type: z.literal('block_actions'),
  user: obj({ id: s }),
  container: obj({ channel_id: s, message_ts: s, thread_ts: s.nullish() }),
  actions: list(obj({ value: s.nullish(), action_ts: s.nullish() })),
})
