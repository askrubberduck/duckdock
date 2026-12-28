// The helpers of the hosts, as the app and the TUI show them: the list read, a helper's form and words, and its acts.
import { useEffect, useState } from 'react'

import { t, tn } from '../i18n/index.ts'
import { asHelperId } from '../ids.ts'
import type {
  AgentId,
  Automation,
  Bot,
  ForemanKind,
  Helper,
  HelperId,
  KitHelper,
  NoteOwner,
  PermissionMode,
  ProjectId,
  Result,
  Session,
} from '../protocol.ts'
import { actsAs, BOTS, worksIn } from '../protocol.ts'
import type { AutoRow } from './automations.ts'
import { agentName, dayText } from './look.ts'
import { modelLabel, type Slot, slotOf } from './models.ts'
import { labOn, peekModels, readHost, useDomainValue } from './scope.ts'
import { lastActive, state } from './store.ts'
import type { Client } from './types.ts'

// today: dollars that its chats cost since midnight. kit: the kit's file that it is from, as it is now.
// bots: the chats that are a helper's talk in a messenger. mail: the messengers of its host, for a page (on).
export type HelperRow = {
  host: string
  x: Helper
  today: number
  kit?: KitHelper
  bots: Result<'helper.list'>['bots']
  mail: readonly Bot[]
}
export type Offer = { host: string; k: KitHelper } // a kit's helper that the human has not enabled
const isFrom = (x: Helper, k: KitHelper) => x.from?.kit === k.kit && x.from.file === k.file
export const helperOwner = (id: HelperId): NoteOwner => ({ kind: 'helper', id })

// Every host's, read when it connects and after each act here; a host that is down keeps its last list. hosts: where
// one can be made (an older host has no helpers).
export function useHelpers(call: Client['call'], active = true, on?: Client['on']) {
  const live = state.hosts.filter((h) => h.connected).map((h) => h.name)
  // at midnight its dollars of the day are whole again
  const [day, setDay] = useState(() => new Date().toDateString())
  useEffect(() => {
    if (!active) return
    const i = setInterval(() => setDay(new Date().toDateString()), 60_000)
    return () => clearInterval(i)
  }, [active])
  useEffect(() => {
    if (active) for (const h of live) readHelpers(call, h)
  }, [active, live.join(), day])
  // a kit placed or gone there: what it offers
  useEffect(
    () => (active && on ? on((u) => void (u.type === 'kits' && !u.library && readHelpers(call, u.host))) : undefined),
    [active, on],
  )
  useEffect(() => {
    if (!active || !on) return
    const read = (h: string) => void readHost(call, h, 'bots').catch(() => {}) // the failure stays with the read
    live.forEach(read)
    return on((u) => void (u.type === 'bots' && read(u.host)))
  }, [active, live.join(), on])
  const mail = useDomainValue('hosts', (s) =>
    Object.fromEntries(state.hosts.map((h) => [h.name, s.by[h.name]?.reads.bots?.v?.bots])),
  )
  const by = useDomainValue('hosts', (s) =>
    Object.fromEntries(state.hosts.map((h) => [h.name, s.by[h.name]?.reads.helpers])),
  )
  return {
    rows: state.hosts
      .flatMap(({ name: host }) => {
        const v = by[host]?.v
        return (v?.helpers ?? []).map((x): HelperRow => ({
          ...{ host, x, today: v!.today[x.id] ?? 0 },
          kit: v!.kits.find((k) => isFrom(x, k)),
          bots: v!.bots,
          mail: mail[host] ?? [],
        }))
      })
      .toSorted((a, b) => a.x.name.localeCompare(b.x.name)),
    offers: live.flatMap((host): Offer[] => {
      const v = by[host]?.v
      return (v?.kits ?? []).flatMap((k) => (v!.helpers.some((x) => isFrom(x, k)) ? [] : [{ host, k }]))
    }),
    loading: live.some((h) => !by[h]?.v && !by[h]?.err),
    off: state.hosts.filter((h) => !h.connected).map((h) => h.name),
    hosts: live.filter((h) => by[h]?.v),
  }
}
export type Helpers = ReturnType<typeof useHelpers>
const readHelpers = (call: Client['call'], host: string) => void readHost(call, host, 'helpers').catch(() => {}) // the failure stays with the read
export const putHelper = (call: Client['call'], host: string, helper: Helper) =>
  call(host, 'helper.put', { helper }).finally(() => readHelpers(call, host))
