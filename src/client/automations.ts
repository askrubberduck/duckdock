// The automations as the app and the TUI show them: the library's list joined with each host's journal, and the words
// of both. Pure: automation-reads.ts reads the hosts.
import { type MsgKey, t } from '../i18n/index.ts'
import { asAutomationId } from '../ids.ts'
import {
  type Automation,
  type AutomationExec,
  type AutomationHere,
  automationOn,
  type AutomationPlace,
  type AutomationRun,
  botOf,
  type GroupId,
  type HostGroups,
  type MachineId,
  originKey,
  originName,
  type RunState,
  RUN_ACTIVE,
  RUN_RAN,
  samePlace,
} from '../protocol.ts'
import { atText, inText, scheduleText } from './automation-when.ts'
import { boxPickName } from './box.ts'
import { groupsWord } from './kit-look.ts'
import { AGENT_NAME, fmtTime } from './look.ts'
import { ago, waits } from './store.ts'
import { type HostState, key } from './types.ts'

// A run as it shows. wait: its chat waits for the human; limit: for its agent's limit; unsent: the messenger has not
// got all that its bot says.
type RunLook = RunState | 'wait' | 'limit' | 'unsent'
export type HostRun = AutomationRun & { host: string; look: RunLook }
// An automation's one word. hold: a place stands still after failures; fresh: it never ran.
export type AutoState = RunLook | 'draft' | 'hold' | 'off' | 'fresh'
export type AutoRow = {
  a: Automation
  state: AutoState
  hosts: string[] // the known hosts that it runs on
  why?: HostRun // the run that the state comes from
  runs: HostRun[] // newest first
  next?: number
  looked?: number // when a forge last answered for its repositories
  blind?: string // why it does not
}
// What each host answered (automation-reads.ts). machine and group: not read yet, or the host never connected.
export type AutoHost = {
  name: string
  up: boolean // connected; else these are its last answers
  machine?: MachineId
  group?: GroupId
  here: AutomationHere[]
  runs: AutomationRun[]
}

const NOTE: Partial<Record<AutoState, MsgKey>> = {
  draft: 'auto.draftNote',
  wait: 'auto.need',
  hold: 'auto.held',
  error: 'auto.failed',
  unknown: 'auto.lost',
}
// What a state that needs the human says of itself.
export const autoNote = (k: AutoState) => (NOTE[k] ? t(NOTE[k]) : '')
// Whether it waits for the human.
export const autoNeeds = (r: Pick<AutoRow, 'state'>) => r.state in NOTE

// The desktop notification of a run that failed. key: what a click opens (autoOfNote reads it): its chat, else its
// automation.
const NOTE_KEY = 'automation:'
export const failNote = ({ a }: Pick<AutoRow, 'a'>, host: string, r: AutomationRun) => ({
  title: [a.name, host !== 'local' && host].filter(Boolean).join(' · '),
  body: [t('auto.failed'), r.note?.split('\n', 1)[0]].filter(Boolean).join('\n'),
  key: r.session ? key(host, r.session) : `${NOTE_KEY}${a.id}`,
})
export const autoOfNote = (k: string) => (k.startsWith(NOTE_KEY) ? asAutomationId(k.slice(NOTE_KEY.length)) : undefined)
// The failed runs that a host's journal did not have failed before. No journal before: none is new.
export const newFails = (was: readonly AutomationRun[] | undefined, now: readonly AutomationRun[]) =>
  was ? now.filter((r) => r.state === 'error' && !was.some((x) => x.id === r.id && x.state === 'error')) : []

export function lookRuns(host: string, runs: readonly AutomationRun[], hosts: readonly HostState[]): HostRun[] {
  const sessions = hosts.find((h) => h.name === host)?.sessions ?? []
  return runs.map((r) => {
    const s = r.state === 'running' && r.session ? sessions.find((x) => x.id === r.session) : undefined
    return { ...r, host, look: s && waits(s) ? 'wait' : s?.limit ? 'limit' : r.unsent ? 'unsent' : r.state }
  })
}
const isRan = (s: RunState) => RUN_RAN.some((x) => x === s)
const newest = (a: AutomationRun, b: AutomationRun) => b.at - a.at || b.id - a.id

