import { type BotKind, BOTS, type Helper, HostError, type Params, type Result } from '../protocol.ts'
import type { BotMail } from './bot-mail.ts'
import type { BotTalk } from './bot-talk.ts'

export function botHandlers({ mail, talk, helpers }: { mail: BotMail; talk: BotTalk; helpers: () => Helper[] }) {
  const remove = (kind: BotKind) => (talk.drop(kind), mail.remove(kind))
  const handlers = {
    'bot.list': (): Result<'bot.list'> => ({ bots: mail.list() }),
    async 'bot.connect'({ kind, tokens, lang, helper }: Params<'bot.connect'>): Promise<Result<'bot.connect'>> {
      const was = mail.list().find((b) => b.kind === kind),
        { name } = BOTS[kind],
        rival = helper && was?.helper !== helper && helpers().find((x) => x.id === was?.helper)
      if (helper && !helpers().some((x) => x.id === helper))
        throw new HostError('absent', `no bot ${helper} on this host`)
      if (rival) throw new HostError('refused', `${name} is connected to ${rival.name}: disconnect it there first`)
      const bot = await mail.connect(kind, tokens, lang)
      // another account, or a removed bot's messenger: the dialogs and what they ask were of the last one
      if ((was?.account && !bot.account) || (helper && was?.helper && was.helper !== helper)) talk.drop(kind)
      talk.start() // what waited for new tokens
      if (!helper || bot.helper === helper) return bot
      // another account of the same bot: the switches stay as the human left them
      const { approve = true, foreman = true } = was?.helper === helper ? was : {}
      return mail.set(kind, { helper, approve, foreman })
    },
    'bot.set': ({ kind, approve, foreman }: Params<'bot.set'>): Result<'bot.set'> =>
      mail.set(kind, { approve, foreman }),
    'bot.link': ({ kind }: Params<'bot.link'>): Result<'bot.link'> => mail.link(kind),
    'bot.remove': ({ kind }: Params<'bot.remove'>): Result<'bot.remove'> => remove(kind),
  }
  return {
    handlers,
    // The tokens go a while after their bot: the human may bring it back till then.
    sweep() {
      for (const { kind, helper } of mail.list()) if (helper && !helpers().some((x) => x.id === helper)) remove(kind)
    },
  }
}
