// /factory: the app's Factory page in monospace, by client/factory/page.ts. The field on top with the foreman's last answer,
// what needs the human, what goes on, what is put off and what got done. factoryBlocks says what shows; the layout cuts it
// to the screen and the items carry out the keys.
import { didLine, stepLabel } from '../../client/bots/talk.ts'
import { fieldFor, fieldHint, fieldOf, giveTask } from '../../client/factory/field.ts'
import { undoDid } from '../../client/factory/foreman-did.ts'
import { itemWorkspace } from '../../client/factory/lane.ts'
import type { HostTalk, useLineTalk } from '../../client/factory/line-talk.ts'
import {
  calm,
  chatOn,
  detailsOf,
  factoryPage,
  type PageAct,
  type PageDo,
  type PageNeed,
  type PageOn,
  type PageRow,
  press,
  releaseNotes,
} from '../../client/factory/page.ts'
import { readFactory } from '../../client/factory/reads.ts'
import { factoryScreen, projectName, type ScreenProject } from '../../client/factory/screen.ts'
import { trimDollars } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { key, state, type Key } from '../../client/store.ts'
import { fmtTime } from '../../client/time.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { Duration } from '../../lib/time.ts'
import type { Params, ProjectId, Result, Session, WorkspaceId } from '../../protocol.ts'
import { writesDoc } from '../ticket-page.ts'
import { C } from '../views.tsx'
import { cutCells, segW } from './factory-term.ts'
import { numbered } from './notes.ts'
import type { Cell, Item, Pop, Run, SetPop } from './pop.ts'

// What the human opened on the page; proj: the one project shown (host/id); open: whose details show; top: how far they
// are scrolled.
export type FactoryUi = { proj?: string; open?: string; off?: true; done?: true; top?: number }
type Talk = Pick<ReturnType<typeof useLineTalk>, 'v' | 'err' | 'busy'>
export type FactoryModel = {
  fac: Record<string, Result<'factory.list'>> // by host
  hosts: readonly string[] // the connected ones
  sessionsOf: (host: string) => readonly Session[]
  ui: FactoryUi
  talk: Talk
  cols: number
  lines: number
  now: number
  sel?: string
}

const screenOf = ({ fac, hosts, sessionsOf, ui }: Pick<FactoryModel, 'fac' | 'hosts' | 'sessionsOf' | 'ui'>) =>
  factoryScreen(
    fac,
    {
      connected: hosts,
      projectsOf: (host) => state.hosts.find((h) => h.name === host)?.projects ?? [],
      sessionsOf,
    },
    { project: ui.proj },
  )

// A part of the page: its lines; with an id, one that the keys stop at.
type Step =
  | { label: string; x: HostTalk; a: Omit<Params<'factory.chat_do'>, 'id'> }
  | { label: string; again: HostTalk }
type Block = { lines: Cell[][]; id?: string } & {
  need?: PageNeed
  row?: PageRow
  fold?: 'off' | 'done'
  step?: Step
}

const wrap = (s: string, w: number, fg: string, pre: Cell = ['  ', C.dim]): Cell[][] =>
  s
    ? Bun.wrapAnsi(s.replace(/\s+/g, ' '), Math.max(8, w - segW([pre])), { hard: true })
        .split('\n')
        .map((l): Cell[] => [pre, [l, fg]])
    : []
const flat = (s: string) => s.replace(/\s+/g, ' ')
// left, and right at the line's end; the left gives way.
function ends(left: Cell[], right: Cell[], w: number): Cell[] {
  const room = w - segW(right) - 2,
    l = cutCells(left, room)
  return [...l, [' '.repeat(Math.max(2, w - segW(l) - segW(right))), C.dim], ...right]
}
const keysLine = (xs: readonly (readonly [string, string])[]): Cell[] =>
  xs.flatMap(([k, label], n): Cell[] => [
    ...(n ? [['   ', C.dim] satisfies Cell] : []),
    [`${k} `, C.accentText],
    [label, C.text],
  ])

