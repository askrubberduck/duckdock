import { locale, t, tn, type MsgKey } from '../i18n/index.ts'
// The automations as the app and the TUI show them: the library's list joined with each host's journal, the schedule
// in words, and the form's fields. Pure: automation-reads.ts reads the hosts.
import { asAutomationId } from '../ids.ts'
import {
  type Automation,
  automationOn,
  type AutomationExec,
  type AutomationHere,
  type AutomationPlace,
  type AutomationRun,
  type GroupId,
  type HostGroups,
  type MachineId,
  originKey,
  type PermissionMode,
  type RunState,
  type SessionId,
} from '../protocol.ts'
import { groupsWord } from './kit-look.ts'
import { AGENT_NAME, clock, fmtTime } from './look.ts'
import { type Slot, slotOf } from './models.ts'
import { span, waits } from './store.ts'
import type { HostState } from './types.ts'

// A run as it shows. wait: its chat waits for the human; limit: for its agent's limit.
export type RunLook = RunState | 'wait' | 'limit'
export type HostRun = AutomationRun & { host: string; look: RunLook }
// An automation's one word. hold: a place stands still after failures; fresh: it never ran.
export type AutoState = RunLook | 'draft' | 'hold' | 'off' | 'fresh'
export type AutoRow = {
  a: Automation
  state: AutoState
  hosts: string[] // the known hosts that it runs on
  runs: HostRun[] // newest first
  next?: number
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

export function lookRuns(host: string, runs: readonly AutomationRun[], hosts: readonly HostState[]): HostRun[] {
  const sessions = hosts.find((h) => h.name === host)?.sessions ?? []
  return runs.map((r) => {
    const s = r.state === 'running' && r.session ? sessions.find((x) => x.id === r.session) : undefined
    return { ...r, host, look: s && waits(s) ? 'wait' : s?.limit ? 'limit' : r.state }
  })
}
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
      here = at.flatMap((k) => k.here.filter((x) => x.id === a.id).map((x) => ({ ...x, up: k.up })))
    const next = Math.min(...here.flatMap((x) => (x.up ? (x.next ?? []) : [])))
    return {
      a,
      hosts: known.filter(on).map((k) => k.name),
      runs: mine,
      state: stateOf(
        a,
        mine,
        here.some((x) => x.stopped.length),
      ),
      ...(a.on && next < Infinity && { next }),
    }
  })
}
const samePlace = (a: AutomationPlace, b: AutomationPlace) => JSON.stringify(a) === JSON.stringify(b)
function stateOf(a: Automation, runs: readonly HostRun[], stopped: boolean): AutoState {
  if (a.draft) return 'draft'
  if (runs.some((r) => r.look === 'wait')) return 'wait'
  if (stopped) return 'hold'
  const under = (['running', 'starting', 'queued', 'limit'] as const).find((k) => runs.some((r) => r.look === k))
  if (under || !a.on) return under ?? 'off'
  // the last run that ran in each place that it still has: a skip after a failure does not end it
  const ran = runs.filter((r) => r.look !== 'skipped' && a.places.some((p) => samePlace(p, r.place))),
    last = ran.filter((r, i) => ran.findIndex((x) => x.host === r.host && samePlace(x.place, r.place)) === i)
  return (['error', 'unknown', 'ok'] as const).find((k) => last.some((r) => r.look === k)) ?? runs[0]?.look ?? 'fresh'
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
const there = (runs: readonly HostRun[]) => {
  const xs = runs.filter((r) => r.skip !== 'place')
  return xs.length ? xs : runs
}
const skipOf = (runs: readonly HostRun[]) => {
  const [r, ...rest] = there(runs)
  return rest.every((x) => x.skip === r?.skip) ? r?.skip : undefined
}
export type AutoEvent = { key: string; at: number; manual: boolean; runs: HostRun[]; n: number; from: number }
export function eventsOf(runs: readonly HostRun[]): AutoEvent[] {
  const by = Map.groupBy(runs.toSorted(newest), (r) => r.key)
  const out: AutoEvent[] = []
  for (const [key, xs] of by) {
    const { at, source } = xs[0]!,
      was = out.at(-1),
      skip = skipOf(xs)
    if (was && skip && skip === skipOf(was.runs)) out[out.length - 1] = { ...was, n: was.n + 1, from: at }
    else out.push({ key, at, manual: source === 'manual', runs: xs, n: 1, from: at })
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

// A schedule as the form shows it; cron: the rest. n divides the hour, or the last step of each hour is short.
export const EVERY = [5, 10, 15, 20, 30] as const
export const PERIODS = ['every', 'hourly', 'daily', 'weekdays', 'weekly', 'cron'] as const
export type Period = (typeof PERIODS)[number]
export type When = { k: Period; n: number; minute: number; time: string; day: number; cron: string }
const WHEN: When = { k: 'daily', n: 15, minute: 0, time: '09:00', day: 1, cron: '0 9 * * *' }
const two = (n: number) => String(n).padStart(2, '0')
export function whenOf(cron: string): When {
  const f = cron.trim().split(/\s+/),
    [m = '', h = '', dom, mon, dow = ''] = f,
    n = Number(/^\*\/(\d+)$/.exec(m)?.[1])
  const was = { ...WHEN, cron }
  if (f.length !== 5 || dom !== '*' || mon !== '*') return { ...was, k: 'cron' }
  if (h === '*' && dow === '*' && EVERY.some((x) => x === n)) return { ...was, k: 'every', n }
  if (!/^\d+$/.test(m)) return { ...was, k: 'cron' }
  if (h === '*' && dow === '*') return { ...was, k: 'hourly', minute: Number(m) }
  if (!/^\d+$/.test(h)) return { ...was, k: 'cron' }
  const time = `${two(Number(h))}:${two(Number(m))}`
  if (dow === '*') return { ...was, k: 'daily', time }
  if (dow === '1-5') return { ...was, k: 'weekdays', time }
  return /^[0-6]$/.test(dow) ? { ...was, k: 'weekly', time, day: Number(dow) } : { ...was, k: 'cron' }
}
// '' while a field is empty.
export function cronOf(w: When): string {
  if (w.k === 'cron') return w.cron.trim()
  if (w.k === 'every') return `*/${w.n} * * * *`
  if (w.k === 'hourly') return w.minute >= 0 && w.minute < 60 ? `${w.minute} * * * *` : ''
  const [h, m] = w.time.split(':').map(Number)
  if (h === undefined || m === undefined || Number.isNaN(h + m)) return ''
  return `${m} ${h} * * ${w.k === 'daily' ? '*' : w.k === 'weekdays' ? '1-5' : w.day}`
}
export function weekday(day: number) {
  const d = new Intl.DateTimeFormat(locale(), { weekday: 'long', timeZone: 'UTC' }).format(Date.UTC(2026, 0, 4 + day)) // the 4th: a Sunday
  return d[0]!.toUpperCase() + d.slice(1)
}
export const whenText = (w: When) =>
  w.k === 'every'
    ? t('auto.when.everyN', { n: w.n })
    : w.k === 'hourly'
      ? w.minute
        ? t('auto.when.hourlyAt', { m: two(w.minute) })
        : t('auto.when.hourly')
      : w.k === 'daily'
        ? t('auto.when.dailyAt', { time: w.time })
        : w.k === 'weekdays'
          ? t('auto.when.weekdaysAt', { time: w.time })
          : w.k === 'weekly'
            ? t('auto.when.weeklyAt', { day: weekday(w.day), time: w.time })
            : w.cron
export const myZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
const zoned = (tz: string) => (tz === myZone() ? '' : ` · ${tz}`)
export const scheduleText = (a: Pick<Automation, 'sources'>) =>
  a.sources.map((s) => whenText(whenOf(s.cron)) + zoned(s.tz)).join(', ') || t('auto.when.never')
export const inText = (at: number, now = Date.now()) => t('auto.in', { time: span(Math.max(60_000, at - now), ' ') })
// Today's time alone, another day's with its date.
export function atText(at: number, now = Date.now()) {
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000)
  if (!days) return clock(at)
  const day = new Intl.DateTimeFormat(locale(), { weekday: 'short', day: 'numeric', month: 'short' }).format(at)
  return `${day}, ${clock(at)}`
}

// The words of where it runs and what it does.
export type Machine = { host: string; id: MachineId }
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
      : (repos.find((r) => sameRepo(r.origin, p.origin))?.name
        ?? p.origin
          .replace(/\.git$/, '')
          .split(/[/:]/)
          .pop()!)
export const execText = (x: AutomationExec) => ('scripts' in x ? x.scripts.join(', ') : x.command)
export const taskText = ({ action: x }: Pick<Automation, 'action'>) =>
  x.kind === 'chat'
    ? x.prompt
    : x.kind === 'send'
      ? x.text
      : x.kind === 'run'
        ? execText(x.exec)
        : [x.title, x.body].filter(Boolean).join('\n\n')

// Its facts, each a label and a value. last: its newest event.
export function autoFacts(
  { a, state, next }: AutoRow,
  last: AutoEvent | undefined,
  hosts: string,
  repos: readonly Repo[],
): [string, string][] {
  const { action: x } = a
  return [
    [t('auto.fact.when'), scheduleText(a)],
    [t('auto.fact.last'), last ? fmtTime(last.at) : '—'],
    [t('auto.fact.next'), state === 'hold' ? t('auto.byHand') : next ? atText(next) : '—'],
    [t('auto.fact.hosts'), hosts],
    [t('auto.fact.place'), a.places.map((p) => placeText(p, repos)).join(', ')],
    x.kind === 'chat'
      ? [
          t('auto.fact.model'),
          [AGENT_NAME[x.agent], x.model, x.effort, t(`perm.${x.permission}`)].filter(Boolean).join(' · '),
        ]
      : [t('auto.fact.act'), t(`auto.act.${x.kind}`)],
    ...(a.check ? [[t('auto.fact.check'), execText(a.check)] satisfies [string, string]] : []),
  ]
}

// The form: every field of each action, so that a switch between them loses nothing.
export type AutoForm = {
  id: Automation['id']
  name: string
  on: boolean
  when: When
  tz: string
  hosts: Automation['hosts']
  place: AutomationPlace['kind']
  repos: string[] // origins
  folder: string
  act: Automation['action']['kind']
  text: string // the prompt, the message or the ticket's body
  title: string
  slot: Slot
  permission: PermissionMode
  exec: ExecForm
  session: SessionId | null
  check: ExecForm | null
}
type ExecForm = { scripts: string[]; command: string }
const NO_EXEC: ExecForm = { scripts: [], command: '' }
export const blankForm = (slot: Slot): AutoForm => ({
  id: asAutomationId(crypto.randomUUID()),
  name: '',
  on: true,
  when: WHEN,
  tz: myZone(),
  hosts: { kind: 'all' },
  place: 'repo',
  repos: [],
  folder: '',
  act: 'chat',
  text: '',
  title: '',
  slot,
  permission: 'auto',
  exec: NO_EXEC,
  session: null,
  check: null,
})
const execForm = (x: AutomationExec): ExecForm => ({ ...NO_EXEC, ...x })
// A draft opens on: the human who saves it accepts it.
export function formOf(a: Automation, slot: Slot): AutoForm {
  const { action: x, places } = a,
    [s] = a.sources
  return {
    ...blankForm(slot),
    id: a.id,
    name: a.name,
    on: a.on || !!a.draft,
    ...(s && { when: whenOf(s.cron), tz: s.tz }),
    hosts: a.hosts,
    place: places[0]!.kind,
    repos: places.flatMap((p) => (p.kind === 'repo' ? [p.origin] : [])),
    folder: places.find((p) => p.kind === 'folder')?.path ?? '',
    act: x.kind,
    ...(x.kind === 'chat' && {
      text: x.prompt,
      permission: x.permission,
      slot: slotOf(x),
    }),
    ...(x.kind === 'send' && { text: x.text, session: x.session }),
    ...(x.kind === 'run' && { exec: execForm(x.exec) }),
    ...(x.kind === 'ticket' && { title: x.title, text: x.body }),
    check: a.check ? execForm(a.check) : null,
  }
}
// A message goes to one chat and a ticket to one host's line: the form asks for one host.
export const oneHost = (act: AutoForm['act']) => act === 'send' || act === 'ticket'
// Whether the scripts are what runs: a folder can hold a project of its own, so those that it has stay till taken off.
export const byScripts = (place: AutomationPlace['kind'], x: ExecForm) =>
  place === 'repo' || (place === 'folder' && !x.command.trim() && x.scripts.length > 0)
// was: what the human edits, for the parts that the form does not show. A field that lacks its value: its label.
export function automationOf(f: AutoForm, was?: Automation): Automation | { lacks: MsgKey } {
  const name = f.name.trim(),
    text = f.text.trim(),
    cron = cronOf(f.when)
  const place = f.act === 'send' ? 'own' : f.act === 'ticket' ? 'repo' : f.place
  const exec = (x: ExecForm): AutomationExec | null =>
    byScripts(place, x)
      ? x.scripts.length
        ? { scripts: x.scripts }
        : null
      : x.command.trim()
        ? { command: x.command.trim() }
        : null
  const run = exec(f.exec),
    check = f.check && exec(f.check)
  const lacks: MsgKey | false | undefined =
    (!name && 'auto.f.name')
    || (f.act === 'ticket' && !f.title.trim() && 'auto.f.title')
    || (f.act === 'run' ? !run && 'auto.f.exec' : f.act !== 'ticket' && !text && 'auto.f.task')
    || (f.act === 'send' && !f.session && 'auto.f.chat')
    || (!cron && 'auto.f.when')
    || (oneHost(f.act) && !(f.hosts.kind === 'machines' && f.hosts.ids.length === 1) && 'auto.f.hosts')
    || (f.hosts.kind !== 'all' && !f.hosts.ids.length && 'auto.f.hosts')
    || (((place === 'repo' && !f.repos.length) || (place === 'folder' && !f.folder.trim())) && 'auto.f.place')
    || (!!f.check && !check && 'auto.f.check')
  if (lacks) return { lacks }
  const { agent, model, effort, fast } = f.slot,
    options = was?.action.kind === 'chat' && was.action.agent === agent && was.action.options
  return {
    id: f.id,
    name,
    on: f.on,
    sources: [{ kind: 'schedule', cron, tz: f.tz }, ...(was?.sources.slice(1) ?? [])],
    hosts: f.hosts,
    places:
      place === 'repo'
        ? f.repos.map((origin) => ({ kind: 'repo', origin }))
        : [place === 'folder' ? { kind: 'folder', path: f.folder.trim() } : { kind: 'own' }],
    ...(check && { check }),
    action:
      f.act === 'chat'
        ? {
            kind: 'chat',
            prompt: text,
            agent,
            permission: f.permission,
            ...(model && { model }),
            ...(effort && { effort }),
            ...(fast && { fast }),
            ...(options && { options }),
          }
        : f.act === 'send'
          ? { kind: 'send', session: f.session!, text }
          : f.act === 'run'
            ? { kind: 'run', exec: run! }
            : { kind: 'ticket', title: f.title.trim(), body: text },
  }
}

// One sentence of what will happen, under the form.
export function sumText(
  a: Automation,
  o: { hosts: string; repos: readonly Repo[]; chat?: string; next?: number },
): string {
  if (!a.on) return t('auto.sum.off')
  const { action: x } = a,
    what =
      x.kind === 'chat'
        ? t('auto.sum.chat', { agent: AGENT_NAME[x.agent] })
        : x.kind === 'send'
          ? t('auto.sum.send', { chat: o.chat ?? '—' })
          : x.kind === 'ticket'
            ? t('auto.sum.ticket')
            : 'scripts' in x.exec
              ? tn('auto.sum.scripts', x.exec.scripts.length, { names: x.exec.scripts.join(', ') })
              : t('auto.sum.command')
  return [
    t('auto.sum.line', {
      when: scheduleText(a),
      what,
      place: x.kind === 'send' ? '' : ` · ${a.places.map((p) => placeText(p, o.repos)).join(', ')}`,
      hosts: o.hosts,
    }),
    ...(o.next ? [t('auto.sum.next', { at: atText(o.next) })] : []),
  ].join(' ')
}

// The ready ones, by their i18n keys: the human picks the project and the hosts.
type Template = { id: 'prs' | 'deps' | 'digest' | 'night'; when: Partial<When>; script?: string }
export const TEMPLATES: readonly Template[] = [
  { id: 'prs', when: { k: 'hourly' } },
  { id: 'deps', when: { k: 'weekly', day: 1 } },
  { id: 'digest', when: { k: 'weekdays' } },
  { id: 'night', when: { k: 'daily', time: '02:00' }, script: 'test' },
]
export const templateForm = (x: Template, slot: Slot): AutoForm => ({
  ...blankForm(slot),
  name: t(`auto.tpl.${x.id}`),
  when: { ...WHEN, ...x.when },
  ...(x.script
    ? { act: 'run', exec: { scripts: [x.script], command: '' } }
    : { text: t(`auto.tpl.${x.id}.text` as MsgKey) }),
})
