// The messengers behind one port (port.ts), one module each. hostd/bots runs the bots over it.
import type { BotKind } from '../protocol/bot.ts'
import { discordBot } from './discord.ts'
import type { BotPort } from './port.ts'
import { slackBot } from './slack.ts'
import { telegramBot } from './telegram.ts'

export const BOT_PORTS: Record<BotKind, (tokens: Record<string, string>) => BotPort> = {
  slack: (t) => slackBot(t.SLACK_BOT_TOKEN!, t.SLACK_APP_TOKEN!),
  discord: (t) => discordBot(t.DISCORD_BOT_TOKEN!),
  telegram: (t) => telegramBot(t.TELEGRAM_BOT_TOKEN!),
}