const mainOf = (x: PageNeed | PageRow) => ('acts' in x ? x.acts.find((a) => a.main) : x.act)
// b: the act that sends the work back with a note.
const backOf = (x: PageNeed | PageRow) =>
  [...('acts' in x ? x.acts : []), ...x.menu].find((a) => a.words && a.id !== 'escape')

function details(x: Pick<PageRow, 'k' | 'p' | 'i'>, w: number): Cell[][] {
  const d = detailsOf(x),
    head = (s: string): Cell[] => [
      ['    ', C.dim],
      [s, C.dim, 'b'],
    ],
    pre: Cell = ['      ', C.dim]
  return [
    ...(d.brief ? [head(t('factory.page.brief'))] : []),
    ...d.brief.split('\n').flatMap((l) => wrap(l, w, C.text, pre)),
    ...(d.checked.length || d.notes ? [head(t('factory.page.checked'))] : []),
    ...d.checked.flatMap((c) => [
      ...wrap(c.text, w, C.text, [
        `    ${c.ok === null ? '·' : c.ok ? '✓' : '✕'} `,
        c.ok === null ? C.faint : c.ok ? C.ok : C.err,
      ]).map((l, n): Cell[] => (n ? [pre, l[1]!] : l)),
      ...wrap(c.proof ?? '', w, C.dim, pre),
    ]),
    ...wrap(d.notes, w, C.dim, pre),
    ...(d.did.length ? [head(t('factory.page.decided'))] : []),
    ...d.did.flatMap(({ x }) => [
      ...wrap([x.what, x.note].filter(Boolean).join(' · '), w, C.text, pre),
      ...wrap(x.quote ? `${x.quote.by}: ${x.quote.text}` : '', w, C.dim, pre),
    ]),
    head(t('factory.page.steps')),
    ...d.steps.map((s): Cell[] => [pre, [`${fmtTime(s.ts)}  `, C.dim], [flat(s.text), s.bad ? C.err : C.text]]),
    head(t('factory.page.spent')),
    ...wrap(d.cost, w, C.text, pre),
  ]
}

