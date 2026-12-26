import { discordBot } from './bot-discord.ts'
import type { BotPort } from './bot-port.ts'
import { slackBot } from './bot-slack.ts'
import { telegramBot } from './bot-telegram.ts'
import type { BotKind } from './protocol/bot.ts'

export const BOT_PORTS: Record<BotKind, (tokens: Record<string, string>) => BotPort> = {
  slack: (t) => slackBot(t.SLACK_BOT_TOKEN!, t.SLACK_APP_TOKEN!),
  discord: (t) => discordBot(t.DISCORD_BOT_TOKEN!),
  telegram: (t) => telegramBot(t.TELEGRAM_BOT_TOKEN!),
}
