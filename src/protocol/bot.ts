// The messengers of a host: at most one account of each, which speaks for one of the human's bots (helper.ts). Free of
// zod and node imports: the app bundles it.
import type { HelperId } from './helper.ts'

export const BOT_KINDS = ['slack', 'discord', 'telegram'] as const
export type BotKind = (typeof BOT_KINDS)[number]
// tokens: what bot.connect takes, by the names that bots.json keeps them under.
export const BOTS = {
  slack: { name: 'Slack', tokens: ['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN'] },
  discord: { name: 'Discord', tokens: ['DISCORD_BOT_TOKEN'] },
  telegram: { name: 'Telegram', tokens: ['TELEGRAM_BOT_TOKEN'] },
} as const satisfies Record<BotKind, { name: string; tokens: readonly string[] }>

// refused: the messenger takes its tokens no more; only new ones help.
export type BotHealth = 'live' | 'down' | 'refused'
export type Bot = {
  kind: BotKind
  id: string // the messenger's
  name: string // as the messenger shows it
  space?: string // its workspace or server
  account?: string // the id of the human's account, the only one that it hears; none: not linked yet
  health: BotHealth
  since: number // when health became so
  why?: string // of a health that is not live; redacted
  unsent?: number // messages of the last week that the messenger did not take; none: absent
  helper?: HelperId // the bot that answers there; none: of a client before 0.16.0 that has not named it yet
  approve?: boolean // the human may answer the agent's asks there
  foreman?: boolean // the factory's questions come there; only with approve
}