// Its row's id is not its task's: an answered task that goes on below takes no selection, so no second key, with it.
const needId = (n: PageNeed) => `need/${n.k}`
// A need: one line, or whole where it is selected.
function needLines(n: PageNeed, m: FactoryModel, w: number): Cell[][] {
  const sel = m.sel === needId(n),
    from: Cell[] = [[flat([n.from, n.title].filter(Boolean).join('  ')), C.dim]],
    bar: Cell = ['▌ ', C.accentText]
  if (!sel)
    return [
      ends(
        [
          ['  ', C.dim],
          [flat(n.q), C.text],
        ],
        cutCells(from, Math.floor(w / 3)),
        w,
      ),
    ]
  const main = mainOf(n),
    back = backOf(n),
    keys: [string, string][] = [
      ...n.answers.map((a, x): [string, string] => [String(x + 1), a.label]),
      ...(n.own ? [['a', n.own.label] as [string, string]] : []),
      ...(main ? [['y', main.label] as [string, string]] : []),
      ...(back ? [['b', back.label] as [string, string]] : []),
    ]
  const q = wrap(n.q, Math.max(20, Math.floor((w * 2) / 3)), C.text, bar).map((l): Cell[] => [
    l[0]!,
    [(l[1] as Cell)[0], C.text, 'b'],
  ])
  return [
    ends(q[0] ?? [bar], cutCells(from, Math.floor(w / 3) - 2), w),
    ...q.slice(1),
    ...wrap(n.why, w, C.dim, bar),
    // an answer's own line where it says more than its label
    ...(n.answers.some((a) => a.tip)
      ? n.answers.flatMap((a, x) => wrap(`${x + 1} ${a.label} · ${a.tip ?? ''}`, w, C.dim, bar))
      : []),
    ...(keys.length ? [[bar, ...keysLine(keys)]] : []),
    ...(m.ui.open === needId(n)
      ? n.detail === 'release'
        ? releaseNotes(n.p!).flatMap((s) => wrap(s, w, C.text, ['    – ', C.dim]))
        : n.i
          ? details({ k: n.k, p: n.p!, i: n.i }, w)
          : []
      : []),
  ]
}
function rowLines(x: PageRow, m: FactoryModel, w: number): Cell[][] {
  const sel = m.sel === x.k,
    tail: Cell =
      x.run !== undefined ? [' ', C.dim, 'since', x.run, true] : [x.at === undefined ? '' : fmtTime(x.at), C.dim],
    tailW = 14,
    infoW = Math.min(52, Math.floor(w * 0.45)),
    info = cutCells([[flat([x.from, x.say].filter(Boolean).join('  ')), C.dim]], infoW),
    left = cutCells(
      [
        [sel ? '› ' : '  ', C.accentText, 'b'],
        ...(x.run !== undefined ? [['● ', C.ok] satisfies Cell] : []),
        sel ? [flat(x.title), C.text, 'b'] : [flat(x.title), C.text],
      ],
      w - infoW - tailW - 2,
    )
  return [
    [
      ...left,
      [' '.repeat(Math.max(1, w - infoW - tailW - segW(left))), C.dim],
      ...info,
      [' '.repeat(Math.max(1, infoW - segW(info) + 1)), C.dim],
      tail,
    ],
    // the whole reason, and the way on
    ...(sel && x.act
      ? [
          ...wrap(x.say, w, C.dim, ['    ', C.dim]),
          [['    ', C.dim], ...keysLine([['y', x.act.label]])] satisfies Cell[],
        ]
      : []),
    ...(m.ui.open === x.k ? details(x, w) : []),
  ]
}

const SAID = Duration.Hour // the last answer stays under the field for a while: it may offer a step
function saidBlocks({ talk, now }: FactoryModel, w: number, projects: readonly ScreenProject[]): Block[] {
  const x = talk.v?.lines.at(-1),
    bar: Cell = ['│ ', C.faint],
    err = talk.err ? [{ lines: wrap(talk.err, w, C.err) }] : []
  if (!x || now - x.ts > SAID) return err
  const of = projects.find((p) => p.id === x.order?.project),
    scope = projects.length > 1 ? (of ? `${projectName(projects, of)}. ` : `${t('factory.chat.keep.all')} `) : ''
  const steps: Step[] = [
    ...(x.state === 'failed' ? [{ label: t('factory.chat.again'), again: x }] : []),
    // a task's own question is on its card below
    ...x.acts.flatMap(({ do: d, title, project, key, seen }): Step[] =>
      d === 'open' ? [] : [{ label: stepLabel({ do: d, title }), x, a: { do: d, project, key, seen } }],
    ),
    ...(x.order?.state === 'open'
      ? [
          { label: `${t('factory.chat.keep.yes')}: ${x.order.text}`, x, a: { do: 'keep' as const } },
          { label: t('factory.chat.keep.no'), x, a: { do: 'leave' as const } },
        ]
      : []),
  ]
  return [
    {
      lines: [
        [],
        ...wrap(x.ask, w, C.dim, bar),
        ...wrap(
          x.state === 'asked' ? t('factory.chat.wait') : x.state === 'failed' ? t('factory.chat.failed') : x.say,
          w,
          x.state === 'failed' ? C.err : x.state === 'asked' ? C.dim : C.text,
          bar,
        ),
        ...wrap(x.did ? didLine(x.did) : '', w, C.text, bar),
        ...wrap(x.order?.state === 'open' ? `${t('factory.chat.keep.q')} ${scope}` : '', w, C.dim, bar),
        ...wrap(x.order?.state === 'kept' ? t('factory.chat.kept', { text: x.order.text }) : '', w, C.dim, bar),
      ],
    },
    ...steps.map((step, n): Block => ({ id: `say/${x.host}/${x.id}/${n}`, step, lines: [] })),
    ...err,
  ]
}