export const dropHelper = (call: Client['call'], host: string, id: HelperId) =>
  call(host, 'helper.remove', { id }).finally(() => readHelpers(call, host))

export const helperAt = (rows: readonly HelperRow[], host: string | undefined, id: HelperId | undefined) =>
  id && rows.find((r) => r.host === host && r.x.id === id)
// The kit has another instruction than the one that the human took: the helper works by the former till they take it.
export const renewed = ({ x, kit }: HelperRow) => (kit && kit.sha !== x.from?.sha ? kit : undefined)
const fromOf = ({ kit, file, sha }: KitHelper) => ({ kit, file, sha })
export const takeNew = (x: Helper, k: KitHelper): Helper => ({ ...x, prompt: k.prompt, from: fromOf(k) })
const kitName = (k: Pick<KitHelper, 'kit' | 'title'>) => k.title ?? k.kit
export const offerTask = ({ k }: Offer) => t('helper.kit', { kit: kitName(k) })
export const offerLine = ({ host, k }: Offer) =>
  [t('helper.kitNote', { kit: kitName(k) }), state.hosts.length > 1 && `${t('helper.host', { host })}.`]
    .filter(Boolean)
    .join(' ')
export const spent = ({ x, today }: HelperRow) => x.maxUsd !== undefined && today >= x.maxUsd
export const projectsOf = ({ host, x }: { host: string; x: Pick<Helper, 'projects'> }) =>
  (state.hosts.find((h) => h.name === host)?.projects ?? []).filter((p) => !p.auto && worksIn(x, p.id))
// Its chats, the last active first, and the automations that work in its name.
export const chatsOf = ({ host, x }: HelperRow): Session[] =>
  (state.hosts.find((h) => h.name === host)?.sessions ?? [])
    .filter((s) => s.helper === x.id && !s.archivedAt)
    .toSorted((a, b) => lastActive(host, b) - lastActive(host, a))
// Where a chat of its is and when it was last active.
export const chatEnd = (r: HelperRow, s: Session) => {
  const bot = r.bots[s.id]
  return [
    bot && BOTS[bot].name,
    projectsOf(r).find((p) => p.id === s.workspace.projectId)?.name,
    dayText(lastActive(r.host, s)),
  ]
    .filter(Boolean)
    .join(' · ')
}
// It works in the name of a bot, and the bots are off in the Labs.
export const asleep = (a: Automation) => !!actsAs(a) && !labOn('bots')
export const autosOf = (autos: readonly AutoRow[] | null, id: HelperId) =>
  (autos ?? []).filter(({ a }) => actsAs(a) === id)

// What it may advise the foreman on, in the words of the foreman's levels. A broken step and a twin are not asked about:
// hostd's own facts settle them.
export const ADVICE_KINDS = ['review', 'question', 'gate', 'dispute', 'hold'] as const satisfies readonly ForemanKind[]
export const kindName = (k: (typeof ADVICE_KINDS)[number]) => t(k === 'gate' ? 'helper.asksGate' : `foreman.kind.${k}`)
export const advises = (agent: AgentId) => agent === 'claude' // the foreman's one-shot calls are claude's
export const asks = (x: Pick<Helper, 'kinds'>) =>
  labOn('factory') ? ADVICE_KINDS.filter((k) => x.kinds?.includes(k)).map(kindName) : []

const usd = (n: number) => `$${n.toFixed(2).replace(/\.00$/, '')}`
// Its words: what it does in one line; under its name, where and with what it works and what it cost.
export const helperTask = (x: Pick<Helper, 'prompt' | 'kinds'>) => {
  const n = asks(x).length
  return n ? tn('helper.asksShort', n) : x.prompt.trim().split('\n')[0]!
}
export const helperEnd = (r: HelperRow) => {
  const n = chatsOf(r).length
  return spent(r) ? t('helper.spentShort') : n ? tn('helper.chats', n) : asks(r.x).length && r.today ? usd(r.today) : ''
}
// The messengers that it answers in.
export const mailOf = (r: HelperRow) => r.mail.filter((b) => b.helper === r.x.id)
export const mailNames = (r: HelperRow) =>
  mailOf(r)
    .map((b) => BOTS[b.kind].name)
    .join(', ')