export function autoRows(
  all: readonly Automation[],
  known: readonly AutoHost[],
  hosts: readonly HostState[],
): AutoRow[] {
  const runs = known.flatMap((k) => lookRuns(k.name, k.runs, hosts)).toSorted(newest)
  return all.map((a) => {
    const on = (k: AutoHost) => k.machine && k.group && automationOn({ hosts: a.hosts }, k.machine, k.group)
    // a host that it left says nothing of it any more, nor does one that is down of its next time
    const at = known.filter((k) => on(k) ?? true),
      mine = runs.filter((r) => r.automation === a.id && at.some((k) => k.name === r.host)),
      here = at.flatMap((k) => k.here.filter((x) => x.id === a.id).map((x) => ({ ...x, host: k.name, up: k.up })))
    const next = Math.min(...here.flatMap((x) => (x.up ? (x.next ?? []) : []))),
      { looked, blind } = (a.on && here.find((x) => x.up)) || {}
    return {
      a,
      hosts: known.filter(on).map((k) => k.name),
      runs: mine,
      ...stateOf(
        a,
        mine,
        here.flatMap(({ host, stopped }) => stopped.map((place) => ({ host, place }))),
      ),
      ...(a.on && next < Infinity && { next }),
      ...(looked && { looked }),
      ...(blind && { blind }),
    }
  })
}
// stopped: the places that stand still, by host.
function stateOf(
  a: Automation,
  runs: readonly HostRun[],
  stopped: readonly Pick<HostRun, 'host' | 'place'>[],
): Pick<AutoRow, 'state' | 'why'> {
  if (a.draft) return { state: 'draft' }
  const first = (from: readonly HostRun[], ...looks: RunLook[]) => {
    for (const state of looks) {
      const why = from.find((r) => r.look === state)
      if (why) return { state, why }
    }
    return undefined
  }
  // the last run that ran in each place that it still has: a skip after a failure does not end it
  const ran = runs.filter((r) => r.look !== 'skipped' && a.places.some((p) => samePlace(p, r.place))),
    last = ran.filter((r, i) => ran.findIndex((x) => x.host === r.host && samePlace(x.place, r.place)) === i)
  const wait = first(runs, 'wait')
  if (wait) return wait
  // its last failure, while the human's new try is under way too
  if (stopped.length)
    return {
      state: 'hold',
      why: runs.find((r) => isRan(r.state) && stopped.some((x) => x.host === r.host && samePlace(x.place, r.place))),
    }
  const under = first(runs, 'running', 'starting', 'queued', 'limit')
  if (under || !a.on) return under ?? { state: 'off' }
  return (
    first(last, 'error', 'unknown', 'unsent', 'ok')
    ?? (runs[0] ? { state: runs[0].look, why: runs[0] } : { state: 'fresh' })
  )
}

// The list's groups, in order; q narrows by name.
export function autoGroups(rows: readonly AutoRow[], q = '') {
  const f = q.trim().toLowerCase(),
    of = (k: 'needs' | 'on' | 'off') =>
      rows.filter((r) => (autoNeeds(r) ? 'needs' : r.a.on ? 'on' : 'off') === k && r.a.name.toLowerCase().includes(f))
  return (['needs', 'on', 'off'] as const).map((k) => ({ k, rows: of(k) })).filter((g) => g.rows.length)
}

// The journal: one event's runs together; the events in a row that every place skipped for one reason make one (n).
// A host without the place counts only where no other host has it.
export const there = (runs: readonly HostRun[]) => {
  const xs = runs.filter((r) => r.skip !== 'place')
  return xs.length ? xs : runs
}
const skipOf = (runs: readonly HostRun[]) => {
  const [r, ...rest] = there(runs)
  return rest.every((x) => x.skip === r?.skip) ? r?.skip : undefined
}
// by: what started it, in a few words.
export type AutoEvent = { key: string; at: number; by: string; runs: HostRun[]; n: number; from: number }
export function eventsOf(runs: readonly HostRun[]): AutoEvent[] {
  const by = Map.groupBy(runs.toSorted(newest), (r) => r.key)
  const out: AutoEvent[] = []
  for (const [key, xs] of by) {
    const { at, source, text } = xs[0]!,
      was = out.at(-1),
      skip = skipOf(xs)
    const by = source === 'manual' ? t('auto.byHand') : (text?.split('\n', 1)[0] ?? t('auto.bySchedule'))
    if (was && skip && skip === skipOf(was.runs))
      out[out.length - 1] = { ...was, by: was.by === by ? by : '', n: was.n + 1, from: at }
    else out.push({ key, at, by, runs: xs, n: 1, from: at })
  }
  return out
}
export const runWord = (r: Pick<HostRun, 'look' | 'skip'>) =>
  r.look === 'skipped' && r.skip ? t(`auto.skip.${r.skip}`) : t(`auto.state.${r.look}`)
// An event's word: its runs' one (look: theirs), else how many went well.
export function eventWord(e: Pick<AutoEvent, 'runs'>): { word: string; look?: RunLook } {
  const runs = there(e.runs),
    words = new Set(runs.map(runWord))
  return words.size === 1 && (runs.length === 1 || runs[0]!.look !== 'ok')
    ? { word: runWord(runs[0]!), look: runs[0]!.look }
    : { word: t('auto.okOf', { n: runs.filter((r) => r.look === 'ok').length, of: runs.length }) }
}
export const eventTime = (e: AutoEvent) => (e.n > 1 ? `${fmtTime(e.from)} – ${fmtTime(e.at)}` : fmtTime(e.at))