function factoryBlocks(m: FactoryModel) {
  const w = m.cols - 4,
    s = screenOf(m),
    page = factoryPage(s, m.now),
    title = (name: string, n?: number): Cell[] => [
      [name, C.text, 'b'],
      ...(n === undefined ? [] : [[` ${n}`, C.dim] satisfies Cell]),
    ]
  const empty = !m.hosts.length ? t('foreman.noHosts') : s.none ? t('factory.emptyHow') : ''
  const rows = (xs: readonly PageRow[]) => xs.map((row): Block => ({ id: row.k, row, lines: rowLines(row, m, w) }))
  const fold = (id: 'off' | 'done', name: string, n: number, body: () => Block[]): Block[] =>
    n
      ? [
          { lines: [[]] },
          {
            id,
            fold: id,
            lines: [
              [
                [m.sel === id ? '› ' : '  ', C.accentText, 'b'],
                [`${m.ui[id] ? '▾' : '▸'} ${name} ${n}`, m.sel === id ? C.text : C.dim],
              ],
            ],
          },
          ...(m.ui[id] ? body() : []),
        ]
      : []
  const quiet = calm(page)
  const blocks: Block[] = empty
    ? [{ lines: [[], ...wrap(empty, w, C.dim)] }]
    : [
        ...saidBlocks(
          m,
          w,
          s.every.filter((p) => p.config),
        ).map((b) =>
          b.step
            ? {
                ...b,
                lines: [
                  [
                    [m.sel === b.id ? '› ' : '  ', C.accentText, 'b'] satisfies Cell,
                    [flat(b.step.label), C.text] satisfies Cell,
                  ],
                ],
              }
            : b,
        ),
        { lines: [[]] },
        ...(page.needs.length
          ? [
              {
                lines: [
                  [
                    [t('factory.page.needs'), C.text, 'b'],
                    [` ${page.needs.length}`, C.accentText],
                  ] satisfies Cell[],
                ],
              },
              ...page.needs.map((need): Block => ({ id: needId(need), need, lines: needLines(need, m, w) })),
            ]
          : [{ lines: [title(quiet.title), ...wrap(quiet.text, w, C.dim, ['', C.dim])] }]),
        ...(page.doing.length + page.queue.length
          ? [
              {
                lines: [[], title(t(page.stopped ? 'factory.page.stopped' : 'factory.page.doing'), page.doing.length)],
              },
              ...rows(page.doing),
              ...(page.queue.length
                ? [
                    {
                      lines: [
                        [
                          ['  ', C.dim],
                          [t('factory.page.next'), C.dim],
                        ] satisfies Cell[],
                      ],
                    },
                  ]
                : []),
              ...rows(page.queue),
            ]
          : []),
        ...fold('off', t('factory.page.off'), page.off.length + page.ideas.length, () => [
          ...rows(page.off),
          ...(page.ideas.length
            ? [
                {
                  lines: [
                    [
                      ['  ', C.dim],
                      [t('factory.page.ideas'), C.dim],
                    ] satisfies Cell[],
                  ],
                },
              ]
            : []),
          ...rows(page.ideas),
        ]),
        ...fold('done', t('factory.page.done'), page.done.length, () => rows(page.done)),
      ]
  const picked = s.every.find((p) => `${p.host}/${p.id}` === m.ui.proj)
  const scope =
    s.every.length > 1 ? (picked ? projectName(s.every, picked) : t('factory.page.all')) : (s.every[0]?.name ?? '')
  return {
    s,
    page,
    blocks,
    head: [
      ends([[scope, C.dim]], s.every.some((p) => p.config) ? [[page.week, C.dim]] : [], w),
      ...(page.stopped ? [cutCells([[t('factory.page.paused'), C.warn]], w)] : []),
      [],
      [
        ['/ ', C.accentText],
        [t('factory.page.ask'), C.dim],
      ],
    ] satisfies Cell[][] as Cell[][],
  }
}

