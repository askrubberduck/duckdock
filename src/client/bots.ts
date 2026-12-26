// The messenger bots as both frontends show them: each host's own, their health in words and what one lacks. How to make
// one is per messenger (botSetup).
import { useEffect } from 'react'

import { type MsgKey, t } from '../i18n/index.ts'
import { type Automation, type Bot, botOf, BOTS, type BotKind } from '../protocol.ts'
import { atText } from './automation-when.ts'
import { readHost, useDomainValue } from './scope.ts'
import { state } from './store.ts'
import type { Client } from './types.ts'

const MANIFEST = {
  display_information: { name: 'duckdock' },
  features: {
    app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false },
    bot_user: { display_name: 'duckdock', always_online: false },
  },
  oauth_config: { scopes: { bot: ['app_mentions:read', 'chat:write', 'im:history'] } },
  settings: {
    event_subscriptions: { bot_events: ['app_mention', 'message.im'] },
    interactivity: { is_enabled: true },
    socket_mode_enabled: true,
  },
}
type Token<K extends BotKind> = (typeof BOTS)[K]['tokens'][number]
type TokenField = { label: MsgKey; hint?: string }
type Setup<T extends string> = {
  url: string // where the human makes the app
  make: MsgKey
  makeNote: MsgKey
  open: MsgKey
  tokens: Record<T, TokenField>
  // What the human does before they can write to the bot, with its tokens given. sends: that gives the bot the code too.
  meet?: { label: MsgKey; note: MsgKey; sends?: true; url: (b: Bot, code: string) => string }
}
// To see channels, write and read there, open threads and write in them.
const DISCORD_CAN = 2n ** 10n + 2n ** 11n + 2n ** 16n + 2n ** 35n + 2n ** 38n
const BOT_SETUP: { [K in BotKind]: Setup<Token<K>> } = {
  slack: {
    url: `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(MANIFEST))}`,
    make: 'bots.slack.make',
    makeNote: 'bots.slack.makeNote',
    open: 'bots.slack.open',
    tokens: {
      SLACK_BOT_TOKEN: { label: 'bots.slack.botToken', hint: 'xoxb-' },
      SLACK_APP_TOKEN: { label: 'bots.slack.appToken', hint: 'xapp-' },
    },
  },
  discord: {
    url: 'https://discord.com/developers/applications?new_application=true',
    make: 'bots.discord.make',
    makeNote: 'bots.discord.makeNote',
    open: 'bots.discord.open',
    tokens: { DISCORD_BOT_TOKEN: { label: 'bots.discord.botToken' } },
    meet: {
      label: 'bots.discord.meet',
      note: 'bots.discord.meetNote',
      url: ({ id }) => `https://discord.com/oauth2/authorize?client_id=${id}&scope=bot&permissions=${DISCORD_CAN}`,
    },
  },
  telegram: {
    url: 'https://t.me/BotFather?text=%2Fnewbot',
    make: 'bots.telegram.make',
    makeNote: 'bots.telegram.makeNote',
    open: 'bots.telegram.open',
    tokens: { TELEGRAM_BOT_TOKEN: { label: 'bots.telegram.botToken' } },
    meet: {
      label: 'bots.telegram.meet',
      note: 'bots.telegram.meetNote',
      sends: true,
      url: ({ name }, code) => `https://t.me/${name}?start=${code}`,
    },
  },
}
export const botSetup = (kind: BotKind): Setup<string> => BOT_SETUP[kind]

// Each connected host's bots. A host that has not answered has no entry.
export type HostBots = Record<string, readonly Bot[] | undefined>
export function useBots({ call, on }: Pick<Client, 'call' | 'on'>, active: boolean): HostBots {
  const live = state.hosts.filter((h) => h.connected).map((h) => h.name)
  useEffect(() => {
    if (!active) return
    const read = (h: string) => void readHost(call, h, 'bots').catch(() => {}) // the failure stays with the read
    live.forEach(read)
    return on((u) => void (u.type === 'bots' && read(u.host)))
  }, [active, live.join()])
  return useDomainValue('hosts', (st) =>
    Object.fromEntries(state.hosts.map((h) => [h.name, st.by[h.name]?.reads.bots?.v?.bots])),
  )
}

// The first messenger that has a bot of the human's: what a new automation begins with.
export const hasBot = (bots: HostBots) => Object.values(bots).find((b) => b?.length)?.[0]!.kind

// What a bot lacks to work: itself, new tokens or the human's account.
export type BotLack = 'none' | 'refused' | 'link'
export const botLack = (b: Bot | undefined): BotLack | undefined =>
  !b ? 'none' : b.health === 'refused' ? 'refused' : b.account ? undefined : 'link'
export const lackText = (k: BotLack, kind: BotKind) => t(`bots.lack.${k}`, { name: BOTS[kind].name })
export const lackAct = (k: BotLack) => t(`bots.act.${k}`)
export const healthText = (b: Bot) =>
  b.health === 'live'
    ? t('bots.live')
    : b.health === 'down'
      ? t('bots.down', { at: atText(b.since) })
      : t('bots.refused', { name: BOTS[b.kind].name })

// An automation's bot on its host. null: its source is no bot, or the host has not answered.
export type AutoBot = { kind: BotKind; host: string; bot?: Bot; lack?: BotLack }
export function autoBot(a: Pick<Automation, 'sources'>, host: string | undefined, bots: HostBots): AutoBot | null {
  const kind = botOf(a)?.bot,
    has = host ? bots[host] : undefined
  if (!kind || !host || !has) return null
  const bot = has.find((b) => b.kind === kind)
  return { kind, host, bot, lack: botLack(bot) }
}
