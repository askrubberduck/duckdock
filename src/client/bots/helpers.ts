// The bots of the hosts, as the app and the TUI show them: the list read, a bot's conversation, tasks and words, its
// form, and its acts.
import { useEffect, useState } from 'react'

import { locale, t, tn } from '../../i18n/index.ts'
import { Duration, startOfDay } from '../../lib/time.ts'
import type {
  Automation,
  Bot,
  Helper,
  HelperAsk,
  HelperDeed,
  HelperId,
  HelperMay,
  HelperOffer,
  HelperRules,
  HelperState,
  KitHelper,
  NoteOwner,
  PermissionMode,
  ProjectId,
  Session,
  SessionId,
  Wake,
} from '../../protocol.ts'
import {
  actsAs,
  askingPermission,
  BOTS,
  callsBots,
  defaultPermissionOf,
  hasJob,
  kindsFor,
  LOOK_MINUTES,
  mergesOf,
  goesOn,
  midTurn,
  NO_JOB,
  OWN_USD,
  permissionsOf,
  worksIn,
} from '../../protocol.ts'
import { asHelperId } from '../../protocol/ids.ts'
import { modelLabel, type Slot, slotOf, unavailable } from '../agents/models.ts'
import { scheduleText } from '../automations/when.ts'
import { foremanIn } from '../factory/foremen.ts'
import { othersFacts } from '../factory/line-talk.ts'
import { agentName } from '../look.ts'
import { labOn, peekModels, peekStatus, readHost, scope, useDomainValue } from '../scope.ts'
import { connectedHosts, lastActive, state } from '../store.ts'
import { clock, fmtTime } from '../time.ts'
import type { Client } from '../types.ts'

// today: dollars that its chats cost since midnight; unpriced: some of them had no price, counted at the top one. kit: the kit's file that it is from, as it is now. mail: the
// messengers of its host. state: none from a host before 0.17.0, whose bots have no conversation. talk: its
// conversation; tasks: the live ones, the oldest first.
export type HelperRow = {
  host: string
  up: boolean
  x: Helper
  today: number
  unpriced?: boolean
  kit?: KitHelper
  mail: readonly Bot[]
  state?: HelperState
  talk?: Session
  tasks: readonly Session[]
}
export type Offer = { host: string; k: KitHelper } // a kit's bot that the human has not enabled
const isFrom = (x: Helper, k: KitHelper) => x.from?.kit === k.kit && x.from.file === k.file
export const helperOwner = (id: HelperId): NoteOwner => ({ kind: 'helper', id })