// The page's rows in its frame (cols − 4 wide, lines − 4 high): the head stays, the selected part is in view.
export function factoryLayout(m: FactoryModel) {
  const { blocks, head, page } = factoryBlocks(m),
    w = m.cols - 4,
    tall = Math.max(4, m.lines - 4 - head.length),
    at = blocks.findIndex((b) => !!b.id && b.id === m.sel),
    above = blocks.slice(0, Math.max(0, at)).reduce((n, b) => n + b.lines.length, 0),
    size = at < 0 ? 1 : blocks[at]!.lines.length,
    body = blocks.flatMap((b) => b.lines)
  // all of the selected part, its start first where it is taller than the room; top scrolls such a one
  const over = Math.max(0, size - tall),
    start = size >= tall ? above + Math.min(over, m.ui.top ?? 0) : above - Math.floor((tall - size) / 2),
    from = Math.max(0, Math.min(Math.max(0, body.length - tall), start))
  return {
    stopped: page.stopped,
    rows: [...head, ...body.slice(from, from + tall)].map((l) => cutCells(l, w)),
  }
}

export type FactoryActions = {
  setPop: SetPop
  call: Client['call']
  run: Run
  ask: (text: string, again?: HostTalk) => Promise<boolean>
  step: (x: HostTalk, a: Omit<Params<'factory.chat_do'>, 'id'>) => Promise<boolean>
  create: (d: { title: string; body: string }, origin: string) => Promise<string>
  halt: (projects: readonly ScreenProject[], on: boolean) => unknown
  tabTo: (k: Key | undefined) => unknown
  changesOf: (host: string, ws: WorkspaceId) => unknown // a workspace's changes (its branch against its base)
  openLink: (url: string, host: string) => unknown
  openSettings: (host: string) => unknown
  showTicket: (
    k: string,
    origin?: string,
    start?: () => unknown,
    line?: { host: string; project: ProjectId },
  ) => Promise<unknown>
}

const isPage = (p: Pop | null | undefined): p is Extract<Pop, { k: 'menu' }> => p?.k === 'menu' && p.kind === 'factory'
// The page under whatever is open over it: what a press opens goes back to it.
const pageUnder = (p: Pop | null | undefined): Pop | undefined => (!p || isPage(p) ? (p ?? undefined) : pageUnder(p.up))
const setUi = (a: Pick<FactoryActions, 'setPop'>, f: (u: FactoryUi) => FactoryUi) =>
  a.setPop((p) => (isPage(p) ? { ...p, fac: f(p.fac ?? {}) } : p))
const over = (a: Pick<FactoryActions, 'setPop'>, next: Pop) => a.setPop((p) => ({ ...next, up: pageUnder(p) }))

type On = PageOn & Pick<PageRow, 'menu' | 'from' | 'title'> & { q?: string }
const hostOf = (x: PageOn) => x.p?.host ?? x.other!.host
const sending = new Set<string>() // whose press is under way: a second key waits for its answer

