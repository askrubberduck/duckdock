import type { Automations } from '../../client/automation-reads.ts'
import {
  autoGroups,
  autoLine,
  autoNeeds,
  autoNote,
  blindText,
  type AutoRow,
  eventsOf,
  eventTime,
  eventWord,
  type HostRun,
  hostsText,
  howText,
  nextText,
  placeText,
  type Repo,
  reposOf,
  rowEnd,
  runWord,
  taskHead,
  taskText,
  there,
} from '../../client/automations.ts'
import { autoBot, healthText, lackText } from '../../client/bots.ts'
import { AUTO_LOOK } from '../../client/look.ts'
import {
  draftOf,
  ended,
  goneMeta,
  noRoom,
  noteMeta,
  type Notes,
  notesView,
  sizeText,
  termOf,
} from '../../client/notes.ts'
import { type Key, key } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import { type Automation, type AutomationId, botOf, type Note, NOTE_KINDS, type SessionId } from '../../protocol.ts'
import { C } from '../views.tsx'
import { type Cell, closeBoth, grouped, heading, type Item, note, type Run, type SetPop } from './pop.ts'
import { line } from './usage.ts'

type AutoModel = {
  autos: Automations
  source: string // the kits' source, by name
  hosts: HostState[]
  open?: AutomationId // the one shown; none: the list
  runs: HostRun[] // its journal
  memory?: { host: string; notes: Notes } // what it remembers, on its first host; none: it remembers nothing
  wide: number // a wrapped text's width
}
type AutoActions = {
  start: (r: AutoRow) => Promise<unknown>
  turn: (a: Automation) => Promise<unknown>
  put: (a: Automation) => Promise<unknown>
  remove: (id: AutomationId) => Promise<unknown>
  openChat: (k: Key) => unknown
  clock: () => number
  run: Run
  setPop: SetPop
}

// /automations: the list by what needs the human, enter opens one; then its facts, its task whole and its journal,
// where enter on a run opens its chat. What it remembers has keys of its own (noteRows). r: run now; o: on or off, for a draft only where its task is shown; d: delete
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
  ...(!r.a.draft && !botOf(r.a) && { r: () => (pin(r, a), a.run(a.start(r))) }),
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
        [`  ${rowEnd(r)}`, autoNeeds(r) ? C[role] : C.dim],
      ],
      [[`  ${autoLine(r.a, reposOf(m.hosts), hostsOf(r, m))}`, C.dim]],
    ],
    keys: keysOf(r, m, a, false),
    run: () => a.setPop({ k: 'menu', kind: 'automations', auto: r.a.id, title: r.a.name, q: '', idx: 0 }),
  }
}

