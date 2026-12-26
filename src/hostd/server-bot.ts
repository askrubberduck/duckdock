import type { Params, Result } from '../protocol.ts'
import type { BotMail } from './bot-mail.ts'
import type { BotTalk } from './bot-talk.ts'

export const botHandlers = ({ mail, talk }: { mail: BotMail; talk: BotTalk }) => ({
  'bot.list': (): Result<'bot.list'> => ({ bots: mail.list() }),
  async 'bot.connect'({ kind, tokens, lang }: Params<'bot.connect'>): Promise<Result<'bot.connect'>> {
    const bot = await mail.connect(kind, tokens, lang)
    talk.start() // what waited for new tokens
    return bot
  },
  'bot.link': ({ kind }: Params<'bot.link'>): Result<'bot.link'> => mail.link(kind),
  'bot.remove': ({ kind }: Params<'bot.remove'>): Result<'bot.remove'> => (talk.drop(kind), mail.remove(kind)),
})