function acts(m: FactoryModel, a: FactoryActions) {
  const sent = (x: On, act: PageAct, d: Exclude<PageDo, { open: unknown }>) => {
    if (sending.has(x.k)) return Promise.resolve()
    sending.add(x.k)
    return press(a.call, x, d)
      .then(() => void (act.done && notify(act.done, 'ok')))
      .finally(() => {
        sending.delete(x.k)
        void readFactory(a.call, hostOf(x)).catch(() => {})
      })
  }
  const places = {
    chat: (x: PageOn) => {
      const c = chatOn(m.sessionsOf(hostOf(x)), x)
      if (c) (a.setPop(null), a.tabTo(key(hostOf(x), c.id)))
    },
    ticket: ({ p, i }: PageOn) =>
      a.run(a.showTicket(i!.key, p!.origin ?? undefined, undefined, { host: p!.host, project: p!.id })),
    pr: (x: PageOn) => a.openLink(x.i!.pr!.url, hostOf(x)),
    settings: (x: PageOn) => a.openSettings(hostOf(x)),
  }
  const go = (x: On, act: PageAct) => {
    const d = act.words ? null : act.go('')
    if (act.words)
      return over(a, {
        k: 'rename',
        text: `${x.from ? `${x.from}: ` : ''}${act.words.label}`,
        q: '',
        note: x.q,
        save: (words) => {
          const d = words.trim() || !act.words!.needed ? act.go(words) : null
          return d && !('open' in d) ? sent(x, act, d) : Promise.reject(new Error(act.words!.label))
        },
      })
    if (d && 'open' in d) return places[d.open](x)
    const send = () => a.run(sent(x, act, d as Exclude<PageDo, { open: unknown }>))
    if (act.sure) return over(a, { k: 'choose', text: act.sure.text, at: Date.now(), opts: { y: () => void send() } })
    return send()
  }
  return { go, places }
}

// m: what else there is to do with a task, its chat and ticket first.
function menuOf(x: On & { acts?: PageAct[] }, m: FactoryModel, a: FactoryActions): Item[] {
  const { go } = acts(m, a),
    { i, p } = x,
    all = [...(x.acts ?? []).filter((y) => !y.main), ...x.menu].filter(
      (y) => y.id !== 'chat' || chatOn(m.sessionsOf(hostOf(x)), x),
    ),
    ws = i && itemWorkspace(p!.host, i)
  const undos = i
    ? detailsOf({ k: x.k, p: p!, i }).did.flatMap(({ d, x: did }): Item[] => {
        const undo = (text?: string) =>
          undoDid(a.call, p!.host, d, text).finally(() => void readFactory(a.call, p!.host).catch(() => {}))
        return did.undo
          ? [
              {
                left: `${did.undo}: ${did.what}`,
                right: '',
                run: () =>
                  d.undo === 'answer'
                    ? over(a, { k: 'rename', text: t('foreman.did.right'), q: '', save: (y) => undo(y.trim()) })
                    : a.run(undo()),
              },
            ]
          : []
      })
    : []
  return [
    ...(ws
      ? [{ left: t('factory.page.changes'), right: '', run: () => (a.setPop(null), a.changesOf(p!.host, ws.id)) }]
      : []),
    // y takes the rows as they were proposed
    ...(i?.writes?.some((y) => y.changed)
      ? [
          {
            left: t('factory.page.applyAll'),
            right: '',
            run: () =>
              go(x, {
                ...{ id: 'goAll', label: t('factory.page.applyAll') },
                go: () => ({ told: { do: 'go', rows: i.writes!.map((_, n) => n) } }),
              }),
          },
        ]
      : []),
    ...all.map((y): Item => ({ left: y.label, right: '', ...(y.danger && { fg: C.err }), run: () => go(x, y) })),
    ...undos,
  ]
}

