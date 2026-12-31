import { type BotKind, HostError, type Params, type Result } from '../../protocol.ts'
import type { BotMail } from '../bots/mail.ts'
import type { BotTalk } from '../bots/talk.ts'

export function botHandlers({
  mail,
  talk,
  known,
}: {
  mail: BotMail
  talk: BotTalk
  known: (id: NonNullable<Params<'bot.connect'>['helper']>) => boolean
}) {
  return {
    'bot.list': (): Result<'bot.list'> => ({ bots: mail.list() }),
    async 'bot.connect'({ kind, tokens, lang, helper }: Params<'bot.connect'>): Promise<Result<'bot.connect'>> {
      if (helper && !known(helper)) throw new HostError('absent', `no helper ${helper} on this host`)
      const was = mail.list().find((b) => b.kind === kind),
        bot = await mail.connect(kind, tokens, lang)
      if (was?.account && !bot.account) talk.drop(kind) // another account: what was said was to the last one
      talk.start() // what waited for new tokens
      // the switches stay as the human left them
      return mail.set(kind, { approve: was?.approve ?? true, foreman: was?.foreman ?? true, ...(helper && { helper }) })
    },
    'bot.set': ({ kind, approve, foreman }: Params<'bot.set'>): Result<'bot.set'> =>
      mail.set(kind, { approve, foreman }),
    'bot.link': ({ kind }: Params<'bot.link'>): Result<'bot.link'> => mail.link(kind),
    'bot.remove': ({ kind }: { kind: BotKind }): Result<'bot.remove'> => (talk.drop(kind), mail.remove(kind)),
  }
}