export function helperLine(r: HelperRow) {
  const { x, host, today } = r,
    slot = slotOf(x)
  return [
    x.from && t('helper.fromKit', { kit: kitName(r.kit ?? x.from) }),
    x.projects
      ? !!x.projects.length
        && t('helper.projects', {
          names: projectsOf(r)
            .map((p) => p.name)
            .join(', '),
        })
      : t('helper.everywhere'),
    state.hosts.length > 1 && t('helper.host', { host }),
    slot.model ? modelLabel(slot, peekModels(host, x.agent)?.models) : agentName(x.agent),
    t(`helper.perm.${x.permission}`),
    x.maxUsd !== undefined
      ? t('helper.today', { usd: usd(today), max: usd(x.maxUsd) })
      : today > 0 && t('helper.todayFree', { usd: usd(today) }),
  ]
    .filter((s) => typeof s === 'string')
    .map((s) => `${s}.`)
    .join(' ')
}
export const spentText = (r: HelperRow) =>
  t(asks(r.x).length ? 'helper.spentAsk' : 'helper.spent', { max: usd(r.x.maxUsd ?? 0) })
export const removeText = (r: HelperRow, autos: readonly AutoRow[] | null) => {
  const names = autosOf(autos, r.x.id).map(({ a }) => a.name)
  return [
    t('helper.removeAsk', { name: r.x.name }),
    ...(names.length ? [tn('helper.removeAutos', names.length, { names: names.join(', ') })] : []),
    ...(mailOf(r).length ? [t('helper.removeMail', { names: mailNames(r) })] : []),
    t('helper.removeBack'),
  ].join(' ')
}

// The form. projects null: every project of the host.
export type HelperForm = {
  id: HelperId
  host: string
  name: string
  prompt: string
  projects: ProjectId[] | null
  slot: Slot
  permission: PermissionMode
  max: string // dollars a day as typed; '': no limit
  kinds: ForemanKind[] // what it advises the foreman on
  from?: Helper['from']
}
export const HELPER_TEMPLATES = ['editor', 'security', 'product'] as const
export const blankHelper = (host: string, slot: Slot, tpl?: (typeof HELPER_TEMPLATES)[number]): HelperForm => ({
  id: asHelperId(crypto.randomUUID()),
  host,
  name: tpl ? t(`helper.tpl.${tpl}`) : '',
  prompt: tpl ? t(`helper.tpl.${tpl}.text`) : '',
  projects: null,
  slot,
  permission: 'ask',
  max: '',
  kinds: [],
})
export const offerForm = ({ host, k }: Offer, slot: Slot): HelperForm => ({
  ...blankHelper(host, slot),
  ...{ name: k.name, prompt: k.prompt, from: fromOf(k) },
})
export const helperForm = ({ host, x }: Pick<HelperRow, 'host' | 'x'>): HelperForm => ({
  ...{ id: x.id, host, name: x.name, prompt: x.prompt, permission: x.permission },
  projects: x.projects ?? null,
  slot: slotOf(x),
  max: x.maxUsd === undefined ? '' : String(x.maxUsd),
  kinds: x.kinds ?? [],
  from: x.from,
})
// What keeps the form from being saved, in words; none: nothing does.
export const helperLack = (f: HelperForm) =>
  !f.name.trim()
    ? t('auto.f.lacks', { what: t('helper.f.name') })
    : !f.prompt.trim()
      ? t('auto.f.lacks', { what: t('helper.what') })
      : f.projects?.length === 0
        ? t('helper.nowhere')
        : t('helper.f.maxBad')
const maxOf = (f: Pick<HelperForm, 'max'>) => f.max.trim().replace(',', '.')
export const badMax = (f: Pick<HelperForm, 'max'>) => !!maxOf(f) && !(Number(maxOf(f)) > 0)
// The helper that the form makes; null: something is missing, or the limit is no sum.
export function helperFrom(f: HelperForm): Helper | null {
  const name = f.name.trim(),
    prompt = f.prompt.trim(),
    max = maxOf(f)
  if (!name || !prompt || f.projects?.length === 0 || badMax(f)) return null
  const { agent, model, effort, fast } = f.slot
  return {
    ...{ id: f.id, name, prompt, agent, permission: f.permission },
    ...(f.projects && { projects: f.projects }),
    ...(model && { model }),
    ...(effort && { effort }),
    ...(fast && { fast }),
    ...(max && { maxUsd: Number(max) }),
    ...(f.kinds.length && advises(agent) && { kinds: f.kinds }),
    ...(f.from && { from: f.from }),
  }
}
// hostd refuses a second one of a name: the form says it beside the field.
export const nameTaken = (rows: readonly HelperRow[], f: HelperForm) =>
  rows.some((r) => r.host === f.host && r.x.id !== f.id && r.x.name.toLowerCase() === f.name.trim().toLowerCase())
