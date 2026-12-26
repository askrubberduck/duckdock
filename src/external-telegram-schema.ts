import { z } from 'zod'

import { list, n, obj } from './external-schema.ts'
import { bool as b, str as s } from './settings-schema.ts'

// Telegram's Bot API. ok false: description says why.
export const telegramSaid = obj({
  ok: b,
  result: z.unknown().optional(),
  description: s.nullish(),
  parameters: obj({ retry_after: n.nullish() }).nullish(),
})
export const telegramAny = z.unknown()
export const telegramMe = obj({ id: n, username: s })
export const telegramSent = obj({ message_id: n })
const chat = obj({ id: n, type: s })
const user = obj({ id: n, is_bot: b })
const some = z.unknown().optional()
export const telegramMessage = obj({
  message_id: n,
  message_thread_id: n.nullish(),
  is_topic_message: b.nullish(),
  date: n, // seconds
  chat,
  from: user.nullish(),
  forward_origin: some,
  reply_to_message: obj({ message_id: n }).nullish(),
  text: s.nullish(),
  caption: s.nullish(),
  photo: some,
  document: some,
  audio: some,
  video: some,
  voice: some,
  video_note: some,
  rich_message: some,
})
export const telegramUpdates = list(
  obj({ update_id: n, message: some, callback_query: some }), // each parsed by itself: one that is odd stops no other
)
export const telegramPress = obj({
  id: s,
  from: user,
  message: obj({ message_id: n, chat }),
  data: s,
})
