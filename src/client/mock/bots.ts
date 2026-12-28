// The mock's messenger bots, by hostd's rules (hostd/bot-mail.ts). The human's code comes by itself after a moment.
import { type Bot, BOTS, HostError } from '../../protocol.ts'
import { EDITOR } from './helpers.ts'
import type { Deps, Handlers } from './index.ts'

// The running app's: Telegram answers for the Editor.
export const seedBots = (): Record<string, Bot[]> => ({
  local: [
    {
      ...{ kind: 'telegram', id: '1', name: 'duck_bot', account: '1204', health: 'live', since: 0 },
      ...{ helper: EDITOR, approve: true, foreman: true },
    },
  ],
})
export function createBots({ emit }: Deps, seed: Record<string, Bot[]> = {}) {
  const hosts = new Map(Object.entries(seed).map(([h, bots]) => [h, new Map(bots.map((b) => [b.kind, b]))]))
  const of = (host: string) => hosts.get(host) ?? hosts.set(host, new Map()).get(host)!
  const changed = (host: string) => emit({ type: 'bots', host })
  return {
    'bot.list': (host) => ({ bots: structuredClone([...of(host).values()]) }),
    'bot.connect': (host, { kind, tokens, helper }) => {
      const { name, tokens: names } = BOTS[kind]
      if (names.some((n) => !tokens[n]?.trim())) throw new HostError('refused', `${name} needs ${names.join(', ')}`)
      if (Object.values(tokens).some((x) => x.includes('bad'))) throw new Error(`${kind}: auth.test: invalid_auth`)
      const bot: Bot = {
        ...{ approve: true, foreman: true },
        ...of(host).get(kind),
        ...(helper && { helper }),
        kind,
        id: '1',
        name: 'quack',
        space: 'Pond',
        health: 'live',
        since: Date.now(),
      }
      of(host).set(kind, bot)
      changed(host)
      return structuredClone(bot)
    },
    'bot.set': (host, { kind, approve, foreman }) => {
      const bot = of(host).get(kind)
      if (!bot) throw new HostError('absent', `no ${BOTS[kind].name} bot on this host`)
      Object.assign(bot, { approve, foreman })
      changed(host)
      return structuredClone(bot)
    },
    'bot.link': (host, { kind }) => {
      const bot = of(host).get(kind)
      if (!bot) throw new HostError('absent', `no ${BOTS[kind].name} bot on this host`)
      setTimeout(() => {
        if (of(host).get(kind) !== bot) return
        bot.account = 'U024BE7LH'
        changed(host)
      }, 4000)
      return { code: '482913', until: Date.now() + 10 * 60_000 }
    },
    'bot.remove': (host, { kind }) => {
      of(host).delete(kind)
      changed(host)
      return {}
    },
  } satisfies Partial<Handlers>
}