// The bots of every host as last read; a host that is down keeps its last list.
export function botRows(by = scope.read('hosts').by): HelperRow[] {
  return state.hosts
    .flatMap(({ name: host, connected: up, sessions }) => {
      const v = by[host]?.reads.helpers?.v
      return (v?.helpers ?? []).map((x): HelperRow => {
        const own = v!.state?.[x.id],
          talk = own?.talk && sessions.find((s) => s.id === own.talk)
        return {
          ...{ host, up, x, today: v!.today[x.id] ?? 0, unpriced: v!.unpriced?.includes(x.id) },
          kit: v!.kits.find((k) => isFrom(x, k)),
          mail: by[host]?.reads.bots?.v?.bots ?? [],
          state: own,
          ...(talk && { talk }),
          tasks: talk ? sessions.filter((s) => s.parent === talk.id && !s.archivedAt) : [],
        }
      })
    })
    .toSorted((a, b) => a.x.name.localeCompare(b.x.name))
}
// Every host's, read when it connects and when a bot changes there. hosts: where one can be made (an older host has no
// conversations).
export function useHelpers(client: Pick<Client, 'call' | 'on'>, active = true) {
  const { call } = client,
    live = connectedHosts()
  // at midnight its dollars of the day are whole again
  const [day, setDay] = useState(() => new Date().toDateString())
  useEffect(() => {
    if (!active) return
    const i = setInterval(() => setDay(new Date().toDateString()), Duration.Minute)
    return () => clearInterval(i)
  }, [active])
  useEffect(() => {
    if (!active) return
    const read = (h: string) => (readHelpers(call, h), void readHost(call, h, 'bots').catch(() => {})) // the failure stays with the read
    live.forEach(read)
    // a kit placed or gone there changes what it offers
    return client.on(
      (u) => void ((u.type === 'bots' || (u.type === 'kits' && !u.library)) && active && 'host' in u && read(u.host)),
    )
  }, [active, live.join(), day])
  const by = useDomainValue('hosts', (s) => s.by)
  return {
    rows: active ? botRows(by) : [],
    offers: live.flatMap((host): Offer[] => {
      const v = by[host]?.reads.helpers?.v
      return active && v?.state ? v.kits.flatMap((k) => (v.helpers.some((x) => isFrom(x, k)) ? [] : [{ host, k }])) : []
    }),
    hosts: active ? live.filter((h) => by[h]?.reads.helpers?.v?.state) : [],
  }
}
export type Helpers = ReturnType<typeof useHelpers>
const readHelpers = (call: Client['call'], host: string) => void readHost(call, host, 'helpers').catch(() => {}) // the failure stays with the read
export const putHelper = (call: Client['call'], host: string, helper: Helper) => call(host, 'helper.put', { helper })
export const dropHelper = (call: Client['call'], host: string, id: HelperId) => call(host, 'helper.remove', { id })
// A new bot. One that the human has said nothing to yet is the new one of its host. o: a kit's, which has its job and
// begins by itself. Its rights are those of a new chat of the human, or the reviewer's where there is one.
export async function newHelper(call: Client['call'], host: string, slots: readonly Slot[], o?: Offer) {
  const rows = botRows().filter((r) => r.host === host),
    was = !o && rows.find((r) => blank(r))
  if (was) return was.x.id
  const can = (s: Slot) => !unavailable(s, host, peekStatus(host), peekModels(host, s.agent)),
    { agent, model, effort, fast } = slots.find(can) ?? { agent: 'claude' as const, model: '' }
  const base = o?.k.name ?? t('helper.new'),
    taken = new Set(rows.map((r) => r.x.name.toLowerCase()))
  const { app, host: own } = await readHost(call, host, 'settings')
  let name = base
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`
  const helper: Helper = {
    ...{ id: asHelperId(crypto.randomUUID()), name, agent, maxUsd: OWN_USD },
    permission: permissionsOf(app, own).reviewer ? 'auto' : defaultPermissionOf(app, own, agent, false),
    prompt: o?.k.prompt ?? NO_JOB,
    ...(model && { model }),
    ...(effort && { effort }),
    ...(fast && { fast }),
    ...(o && { from: fromOf(o.k) }),
  }
  await call(host, 'helper.new', { helper })
  await readHost(call, host, 'helpers')
  return helper.id
}

export const helperAt = (rows: readonly HelperRow[], host: string | undefined, id: HelperId | undefined) =>
  id && rows.find((r) => r.host === host && r.x.id === id)
// The kit has another instruction than the one that the human took: the helper works by the former till they take it.
export const renewed = ({ x, kit }: HelperRow) => (kit && kit.sha !== x.from?.sha ? kit : undefined)
const fromOf = ({ kit, file, sha }: KitHelper) => ({ kit, file, sha })
export const takeNew = (x: Helper, k: KitHelper): Helper => ({ ...x, prompt: k.prompt, from: fromOf(k) })
const kitName = (k: Pick<KitHelper, 'kit' | 'title'>) => k.title ?? k.kit
export const offerNote = ({ k }: Offer) => t('helper.kit', { kit: kitName(k) })
const spent = ({ x, today }: HelperRow) => x.maxUsd !== undefined && today >= x.maxUsd
export const projectsOf = ({ host, x }: { host: string; x: Pick<Helper, 'projects'> }) =>
  (state.hosts.find((h) => h.name === host)?.projects ?? []).filter((p) => !p.auto && worksIn(x, p.id))
// One that the human has said nothing to: the lists leave it out.
const blank = (r: HelperRow) => !hasJob(r.x) && !!r.state && !r.talk?.lastSeq
export const listed = (rows: readonly HelperRow[], open?: HelperId) => rows.filter((r) => r.x.id === open || !blank(r))

// What waits for the human in a bot's conversation: its tasks' asks, the oldest first, and the change it asks for.
export const taskAsks = (r: HelperRow) =>
  r.tasks.filter((s) => s.status === 'needs-approval' && (s.question || s.approval))
export const botNeeds = (r: HelperRow) => taskAsks(r).length + +!!r.state?.ask + +(r.talk?.status === 'needs-approval')
export const works = (s: Session) => midTurn(s.status) || goesOn(s)
// A bot's row in the sidebar: its dot and its end.
export const botDot = (r: HelperRow) =>
  !r.up ? '' : botNeeds(r) || spent(r) ? 'warn' : [r.talk, ...r.tasks].some((s) => s && works(s)) ? 'run' : ''
export const botEnd = (r: HelperRow) =>
  spent(r)
    ? t('helper.spentShort')
    : botDot(r) === 'run'
      ? t('helper.working')
      : r.talk?.lastSeq
        ? fmtTime(lastActive(r.host, r.talk))
        : ''
// Beside its name over the conversation.
export function botStatus(r: HelperRow) {
  const need = botNeeds(r),
    n = r.tasks.filter(works).length - taskAsks(r).length
  return [
    spent(r) && t('helper.spent', { max: usd(r.x.maxUsd!) }),
    need > 0 && t('helper.waits', { n: need }),
    n > 0 && tn('helper.does', n),
    !need && !n && !spent(r) && lookText(r),
  ]
    .filter(Boolean)
    .join(' · ')
}
// When it looks around by itself next. Nothing for one without a job, or on a host that knows no looks.
export function lookText({ up, state: s }: HelperRow, now = Date.now()) {
  if (s?.off) return t('helper.paused')
  if (!up || !s?.next) return ''
  return s.next <= now ? t('helper.looksNow') : t('helper.looksAt', { time: clock(s.next) })
}
// The rhythms to pick from, with the bot's own when it set another.
const RHYTHM = [15, 30, LOOK_MINUTES.usual, 240, LOOK_MINUTES.most]
export const rhythms = (every: number) => [...new Set([...RHYTHM, every])].toSorted((a, b) => a - b)
export const rhythmText = (m: number) =>
  m === LOOK_MINUTES.most
    ? t('helper.daily')
    : m === 60
      ? t('helper.hourly')
      : m % 60
        ? tn('helper.minutes', m)
        : tn('helper.hours', m / 60)
// It works in the name of a bot, and the bots are off in the Labs.
export const asleep = (a: Automation) => !!actsAs(a) && !labOn('bots')

// What it may advise the foreman on: every kind that the foreman asks about, or none. A broken step and a twin are not
// asked about: hostd's own facts settle them.
const ADVICE_KINDS = ['review', 'question', 'gate', 'dispute', 'hold'] as const
export const canAdvise = (x: Helper) => labOn('factory') && x.agent === 'claude' // the foreman's one-shot calls are claude's
export const advises = (x: Helper) => !!x.kinds?.length
export const setAdvice = ({ kinds: _, ...x }: Helper, on: boolean): Helper => ({
  ...x,
  ...(on && { kinds: [...ADVICE_KINDS] }),
})

// The rights that a bot works with. before 0.18.1: a host's tasks took bypass as it is.
export const permissionOf = (host: string, x: Pick<Helper, 'permission'>) =>
  scope.read('hosts').by[host]?.reads.helpers?.v?.unpriced ? askingPermission(x.permission) : x.permission
const usd = (n: number) => `$${n.toFixed(2).replace(/\.00$/, '')}`
export const helperTask = (x: Pick<Helper, 'prompt'>) => (hasJob(x) ? x.prompt.trim().split('\n')[0]! : '')
const whereText = (host: string, x: Pick<Helper, 'projects'>) =>
  x.projects
    ? projectsOf({ host, x })
        .map((p) => p.name)
        .join(', ') || t('helper.nowhereShort')
    : t('helper.everywhere')
export const spentText = ({ x, today, unpriced }: Pick<HelperRow, 'x' | 'today' | 'unpriced'>) =>
  [
    x.maxUsd === undefined ? usd(today) : t('helper.today', { usd: usd(today), max: usd(x.maxUsd) }),
    unpriced && t('helper.unpriced'),
  ]
    .filter(Boolean)
    .join(' · ')
// What it may do, a line each: the panel's, with what its day cost (r), and the card's of a change.
export function mayLines(host: string, x: Helper, r?: HelperRow): [label: string, value: string][] {
  const slot = slotOf(x)
  return [
    [t('helper.where'), whereText(host, x)],
    [t('helper.commands'), t(`helper.perm.${permissionOf(host, x)}`)],
    [t('helper.model'), slot.model ? modelLabel(slot, peekModels(host, x.agent)?.models) : agentName(x.agent)],
    [
      t('helper.day'),
      r && (r.today || x.maxUsd !== undefined)
        ? spentText(r)
        : x.maxUsd === undefined
          ? t('helper.noMax')
          : t('helper.max', { max: usd(x.maxUsd) }),
    ],
  ]
}
// When a bot starts by itself: its time, or the event and where.
const wakeWhen = (host: string, { on, project }: Wake) => {
  const p = project && state.hosts.find((h) => h.name === host)?.projects.find((y) => y.id === project)?.name
  return [scheduleText({ sources: [on] }), p].filter(Boolean).join(' · ')
}
// The change that a bot asks for against what it is: the lines that differ.
export function askLines({ host, x, state: s }: HelperRow, ask: HelperAsk): [label: string, value: string][] {
  const all = (y: Helper): [string, string][] => [
    [t('helper.f.name'), y.name],
    [t('helper.what'), hasJob(y) ? y.prompt : ''],
    ...mayLines(host, y),
  ]
  const was = new Map(all(x))
  const { may, asks } = ask.rules ?? {},
    gone = asks && s?.asks?.filter((y) => !asks.includes(y))
  return [
    ...all(ask.helper).filter(([k, v]) => v !== was.get(k)),
    ...(may
      ? [
          [
            t('helper.doesAlone'),
            mayWords(
              may.filter((y) => !s?.may?.includes(y)),
              'does',
            ).join('. '),
          ] as [string, string],
        ]
      : []),
    ...(gone?.length ? [[t('helper.asksNoMore'), listText(gone)] as [string, string]] : []),
  ]
}
const mayWords = (may: readonly HelperMay[], kind: 'will' | 'does') =>
  // the greater right to merge says the lesser one
  may.filter((y) => y !== 'merge-small' || !may.includes('merge-usual')).map((y) => t(`helper.${kind}.${y}`))
// What a bot does by itself and what it leaves to the human, in words. The first card says it as a promise, About as a
// fact (kind).
export const doesLines = (host: string, s: Pick<HelperRules, 'may' | 'on' | 'wakes'>, kind: 'will' | 'does') => [
  ...mayWords(s.may ?? [], kind),
  ...(s.on?.includes('chat-failed') ? [t(`helper.${kind}.wake`)] : []),
  ...s.wakes.map((w) => `${wakeWhen(host, w)}: ${w.text.split('\n')[0]!}`),
  t(`helper.${kind}.morning`),
]
const listText = (xs: readonly string[]) => new Intl.ListFormat(locale(), { type: 'conjunction' }).format(xs)
export const asksLines = ({ asks = [], may }: Pick<HelperRules, 'asks' | 'may'>) => [
  ...asks.map((what) => t('helper.asksAbout', { what })),
  t(`helper.asksAlways.${mergesOf(may)}`),
]
export const askTitle = (ask: HelperAsk) =>
  ask.merged
    ? t('helper.mergeAsk')
    : ask.first
      ? `${t('helper.understood')}: ${ask.helper.name}`
      : ask.needs
        ? t('helper.need', { name: ask.needs.name })
        : t('helper.changeAsk')
// Where it works, and whether it asks about commands there.
export const boundsText = (host: string, x: Helper) =>
  `${x.projects ? whereText(host, x) : t('helper.f.all')} · ${t('helper.commands')}: ${t(`helper.perm.${permissionOf(host, x)}`)}`
// The card of a new bot: its job, what it will do, what it asks about, and where, for how much and with which rights.
export function firstCard({ host, state: s }: HelperRow, ask: HelperAsk) {
  const y = ask.helper,
    rules = { wakes: [], ...s, ...ask.rules }
  return {
    job: y.prompt,
    does: doesLines(host, rules, 'will'),
    asks: t('helper.will.ask', {
      list: listText([...(rules.asks ?? []), t('helper.plans'), t(`helper.merge.${mergesOf(rules.may)}`)]),
    }),
    foot: [
      boundsText(host, y),
      y.maxUsd === undefined ? t('helper.noMax') : t('helper.maxDay', { max: usd(y.maxUsd) }),
    ].join(' · '),
  }
}
// The human's word on a service that the bot lacks: it goes into the conversation as theirs.
export const answerNeed = async (call: Client['call'], { host, x, talk }: HelperRow, ask: HelperAsk, yes: boolean) => {
  const text = t(yes ? 'helper.needYes' : 'helper.needNo', { name: ask.needs!.name })
  // first: should it fail, the card stays
  if (talk) await call(host, 'session.send', { session: talk.id, rid: crypto.randomUUID(), text })
  await call(host, 'helper.decide', { id: x.id, at: ask.at })
}

// What a new bot could take on: first what the week here shows, then the rest. say: the human's first words.
const IDEAS = ['chats', 'checks', 'issues', 'notes', 'deps', 'docs'] as const
type Idea = { id: (typeof IDEAS)[number]; say: string; note: string }
export function ideas(offers: readonly HelperOffer[]): Idea[] {
  const fact = (o: HelperOffer) =>
    o.kind === 'chats' ? tn('helper.fact.chats', o.n) : t(`helper.fact.${o.kind}`, { project: o.project, n: o.n })
  const seen = offers.map((o) => o.kind)
  return [...seen, ...IDEAS.filter((k) => !seen.some((s) => s === k))].map((id) => {
    const o = offers.find((y) => y.kind === id)
    return { id, say: t(`helper.idea.${id}`), note: o ? fact(o) : t(`helper.ideaNote.${id}`) }
  })
}
// None yet: hostd still looks.
export function useOffers(call: Client['call'], row: HelperRow | undefined) {
  const [offers, setOffers] = useState<readonly HelperOffer[]>(),
    host = row?.host,
    active = !!row && !hasJob(row.x)
  useEffect(() => {
    if (!active || !host) return
    let on = true
    call(host, 'helper.offers', {}).then(
      (r) => on && setOffers(r.offers),
      () => on && setOffers([]), // a host before 0.18.0 has none
    )
    return () => void (on = false)
  }, [active, host])
  return offers
}

// What it did by itself, the last first; anew with each word of its conversation.
export function useJournal(call: Client['call'], row: HelperRow | undefined) {
  const [deeds, setDeeds] = useState<readonly HelperDeed[]>([]),
    { host, x, up, talk } = row ?? {}
  useEffect(() => {
    if (!host || !x || !up) return
    let on = true
    call(host, 'helper.did', { id: x.id }).then(
      (r) => on && setDeeds(r.deeds),
      () => on && setDeeds([]),
    )
    return () => void (on = false)
  }, [host, x?.id, up, talk?.lastSeq])
  return deeds
}
export const deedText = (d: HelperDeed) => t(`helper.did.${d.kind}`, { title: d.title })
export const doneToday = (deeds: readonly HelperDeed[], now = Date.now()) =>
  deeds.filter((d) => d.ts >= startOfDay(now))
export const notSo = (d: HelperDeed) => t('helper.notSoSay', { what: deedText(d) })
// The words under the composer of a bot's conversation.
export const talkPlaceholder = (r: HelperRow | undefined) =>
  t(!r || hasJob(r.x) ? 'helper.write' : r.state?.ask ? 'helper.correct' : 'helper.ownWords')
// The messenger where the bots of a host write: the first connected.
export const mailOf = (r: HelperRow) => r.mail[0]
export const mailName = (b: Bot) => BOTS[b.kind].name

// The bot that the human calls in a chat's message: @ and its name, the longest that fits.
// id: none, the foreman, whose name a bot may have: the bot goes first.
export type Callable = { id?: HelperId; name: string; what: string }
export const callable = (host: string, project: ProjectId): Callable[] => [
  ...(labOn('bots')
    ? botRows()
        .filter((r) => r.host === host && r.state && hasJob(r.x) && worksIn(r.x, project))
        .map(({ x }) => ({ id: x.id, name: x.name, what: helperTask(x) }))
    : []),
  ...(labOn('factory') && foremanIn(host, project) ? [{ name: t('foreman.name'), what: t('foreman.what') }] : []),
]
export const callBot = async (
  call: Client['call'],
  host: string,
  session: SessionId,
  { id }: Callable,
  text: string,
): Promise<unknown> =>
  id
    ? call(host, 'helper.call', { id, session, text })
    : call(host, 'factory.chat_ask', { session, text, ...(await othersFacts(call, host)) })
const WORD = /[\p{L}\p{N}_]/u
export function calledAt(text: string, bots: readonly Callable[]) {
  if (text.startsWith('/')) return undefined
  const low = text.toLowerCase(),
    byLength = bots.toSorted((a, b) => b.name.length - a.name.length)
  for (let i = low.indexOf('@'); i >= 0; i = low.indexOf('@', i + 1)) {
    if (i > 0 && WORD.test(low[i - 1]!)) continue
    const bot = byLength.find(
      ({ name }) => low.startsWith(name.toLowerCase(), i + 1) && !WORD.test(low[i + 1 + name.length] ?? ''),
    )
    if (bot) return { bot, from: i, to: i + 1 + bot.name.length }
  }
  return undefined
}
// In a chat of the human's; a bot's own conversation calls nobody.
export const botCalled = (text: string, { host, session: s }: { host: { name: string }; session: Session }) =>
  !callsBots(s) || !text.includes('@') ? undefined : calledAt(text, callable(host.name, s.workspace.projectId))?.bot

// The form. projects null: every project of the host.
export type HelperForm = {
  host: string
  x: Helper // what it is, or asks to be
  name: string
  prompt: string
  projects: ProjectId[] | null
  slot: Slot
  permission: PermissionMode
  max: string // dollars a day as typed; '': no limit
}
export const helperForm = (host: string, x: Helper): HelperForm => ({
  ...{ host, x, name: x.name, prompt: hasJob(x) ? x.prompt : '', permission: x.permission },
  projects: x.projects ?? null,
  slot: slotOf(x),
  max: x.maxUsd === undefined ? '' : String(x.maxUsd),
})
const maxOf = (f: Pick<HelperForm, 'max'>) => f.max.trim().replace(',', '.')
export const badMax = (f: Pick<HelperForm, 'max'>) => !!maxOf(f) && !(Number(maxOf(f)) > 0)
// The helper that the form makes; null: something is missing, or the limit is no sum.
export function helperFrom(f: HelperForm): Helper | null {
  const name = f.name.trim(),
    prompt = f.prompt.trim(),
    max = maxOf(f)
  if (!name || !prompt || f.projects?.length === 0 || badMax(f)) return null
  const { agent, model, effort, fast } = f.slot
  const { id, from } = f.x
  return {
    ...{ id, name, prompt, agent, permission: f.permission },
    ...(f.projects && { projects: f.projects }),
    ...(model && { model }),
    ...(effort && { effort }),
    ...(fast && { fast }),
    ...(max && { maxUsd: Number(max) }),
    ...kindsFor({ agent, kinds: f.x.kinds }),
    ...(from && { from }),
  }
}
// hostd refuses a second one of a name: the form says it beside the field.
export const nameTaken = (rows: readonly HelperRow[], f: HelperForm) =>
  rows.some((r) => r.host === f.host && r.x.id !== f.x.id && r.x.name.toLowerCase() === f.name.trim().toLowerCase())