function sheet(r: AutoRow, m: AutoModel, a: AutoActions): Item[] {
  const repos = reposOf(m.hosts),
    runs = m.runs.length ? m.runs : r.runs, // the list's own until the journal lands
    events = eventsOf(runs),
    { glyph, role } = AUTO_LOOK[r.state],
    bot = autoBot(r.a, r.hosts[0], m.autos.bots)
  const text = (s: string, fg?: string) =>
    Bun.wrapAnsi(s, m.wide, { hard: true, trim: false })
      .split('\n')
      .map((x) => line(x, fg))
  const chat = (host: string, id: SessionId | undefined) =>
    id && m.hosts.find((h) => h.name === host)?.sessions.some((s) => s.id === id) ? key(host, id) : undefined
  const opens = (k: Key | undefined) => (k ? { keep: true, run: () => a.openChat(k) } : undefined)
  const drafter = m.hosts.map((h) => chat(h.name, r.a.draft)).find(Boolean),
    bad = autoNeeds(r) ? r.why : undefined
  const out: Item[] = [
    line(`${glyph} ${t(`auto.state.${r.state}`)}`, C[role]),
    ...(autoNeeds(r) ? text(autoNote(r.state), C.dim) : []),
    ...(bad?.note ? text(bad.note, C.err) : []),
    ...(drafter ? [{ left: t('auto.draftChat'), right: '', ...opens(drafter) }] : []),
    ...[autoLine(r.a, repos, hostsOf(r, m)), nextText(r)].filter(Boolean).flatMap((x) => text(x)),
    ...(bot?.lack ? text(lackText(bot.lack, bot.kind), C.warn) : bot?.bot ? text(healthText(bot.bot)) : []),
    ...(r.blind ? text(blindText(r), C.warn) : []),
    heading(taskHead(r.a)),
    ...(taskText(r.a) ? text(taskText(r.a)) : []),
    ...(howText(r.a) ? text(howText(r.a), C.dim) : []),
    ...(r.a.draft || r.a.action.kind !== 'chat' ? [] : noteRows(r, m, a, text)),
    ...(r.a.draft
      ? []
      : [
          heading(t('auto.log')),
          ...(events.length ? [] : [line(t('auto.logNone'), C.dim)]),
          ...events.flatMap((e): Item[] => {
            const { word, look } = eventWord(e),
              { by } = e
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
            return e.n > 1
              ? [head]
              : [head, ...there(e.runs).map((x) => runRow(x, repos, opens(chat(x.host, x.session))))]
          }),
        ]),
  ]
  const keys = { ...keysOf(r, m, a, true), ...memoryKeys(r, m, a) }
  return out.map((x) => (x.head ? x : { ...x, keys: { ...keys, ...x.keys } }))
}
// The notes by kind, then those that are gone: e changes one, d removes it (y), u brings one back.
function noteRows(r: AutoRow, m: AutoModel, a: AutoActions, text: (s: string, fg?: string) => Item[]): Item[] {
  const { memory } = m,
    title = t('notes.title'),
    foot = text(t('tui.notes.keys', { state: t(r.a.memory ? 'tui.on' : 'tui.off') }), C.dim)
  if (!r.a.memory) return [heading(title), ...text(t('notes.off'), C.dim), ...foot]
  if (!memory) {
    // its hosts are not known yet, and one that is offline never says its id
    const off = m.hosts.find((x) => !x.connected)
    return [heading(title), ...text(off ? t('notes.away', { host: off.name }) : t('common.loading'), C.dim)]
  }
  const { host, notes } = memory,
    all = notes.v?.notes ?? [],
    { groups, gone } = notesView(all)
  const row = (word: string, x: Note, meta: string, fg: string, keys: Item['keys']): Item => ({
    left: x.text,
    right: '',
    keep: true,
    lines: [
      ...text(x.text.replace(/\s+/g, ' ')).map((l, n): Cell[] => [
        [n ? '  ' : `${word}  `, C.dim],
        [l.left, fg],
      ]),
      [[`  ${meta}`, C.dim]],
    ],
    keys,
  })
  const drop = (x: Note) => () =>
    a.setPop((p) => ({
      k: 'choose',
      text: t('notes.removeAsk'),
      at: a.clock(),
      opts: { y: () => notes.forget(x.id) },
      up: p ?? undefined,
    }))
  return [
    heading([r.hosts.length > 1 ? `${title}: ${host}` : title, ...(notes.v ? [sizeText(all)] : [])].join(' · ')),
    ...(notes.up ? [] : text(t('notes.away', { host }), C.warn)),
    ...(notes.err ? text(notes.err, C.err) : []),
    ...(notes.up && !notes.v && !notes.err ? text(t('common.loading'), C.dim) : []),
    ...(notes.v && !groups.length
      ? text(t(r.a.sources[0]?.kind === 'forge' ? 'notes.noneRead' : 'notes.noneHint'), C.dim)
      : []),
    ...groups.flatMap(({ kind, xs }) =>
      xs.map((x) =>
        row(t(`notes.kind.${kind}`), x, noteMeta(x, host), C.text, {
          e: () => write(a, notes, kind, x),
          d: drop(x),
        }),
      ),
    ),
    ...gone.map((x) =>
      row(
        t('notes.goneHead'),
        x,
        goneMeta(x, all),
        C.dim,
        // d is not the automation's here: the note is gone already
        { d: () => {}, ...(!ended(x) && { u: () => a.run(notes.restore(x.id)) }) },
      ),
    ),
    ...foot,
  ]
}
// a: a new note, its kind first; m: the memory on or off.
const memoryKeys = (r: AutoRow, { memory, autos: { live } }: AutoModel, a: AutoActions): Item['keys'] =>
  r.a.draft || r.a.action.kind !== 'chat'
    ? {}
    : {
        ...(live && { m: () => a.run(a.put({ ...r.a, memory: !r.a.memory })) }),
        ...(memory?.notes.v && {
          a: () =>
            a.setPop((p) => ({
              k: 'choose',
              text: t('notes.kind'),
              note: t('notes.kindsNote'),
              at: a.clock(),
              hint: NOTE_KINDS.map((k, n) => `${n + 1} ${t(`notes.kind.${k}`)}`).join(' · '),
              opts: Object.fromEntries(NOTE_KINDS.map((k, n) => [String(n + 1), () => write(a, memory.notes, k)])),
              up: p ?? undefined,
            })),
        }),
      }
const write = (a: AutoActions, notes: Notes, kind: Note['kind'], was?: Note) => {
  const old = was?.text.replace(/\s+/g, ' ') ?? '' // one line: saved as it is, it would lose the note's lines
  a.setPop((p) => ({
    k: 'rename',
    text: t(`notes.kind.${kind}`),
    q: old,
    note: t('notes.hint'),
    up: p ?? undefined,
    save: async (text) => {
      const full = noRoom(notes.v?.notes ?? [], text, was?.id)
      if (full) throw new Error(full)
      if (text.trim() && text !== old) await notes.put(draftOf(kind, text, termOf(was), was))
      if (!was) a.setPop(closeBoth)
    },
  }))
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
    ...(x.unsent ? [[[`    ${t('auto.unsent')}`, C.warn] as Cell]] : []),
    ...(x.note ? [[[`    ${x.note.trim().split('\n').at(-1)!}`, C.dim] as Cell]] : []),
  ],
  ...open,
})
