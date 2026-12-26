import type { Automations } from '../../client/automation-reads.ts'
import { inText, scheduleText } from '../../client/automation-when.ts'
import {
  autoFacts,
  autoGroups,
  autoNeeds,
  autoNote,
  type AutoRow,
  eventsOf,
  eventTime,
  eventWord,
  type HostRun,
  hostsText,
  placeText,
  type Repo,
  reposOf,
  runWord,
  taskText,
} from '../../client/automations.ts'
import { AUTO_LOOK } from '../../client/look.ts'
import { type Key, key } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import type { Automation, AutomationId, SessionId } from '../../protocol.ts'
import { C } from '../views.tsx'
import { type Cell, grouped, heading, type Item, note, type Run, type SetPop } from './pop.ts'
import { line } from './usage.ts'

type AutoModel = {
  autos: Automations
  source: string // the kits' source, by name
  hosts: HostState[]
  open?: AutomationId // the one shown; none: the list
  runs: HostRun[] // its journal
  wide: number // a wrapped text's width
}
type AutoActions = {
  start: (r: AutoRow) => Promise<unknown>
  turn: (a: Automation) => Promise<unknown>
  remove: (id: AutomationId) => Promise<unknown>
  openChat: (k: Key) => unknown
  clock: () => number
  run: Run
  setPop: SetPop
}

// /automations: the list by what needs the human, enter opens one; then its facts, its task whole and its journal,
// where enter on a run opens its chat. r: run now; o: on or off, for a draft only where its task is shown; d: delete
// (y). A source that is down leaves r alone. The app has the form.
export function automationsItems(m: AutoModel, a: AutoActions): Item[] {
  const { rows, live, err } = m.autos
  if (!rows) return [note(err || t('common.loading'), err ? C.err : C.dim)]
  const row = m.open && rows.find((r) => r.a.id === m.open)
  const away = live ? [] : [note(t('auto.away', { host: m.source }), C.warn)]
  if (m.open) return row ? [...away, ...sheet(row, m, a)] : [note(t('auto.none'))]
  if (!rows.length) return [...away, note(t('tui.auto.none'))]
  return [
    ...away,
    ...grouped(autoGroups(rows).map((g) => [t(`auto.group.${g.k}`), g.rows.map((r) => listRow(r, m, a))])),
  ]
}

// The cursor stays on the row that a key changed: it may move to another group.
const pin = (r: AutoRow, a: AutoActions) => a.setPop((p) => (p?.k === 'menu' ? { ...p, sel: r.a.id } : p))
const keysOf = (r: AutoRow, { autos: { live } }: AutoModel, a: AutoActions, shown: boolean): Item['keys'] => ({
  ...(!r.a.draft && { r: () => (pin(r, a), a.run(a.start(r))) }),
  ...(live && {
    ...((shown || !r.a.draft) && { o: () => (pin(r, a), a.run(a.turn(r.a))) }),
    d: () =>
      a.setPop((p) => ({
        k: 'choose',
        text: t('auto.removeAsk', { name: r.a.name }),
        at: a.clock(),
        // the one shown is gone: back to the list
        opts: { y: () => a.remove(r.a.id).then(() => shown && a.setPop(p?.up ?? null)) },
        up: p ?? undefined,
      })),
  }),
})
const hostsOf = (r: AutoRow, { autos }: AutoModel) => hostsText(r.a, autos.machines, autos.groups)

function listRow(r: AutoRow, m: AutoModel, a: AutoActions): Item {
  const { glyph, role } = AUTO_LOOK[r.state]
  return {
    id: r.a.id,
    left: r.a.name,
    right: '',
    lines: [
      [
        [`${glyph} `, C[role]],
        [r.a.name, C.text],
        ...(!autoNeeds(r) && r.next
          ? [[`  ${inText(r.next)}`, C.dim] as Cell]
          : [[`  ${t(`auto.state.${r.state}`)}`, C[role]] as Cell]),
      ],
      [[`  ${scheduleText(r.a)} · ${hostsOf(r, m)}`, C.dim]],
    ],
    keys: keysOf(r, m, a, false),
    run: () => a.setPop({ k: 'menu', kind: 'automations', auto: r.a.id, title: r.a.name, q: '', idx: 0 }),
  }
}

function sheet(r: AutoRow, m: AutoModel, a: AutoActions): Item[] {
  const repos = reposOf(m.hosts),
    runs = m.runs.length ? m.runs : r.runs, // the list's own until the journal lands
    events = eventsOf(runs),
    { glyph, role } = AUTO_LOOK[r.state]
  const text = (s: string, fg?: string) =>
    Bun.wrapAnsi(s, m.wide, { hard: true, trim: false })
      .split('\n')
      .map((x) => line(x, fg))
  const chat = (host: string, id: SessionId | undefined) =>
    id && m.hosts.find((h) => h.name === host)?.sessions.some((s) => s.id === id) ? key(host, id) : undefined
  const opens = (k: Key | undefined) => (k ? { keep: true, run: () => a.openChat(k) } : undefined)
  const drafter = m.hosts.map((h) => chat(h.name, r.a.draft)).find(Boolean),
    bad = r.state === 'hold' || r.state === 'error' ? runs.find((x) => x.look === 'error' && x.note) : undefined
  const out: Item[] = [
    line(`${glyph} ${t(`auto.state.${r.state}`)}`, C[role]),
    ...(autoNeeds(r) ? text(autoNote(r.state), C.dim) : []),
    ...(bad?.note ? text(bad.note, C.err) : []),
    ...(drafter ? [{ left: t('auto.draftChat'), right: '', ...opens(drafter) }] : []),
    ...autoFacts(r, events[0], hostsOf(r, m), repos).flatMap(([k, v]) => text(`${k}: ${v}`)),
    heading(t(`auto.task.${r.a.action.kind}`)),
    ...text(taskText(r.a)),
    ...(r.a.draft
      ? []
      : [
          heading(t('auto.log')),
          ...(events.length ? [] : [line(t('auto.logNone'), C.dim)]),
          ...events.flatMap((e): Item[] => {
            const { word, look } = eventWord(e),
              by = t(e.manual ? 'auto.byHand' : 'auto.bySchedule')
            const head: Item = {
              left: by,
              right: '',
              keep: true,
              lines: [
                [
                  [eventTime(e), C.text],
                  [`  ${by}  `, C.dim],
                  [e.n > 1 ? `${word} · ${tn('auto.times', e.n)}` : word, look ? C[AUTO_LOOK[look].role] : C.text],
                ],
              ],
            }
            return e.n > 1 ? [head] : [head, ...e.runs.map((x) => runRow(x, repos, opens(chat(x.host, x.session))))]
          }),
        ]),
  ]
  const keys = keysOf(r, m, a, true)
  return out.map((x) => (x.head ? x : { ...x, keys }))
}
const runRow = (x: HostRun, repos: readonly Repo[], open: Pick<Item, 'run'> | undefined): Item => ({
  left: x.host,
  right: '',
  keep: true,
  lines: [
    [
      [`  ${x.host} / ${placeText(x.place, repos)}  `, C.dim],
      [runWord(x), C[AUTO_LOOK[x.look].role]],
      ...(x.ticket ? [[`  ${x.ticket}`, C.dim] as Cell] : []),
      ...(open ? [[`  ${t('auto.openChat')}`, C.link] as Cell] : []),
    ],
    ...(x.note ? [[[`    ${x.note.trim().split('\n').at(-1)!}`, C.dim] as Cell]] : []),
  ],
  ...open,
})