// The page's rows for the key router (pop-keys.ts): enter opens, the letters are the row's own.
export function factoryItems(m: FactoryModel, a: FactoryActions): Item[] {
  const { go } = acts(m, a),
    { blocks } = factoryBlocks(m),
    first = blocks.find((b) => b.need ?? b.row)?.id,
    toggle = (k: string) => setUi(a, (u) => ({ ...u, open: u.open === k ? undefined : k, top: undefined }))
  return blocks.flatMap((b): Item[] => {
    const { id, need, row, step } = b
    if (!id) return []
    const base = { id, left: id, right: '', keep: true, ...(id === first && { cur: true }) }
    if (b.fold) {
      const f = b.fold
      return [{ ...base, run: () => setUi(a, (u) => ({ ...u, [f]: u[f] ? undefined : true })) }]
    }
    if (step)
      return [
        {
          ...base,
          run: () => void a.run('again' in step ? a.ask(step.again.ask, step.again) : a.step(step.x, step.a)),
        },
      ]
    const x = (need ?? row)!,
      main = mainOf(x),
      back = backOf(x),
      menu = menuOf(x, m, a)
    const keys: Item['keys'] = {
      ...(main && { y: () => go(x, main) }),
      ...(back && { b: () => go(x, back) }),
      ...(need && Object.fromEntries(need.answers.map((y, n) => [String(n + 1), () => go(x, y)]))),
      ...(need?.own && { a: () => go(x, need.own!) }),
      ...(menu.length && {
        m: () => over(a, { k: 'menu', kind: 'statuses', q: '', idx: 0, title: x.from || x.title, rows: menu }),
      }),
    }
    // its document or its changes in the tracker, whole, with the answer's keys
    const doc = need?.detail === 'doc' ? need.i?.result : need?.i?.writes && writesDoc(need.i.writes, [])
    const open = () => {
      if (doc) {
        const own = [['y', main] as const, ['b', back] as const].flatMap(([k, y]) => (y ? [[k, y] as const] : []))
        return over(a, {
          k: 'choose',
          at: m.now,
          title: x.from,
          text: x.title,
          card: need!.q,
          note: '',
          doc,
          hint: [`↑↓ ${t('factory.scroll')}`, ...own.map(([k, y]) => `${k} ${y.label}`)].join(' · '),
          opts: Object.fromEntries(own.map(([k, y]) => [k, () => go(x, y)])),
        })
      }
      // nothing to open but the place that answers it
      if (need && !need.i && need.detail !== 'release') return main && go(x, main)
      toggle(id)
    }
    return [
      {
        ...base,
        run: open,
        ...(x.i?.url && { view: () => acts(m, a).places.ticket(x) }),
        keys,
      },
    ]
  })
}

// The page's own keys: / the field, P the pause, tab the project shown, pgup and pgdn a tall part.
export function factoryKeys(m: FactoryModel, a: FactoryActions): Record<string, () => unknown> {
  const s = screenOf(m),
    top = (d: number) => () => setUi(a, (u) => ({ ...u, top: Math.max(0, (u.top ?? 0) + d) })),
    page = Math.max(4, m.lines - 12)
  const give = async (text: string): Promise<unknown> => {
    const f = fieldOf(text)
    if (!f) return
    if (f.is === 'link') throw new Error(fieldHint(f))
    if (f.is === 'question') {
      const { v } = m.talk
      if (v?.off) throw new Error(t('factory.chat.off'))
      if (v?.spent) throw new Error(t('factory.chat.spent', { usd: trimDollars(v.maxUsd) }))
      if (!(await a.ask(text.trim()))) throw new Error(t('factory.chat.failed'))
      return
    }
    const fit = fieldFor(f, s.projects),
      take = (p: ScreenProject) =>
        giveTask(a.call, f, p, a.create).then((k) => {
          notify(t('factory.page.took', { key: k }), 'ok')
          void readFactory(a.call, p.host).catch(() => {})
        })
    if (!fit.length) throw new Error(t('factory.emptyHow'))
    if (fit.length === 1) return take(fit[0]!)
    over(a, {
      ...{ k: 'choose', text: t('factory.page.which'), at: Date.now() },
      ...numbered(fit.slice(0, 9).map((p) => ({ label: projectName(s.projects, p), act: () => take(p) }))),
    })
  }
  return {
    '/': () => over(a, { k: 'rename', text: t('factory.page.ask'), q: '', save: give }),
    P: () => s.projects.length && a.halt(s.projects, !s.stopped),
    tab: () => {
      const ks = [undefined, ...s.every.map((p) => `${p.host}/${p.id}`)]
      if (s.every.length > 1)
        setUi(a, (u) => ({ ...u, proj: ks[(ks.indexOf(u.proj) + 1) % ks.length], top: undefined }))
    },
    pageup: top(-page),
    pagedown: top(page),
  }
}