// The words of where it runs and what it does.
type Machine = { host: string; id: MachineId }
export const hostsText = (a: Pick<Automation, 'hosts'>, machines: readonly Machine[], groups: HostGroups | null) =>
  a.hosts.kind === 'all'
    ? t('auto.hosts.all')
    : a.hosts.kind === 'groups'
      ? groupsWord(groups, a.hosts.ids)
      : a.hosts.ids.map((id) => machines.find((m) => m.id === id)?.host ?? t('auto.hosts.away')).join(', ')
// Each repository that a host has, once, by its approved origin.
export function reposOf(hosts: readonly Pick<HostState, 'name' | 'projects'>[]) {
  const by = new Map<
    string,
    { origin: string; name: string; at: { host: string; project: HostState['projects'][number] }[] }
  >()
  for (const h of hosts)
    for (const p of h.projects) {
      const k = p.git && p.approvedOrigin ? originKey(p.approvedOrigin) : null
      if (!k) continue
      const x = by.get(k) ?? { origin: p.approvedOrigin!, name: p.name, at: [] }
      x.at.push({ host: h.name, project: p })
      by.set(k, x)
    }
  return [...by.values()].toSorted((x, y) => x.name.localeCompare(y.name))
}
export type Repo = ReturnType<typeof reposOf>[number]
export const sameRepo = (a: string, b: string) => (originKey(a) ?? a) === (originKey(b) ?? b)
export const placeText = (p: AutomationPlace, repos: readonly Repo[]) =>
  p.kind === 'own'
    ? t('auto.place.own')
    : p.kind === 'folder'
      ? p.path
      : (repos.find((r) => sameRepo(r.origin, p.origin))?.name ?? originName(p.origin))
// The heading of its task: a bot's own task comes from the messenger.
export const taskHead = (a: Pick<Automation, 'action' | 'sources'>) =>
  t(botOf(a) ? 'auto.guide' : `auto.task.${a.action.kind}`)
const execText = (x: AutomationExec) => ('scripts' in x ? x.scripts.join(', ') : x.command)
export const taskText = ({ action: x }: Pick<Automation, 'action'>) =>
  x.kind === 'chat'
    ? x.prompt
    : x.kind === 'send'
      ? x.text
      : x.kind === 'run'
        ? execText(x.exec)
        : [x.title, x.body].filter(Boolean).join('\n\n')

// A message goes to a chat: it has no place but the repositories of its forge's event.
export const placesText = (a: Pick<Automation, 'action' | 'places'>, repos: readonly Repo[]) =>
  a.action.kind === 'send' && a.places[0]?.kind === 'own' ? '' : a.places.map((p) => placeText(p, repos)).join(', ')
// Under its name: when it runs, in what and on which hosts.
export const autoLine = (
  a: Pick<Automation, 'sources' | 'action' | 'places'>,
  repos: readonly Repo[],
  hosts?: string,
) => [scheduleText(a), placesText(a, repos), hosts].filter(Boolean).join(' · ')
// Its next time, or when its repositories were last looked at.
export const nextText = ({ state, next, looked }: Pick<AutoRow, 'state' | 'next' | 'looked'>) =>
  state === 'hold'
    ? ''
    : next
      ? t('auto.next', { at: atText(next) })
      : looked
        ? t('auto.looked', { ago: ago(Math.max(60_000, Date.now() - looked)) })
        : ''
export const blindText = ({ blind }: Pick<AutoRow, 'blind'>) => (blind ? t('auto.blind', { why: blind }) : '')
// Under its task: what does it, and the check before.
// by: the helper's name, whose model and permission the chat has.
export function howText({ action: x, check, sources }: Pick<Automation, 'action' | 'check' | 'sources'>, by?: string) {
  const box = (x.kind === 'chat' || x.kind === 'run') && boxPickName({ to: x.host, sandbox: x.sandbox }, '')
  const does =
    x.kind === 'chat'
      ? [
          ...(x.helper
            ? [by && `${t('helper.by')}: ${by}`]
            : [AGENT_NAME[x.agent], x.model, x.effort, t(`perm.${x.permission}`)]),
          x.plan && t('chat.planMode'),
          x.reply && t('auto.replies'),
          botOf({ sources })?.approve && t('auto.approves'),
          botOf({ sources })?.foreman && t('auto.cards'),
        ]
      : []
  return [...does, box && `${t('box.on')} ${box}`, check && t('auto.checkBy', { what: execText(check) })]
    .filter(Boolean)
    .join(' · ')
}
// What a list's row says at its end: what needs the human or goes on, else its next time or its last one.
export const rowEnd = ({ a, state, next, blind, runs: [last] }: AutoRow) =>
  autoNeeds({ state }) || RUN_ACTIVE.some((x) => x === state) || state === 'limit'
    ? t(`auto.state.${state}`)
    : !a.on || blind
      ? a.on
        ? t('auto.noLink')
        : ''
      : next
        ? inText(next)
        : last
          ? fmtTime(last.at)
          : t(`auto.state.${state}`)
