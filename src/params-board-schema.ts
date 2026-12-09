// hostd's RPC params of the board domain (params-schema.ts PARAMS).
import { z } from 'zod'

import {
  P,
  askOptions,
  channelId,
  channelName,
  chars,
  epoch,
  hubName,
  posInt,
  project,
  relayChat,
  relayPost,
  rid,
  session,
  ticketKey,
  token,
  ws,
} from './params-base-schema.ts'
import { MAX_MESSAGE, type Method } from './protocol.ts'
import { bool, str, typed } from './settings-schema.ts'

export const BOARD_PARAMS = {
  'board.relay': P({
    hub: hubName,
    epoch,
    origin: chars(1, 500),
    host: hubName,
    post: relayPost,
    chat: relayChat.optional(),
  }),
  'board.post': P({
    ...rid,
    ...token,
    text: chars(1, MAX_MESSAGE),
    parent: str.optional(),
    options: askOptions
      .describe('Choices for the reply, if it is one of a few; a pick replies with its label')
      .optional(),
    channel: chars(1, 40).describe('A channel of yours, by name: the post reaches its members alone').optional(),
  }),
  'board.say': P({
    ...rid,
    ...project,
    text: chars(1, MAX_MESSAGE),
    parent: str.optional(),
    channel: channelId.optional(),
  }),
  'channel.create': P({
    ...rid,
    ...token,
    name: channelName.describe('Letters, digits and -, up to 40: its name for feed_post channel'),
    purpose: chars(0, 300).describe('What the channel is for, one line, up to 300 characters'),
    members: z
      .array(chars(1, 60), { error: 'a list of chat names or ids, or "human"' })
      .max(20)
      .describe('The chats to call in, by @name or id without the @, and "human" to call the human'),
  }),
  'channel.invite': P({
    ...token,
    channel: chars(1, 40).describe("The channel's name"),
    who: chars(1, 60).describe('A chat by name or id, or "human"'),
  }),
  'channel.leave': P({ ...token, channel: chars(1, 40).describe("The channel's name") }),
  'channel.list': P(project),
  'channel.join': P({ ...project, channel: channelId }),
  'channel.close': P({ ...project, channel: channelId }),
  'board.read': P({
    ...token,
    since: typed(z.int, 'a non-negative integer', (v) => v >= 0).optional(),
    ticket: ticketKey.optional(),
    mentions: bool.optional(),
  }),
  'board.list': P({ ...project, before: posInt.optional() }),
  'board.remote': P(project),
  'board.hide': P({ id: str, hidden: bool }),
  'board.mute': P({ ...session, muted: bool }),
  'board.off': P({ ...session, off: bool }),
  'board.workspaceOff': P({ ...ws, off: bool }),
  'board.seen': P(project),
} satisfies Partial<Record<Method, z.ZodType>>
