import { afterEach, expect, test } from 'bun:test'

import { inspectOf } from '../../client/inspect.ts'
import { factoryItem, logRow, tk } from '../../client/lane-fixture.ts'
import { lineStats } from '../../client/lane.ts'
import { FACTORY_LOOK } from '../../client/look.ts'
import { createMockClient } from '../../client/mock.ts'
import { noteMotion } from '../../client/motion.ts'
import { state } from '../../client/store.ts'
import { hotLine } from '../../client/system.ts'
import { t } from '../../i18n/index.ts'
import { asProjectId } from '../../ids.ts'
import {
  type DecideQuestion,
  type FactoryDecision,
  type FactoryItem,
  type FactoryLog,
  type HostSystem,
  RECIPE_RUNNING,
  type Result,
} from '../../protocol.ts'
import { connectedHosts, findProject } from '../nav.ts'
import { live } from '../popup.tsx'
import { viewsLab } from '../views-lab.ts'
import { C } from '../views.tsx'
import { inspectLines } from './factory-inspect.ts'
import {
  cutCells,
  decisionBar,
  factoryBand,
  factoryHead,
  factoryHosts,
  factoryLine,
  factoryLog,
  hostPanel,
  pathSegs,
  segW,
  stageSegs,
  termPanel,
} from './factory-term.ts'
import { factoryItems, type FactoryActions } from './factory.ts'
import type { Item, Pop, Cell } from './pop.ts'

const list = (items: FactoryItem[]): Result<'factory.list'> => ({
  items,
  log: [],
  events: [],
  halted: {},
  next: 'empty',
  paused: [],
  decisions: [],
  configured: {},
  admission: {},
  lessons: [],
  providers: [],
  slots: { wip: null, held: {} },
  week: {},
  mergeQueue: {},
  releases: {},
})
const none = () => {}
function acts(pops: Pop[], calls: unknown[][]): FactoryActions {
  return {
    clock: () => 0,
    setFac: none,
    setPop: (p) => void (p && typeof p !== 'function' && pops.push(p)),
    call: (...a) => (calls.push(a), Promise.reject(new Error('offline'))),
    run: (p) => p.catch(none),
    tabTo: none,
    connectedHosts: () => ['box'],
    findProject: () => undefined,
    showTicket: async () => {},
    viewsOf: () => [],
    openView: none,
    viewsPop: none,
    rebuildView: none,
  }
}

// DD-141: one set of sections over all projects, in the line's order; an empty needs you says so; blocked only with
// rows; the projects last, a row each.
const SECS = (...k: string[]) => [
  '#sec/needs',
  ...(k.includes('needs') ? [] : ['#sec/needs/none']),
  ...k.filter((x) => x !== 'needs'),
]
test("/factory: the sections over every project, then its items; a gate item's choice goes or kills it", () => {
  const pops: Pop[] = [],
    calls: unknown[][] = []
  const fac = {
    box: list([factoryItem(asProjectId('p1'), 'DD-7', 'proposed', 0)]),
    gone: list([factoryItem(asProjectId('p2'), 'DD-8', 'queued', 0)]),
  }
  const rows = factoryItems({ fac, cols: 120, now: 0 }, acts(pops, calls))
  // a host not connected: none of its rows
  expect(rows.map((x) => x.id)).toEqual([
    ...SECS('#sec/running', '#sec/queued', 'box/p1/DD-7', '#sec/held', '#sec/release', '#sec/backlog', '#sec/done'),
    '#sec/projects',
    'box/p1',
  ])
  expect(rows[1]!.left).toBe(`    ${t('factory.sec.noNeeds')}`)
  rows[4]!.run!()
  const c = pops[0]!
  if (c.k !== 'choose') throw new Error(`a choice, not ${c.k}`)
  expect(Object.keys(c.opts)).toEqual(expect.arrayContaining(['g', 'k']))
  void c.opts.g!()
  expect(calls).toEqual([['box', 'factory.gate', { project: 'p1', key: 'DD-7', verdict: 'go' }]])
})

// DD-141: a header is ─, its label in its colour, its count and note faint, ─ to the frame's edge; the words as the
// design: release (its candidate), backlog (the tracker's), done (last n of all).
test("/factory from 100 columns: a section's header, a rule to the edge", () => {
  const rows = factoryItems(
    {
      fac: { box: list([factoryItem(p1, 'DD-1', 'queued', 0), factoryItem(p1, 'DD-2', 'queued', 0)]) },
      cols: 120,
      now: 0,
    },
    acts([], []),
  )
  const head = (k: string) => rows.find((x) => x.id === `#sec/${k}`)!.lines![0]!
  const q = head('queued')
  expect(txt(q)).toStartWith(`─ queued 2 · ${t('factory.sec.shiftNote')} ──`)
  expect(segW(q)).toBe(120 - 6 - 2) // the list's width less the mark
  expect(q.slice(0, 3)).toEqual([
    ['─ ', C.faint],
    ['queued', C.dim],
    [` 2 · ${t('factory.sec.shiftNote')} `, C.faint],
  ])
  expect(head('needs')[1]).toEqual(['needs you', C.dim]) // none: muted
  expect(txt(head('release'))).toMatch(/^─ release no candidate yet ─+$/)
  expect(txt(head('backlog'))).toMatch(/^─ backlog 0 in the tracker · newest 0 ─+$/)
  expect(txt(head('done'))).toMatch(/^─ done last 0 of 0 ─+$/)
  expect(rows.map((x) => x.id ?? '').filter((x) => x.startsWith('#sec/'))).toEqual([
    '#sec/needs',
    '#sec/needs/none',
    '#sec/running',
    '#sec/queued',
    '#sec/held',
    '#sec/release',
    '#sec/backlog',
    '#sec/done',
    '#sec/projects',
  ])
})

// DD-141: the project's facts on its row in the projects (halted or paused red), then Halt or Resume: enter halts or
// resumes the project (factory.halt), as its head row did; work is ok, the accent only waits for you (DD-117).
test("/factory: a project's row, its halt or pause; enter halts or resumes it; work is ok, the accent only waits for you", () => {
  const head = (r: Partial<Result<'factory.list'>>, calls: unknown[][] = []) =>
    factoryItems(
      { fac: { box: { ...list([factoryItem(asProjectId('p1'), 'DD-1', 'queued', 0)]), ...r } }, cols: 120, now: 0 },
      acts([], calls),
    ).find((x) => x.id === 'box/p1')!
  const un = `p1 · box · ${t('factory.unowned', { n: 1, usd: '$0.00' })}`
  const halted = { halted: { [asProjectId('p1')]: { at: 0, by: 'the human' } } }
  expect([head({}).left, head({}).right, head({}).fg]).toEqual([un, t('factory.halt'), C.text])
  expect(head(halted).left).toStartWith(`${un} · ${t('factory.halted')} · you · `)
  expect([head(halted).right, head(halted).fg]).toEqual([t('factory.resume'), C.err])
  expect([head({ paused: [asProjectId('p1')] }).left, head({ paused: [asProjectId('p1')] }).fg]).toEqual([
    `${un} · ${t('factory.paused')}`,
    C.err,
  ])
  const calls: unknown[][] = []
  head({}, calls).run!()
  head(halted, calls).run!()
  expect(calls).toEqual([
    ['box', 'factory.halt', { project: 'p1', on: true }],
    ['box', 'factory.halt', { project: 'p1', on: false }],
  ])
  expect(head({}).keep).toBe(true) // the line stays open
  expect((['claimed', 'working', 'reviewing'] as const).map((s) => FACTORY_LOOK[s].role)).toEqual(['ok', 'ok', 'ok'])
})

test('/factory with no line read yet says loading; read and empty, empty', () => {
  expect(factoryItems({ fac: {}, cols: 120, now: 0 }, acts([], []))[0]!.left).toBe(t('common.loading'))
  expect(factoryItems({ fac: { box: list([]) }, cols: 120, now: 0 }, acts([], []))[0]!.left).toBe(t('factory.empty'))
})

// Below 100 columns (no band, no line box): a hot connected host first, in warn; a cool one and one not connected, none.
test('/factory below 100 columns: a hot connected host first, in warn; a cool one and one not connected, none', () => {
  const s = (load1: number): HostSystem => ({
    hostname: 'h',
    os: 'os',
    kernel: 'k',
    arch: 'arm64',
    cpus: 8,
    cpuModel: 'cpu',
    load: [load1, 0, 0],
    memTotal: 100,
    memAvailable: 50,
    uptimeS: 1,
    ips: [],
    hostd: { version: 'v', pid: 1, startedAt: 0 },
  })
  const rows = (load1: number, cols = 90) =>
    factoryItems(
      { fac: { box: list([]) }, loads: { box: [s(0), s(load1)], gone: [s(99)] }, cols, now: 0 },
      acts([], []),
    )
  expect(rows(9)[0]!.left).toBe(hotLine('box', s(9)))
  expect(rows(2).map((x) => x.left)).toEqual([t('factory.empty')])
  expect(rows(9, 100).map((x) => x.left)).toEqual([t('factory.empty')]) // from 100: the line box says it
})

// Below 100 columns: an out provider first, its next probe and a mark a failed probe; enter brings it back.
test('/factory below 100 columns: an out provider first; enter brings it back (factory.providerResume)', () => {
  const calls: unknown[][] = []
  const p = {
    key: 'claude:me@x.io',
    agent: 'claude' as const,
    account: 'me',
    label: 'me@x.io',
    until: 0,
    reason: '529',
    waits: 3, // the outage, then two failed probes
  }
  const rows = factoryItems({ fac: { box: { ...list([]), providers: [p] } }, cols: 90, now: 0 }, acts([], calls))
  expect(rows[0]).toMatchObject({ id: 'box/provider/claude:me@x.io', right: t('factory.providerResume') })
  expect(rows[0]!.left).toStartWith('claude me@x.io out · next probe ')
  expect(rows[0]!.left).toEndWith(' ┆┆ · box')
  expect(rows[1]!.left).toBe(t('factory.empty'))
  rows[0]!.run!()
  expect(calls).toEqual([['box', 'factory.providerResume', { key: 'claude:me@x.io' }]])
})

// DD-140: from 100 columns an out provider is no row of the list: the band under the status row says it, the line box
// its probes; the line stopped, the red band says who stopped it and what the halt holds; else a faint rule.
test('factoryBand and factoryLine: an out provider, the stopped line', () => {
  const p = {
    key: 'claude:me@x.io',
    agent: 'claude' as const,
    account: 'me',
    label: 'me@x.io',
    until: Date.now() + 600_000, // today: its time alone
    reason: '529',
    waits: 3, // the outage, then two failed probes
  }
  const fac = { box: { ...list([]), providers: [p] } }
  expect(factoryItems({ fac, cols: 120, now: 0 }, acts([], [])).map((x) => x.left)).toEqual([t('factory.empty')])
  const s = lineStats([fac.box], [])
  const text = (l: Cell[]) => l.map((c) => (c === 'spin' ? '' : c[0])).join('')
  const hosts = { connectedHosts: () => ['box'] }
  const out = factoryBand({ fac, s }, hosts, 160)
  expect(out.map((c) => c !== 'spin' && [c[1], c[2]])).toEqual([[C.warn, 'rev']])
  expect(text(out)).toMatch(/^ ⚠ claude me@x\.io out on box until \S+ — its runs wait, [^\n]*fallback +$/)
  expect(segW(out)).toBe(160)
  expect(text(factoryBand({ fac: { box: list([]) }, s }, hosts, 50))).toBe('─'.repeat(50))
  const box = {
    ...fac.box,
    configured: { [asProjectId('p1')]: {} },
    halted: { [asProjectId('p1')]: { at: Date.now(), by: 'the human' } },
  }
  const stop = factoryBand({ fac: { box }, s: lineStats([box], []) }, hosts, 150)
  expect(stop.map((c) => c !== 'spin' && [c[1], c[2]])).toEqual([[C.err, 'rev']])
  expect(text(stop)).toMatch(/^ ■ LINE STOPPED by you \S+ — no new starts · nothing becomes a PR/)
  // the line box's provider line: who, its next probe and a mark a failed probe, the host
  const lines = factoryLine({ fac, s, narrow: false }, { ...hosts, findProject: () => undefined })
  expect(text(lines.at(-1)!)).toMatch(/^provider claude me@x\.io out · next probe \S+ ┆┆ · box$/)
})

// The status row around the cursor: > and the cursor, the factory's name and its switches, the numbers at the right,
// all of it w wide; a typed filter after >, the cursor after it, a long one cut from its start.
test('factoryHead: the prompt, the cursor after it or after the filter, w wide', () => {
  const fac = {
    box: { ...list([]), configured: { [asProjectId('p1')]: { merge: { signoff: 'protected' as const } } } },
  }
  const s = lineStats([fac.box], [])
  const hosts = { connectedHosts: () => ['box'] }
  const text = (l: Cell[]) => l.map((c) => (c === 'spin' ? '' : c[0])).join('')
  const head = (q: string, w: number) => factoryHead({ fac, s, q }, hosts, w)
  const h = head('', 140)
  expect(text(h.pre)).toBe('>')
  expect(text(h.post)).toMatch(/^ duckdock factory · merge on +wip box 0\/– .* ● running$/)
  expect(segW(h.pre) + 1 + segW(h.post)).toBe(140)
  const f = head('abc', 120)
  expect([text(f.pre), segW(f.pre) + 1 + segW(f.post)]).toEqual(['> abc', 120])
  const long = head('x'.repeat(200) + 'tail', 100)
  expect(text(long.pre)).toEndWith('xtail')
  expect(segW(long.pre) + 1 + segW(long.post)).toBeLessThanOrEqual(100)
  expect(segW(head('', 40).pre) + 1 + segW(head('', 40).post)).toBeLessThanOrEqual(40)
})

// cutCells: the cell that does not fit ends in …, the rest go; wide graphemes never leave two ….
test('cutCells: cut once, one …', () => {
  const text = (l: Cell[]) => l.map((c) => (c === 'spin' ? '' : c[0])).join('')
  expect(
    text(
      cutCells(
        [
          ['abc', C.text],
          ['def', C.dim],
        ],
        4,
      ),
    ),
  ).toBe('abc…')
  expect(
    text(
      cutCells(
        [
          ['ab', C.text],
          ['界界界', C.dim],
          ['x', C.dim],
        ],
        5,
      ),
    ),
  ).toBe('ab界…')
  expect(
    cutCells(
      [
        ['ab', C.text],
        ['cd', C.dim],
      ],
      4,
    ),
  ).toEqual([
    ['ab', C.text],
    ['cd', C.dim],
  ])
})

// The demo's line (mock: local's demo project) as /factory reads it, the TUI's loadout seeded from its hosts:
// its rows at cols (a row as the menu shows it: glyph, left, right), the popup a run opens, the calls made.
// again: the line read again, as /factory does every 3 s. The store's hosts and notices are put back after each test.
const was = { hosts: state.hosts, notices: state.notices }
afterEach(() => void Object.assign(state, was))
async function demo(cols = 160, viewsOf: FactoryActions['viewsOf'] = () => []) {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const lists = async () =>
    Object.fromEntries(
      await Promise.all(connectedHosts().map(async (h) => [h, await mock.call(h, 'factory.list', {})] as const)),
    )
  let fac = await lists(),
    top: Pop | null = null
  const calls: unknown[][] = []
  const a: FactoryActions = {
    ...acts([], []),
    setFac: (f) => void (fac = f(fac)),
    setPop: (p) => void (top = typeof p === 'function' ? p(top) : p),
    call: (...x) => (calls.push(x), mock.call(...x)),
    run: (p) => p,
    connectedHosts,
    findProject,
    viewsOf,
    viewsPop: viewsLab({ call: mock.call, cur: undefined, setPop: (p) => void (top = p as Pop) }).viewsPop,
  }
  const rows = () => factoryItems({ fac, cols, now: Date.now() }, a)
  const row = (k: string) => rows().find((r) => r.id === `local/p1/${k}`)!
  const shown = (r: Item) => [r.glyph?.[0], r.left, r.right].filter(Boolean).join(' ')
  const text = () => rows().map(shown).join('\n')
  // enter on k's row: its popup, a choice
  const open = async (k: string) => {
    await row(k).run!()
    return choice()
  }
  const choice = () => {
    const c = top
    if (c?.k !== 'choose') throw new Error(`a choice, not ${c?.k}`)
    return c
  }
  return { rows, row, shown, text, open, choice, top: () => top, calls, again: async () => void (fac = await lists()) }
}

test('/factory: the line over its projects, their rows last; a waiting item queued again, a running one stopped', async () => {
  const d = await demo()
  const s = d.text()
  // the project's runs with no epic, and their $; the watch's admission; a row under an epic names it, key and title
  // FP-1, FP-2 and FP-3 under the asking rows: counted there
  expect(s).toMatch(/^── needs you · 9\nENG-161\s+●!○●○○○○ fix.*needs you: no commits after 2 retries\s+12t · \$3\.10/)
  expect(s).toMatch(
    /\n── projects · 2\ndemo · local · No initiative: \d+ · \$\d+\.\d\d · watch off \(admitted 9\/10\) · decide off Halt\n/,
  )
  expect(s).toMatch(/ENG-169\s+●●●◉○○○○ fix it · ENG-150 Webhooks you can trust .*reviewers reading/)
  expect(s).toMatch(/ENG-160\s+●●●●●◉○○ .*PR open/)
  expect(s).toMatch(/ENG-158#2\s+●●●●●●●◐ .*held · /)
  expect(s).toMatch(/ENG-157\s+●{8} .*held ✓/)
  // links: a blocked item names its open blockers, one whose blockers cleared is queued; a builder's question whom it asks
  expect(s).toMatch(/ENG-162\s+●○{7} .*queued · position 1/)
  expect(s).toMatch(/ENG-165\s+○{8} .*⛔ waits on ENG-160/)
  expect(s).toMatch(/ENG-166\s+●!○{6} .*needs you: asks you/)
  // its latest verdict in the choice, the block its reviewer's chat shows (tui-facts.test: Verdict)
  const q = await d.open('ENG-161')
  expect(q.text).toContain('ENG-161: no commits after 2 retries')
  expect(q.text).toContain('Why: ENG-161 → no initiative')
  expect(q.hint).toContain('q Queue again · p To PR · d Drop')
  expect([q.verdict!.pass, q.verdict!.criteria.filter((c) => c.pass).length, q.verdict!.criteria.length]).toEqual([
    false,
    4,
    5,
  ])
  expect(q.verdict!.criteria.find((c) => !c.pass)!.text).toContain('the export runs under 1 s for 10k rows')
  await q.opts.q!()
  expect(d.calls.at(-1)).toEqual(['local', 'factory.resolve', { project: 'p1', key: 'ENG-161', to: 'queued' }])
  await d.again()
  expect(d.shown(d.row('ENG-161'))).toMatch(/ENG-161 .*queued · position \d\s+12t · \$3\.10/)
  // a running item shows its question; s stops it
  expect(d.rows()[1]!.id).toBe('local/p1/ENG-163')
  expect(d.shown(d.rows()[1]!)).toMatch(/ENG-163 .*needs you: asks you/)
  const st = await d.open('ENG-163')
  expect(st.text).toContain('ENG-163: ? Keep the old')
  expect(st.hint).toContain('s Stop')
  await st.opts.s!()
  expect(d.calls.at(-1)).toEqual(['local', 'factory.stop', { project: 'p1', key: 'ENG-163' }])
  await d.again()
  expect(d.shown(d.row('ENG-163'))).toMatch(/ENG-163 .*stopped by the human/)
})

test('/factory on 90 columns: key, pips and spend whole, where it stands cut', async () => {
  const r = (await demo(90)).row('ENG-164')
  expect(r.glyph![0]).toBe('▣')
  expect(r.left).toStartWith('ENG-164   ●●●●!○○○ why')
  expect(r.right).toMatch(/^needs you: Document deli[^│]*…  2t · \$0\.90$/)
})

test("/factory: a proposed item's row says why it waits; g lets it go", async () => {
  const d = await demo()
  expect(d.shown(d.row('FP-1'))).toMatch(/FP-1\s+◉○{7} .*at the gate · no auto rule matches/)
  const c = await d.open('FP-1')
  expect(c.text).toContain('FP-1: Extract the session store')
  expect(c.hint).toContain('g Go · k Kill')
  await c.opts.g!()
  expect(d.calls.at(-1)).toEqual(['local', 'factory.gate', { project: 'p1', key: 'FP-1', verdict: 'go' }])
  await d.again()
  expect(d.shown(d.row('FP-1'))).toMatch(/FP-1\s+●○{7} .*queued · position \d/)
})

test("/factory: a delivered research item's popup holds its document; a accepts it", async () => {
  const d = await demo()
  expect(d.text()).toContain('needs you: Document delivered')
  const c = await d.open('ENG-164')
  // the approval block (popups.tsx AskBlock, tui-facts.test): its title, the untrusted note (factory.doc), the text
  expect(c.text).toContain('ENG-164: Document delivered')
  expect([c.card, c.note]).toEqual(['why are logins slow?', undefined])
  expect(c.doc).toContain('Cache the lookup per request.')
  expect(c.doc).toContain('p95 login: 840 ms')
  expect(c.hint).toContain('a Accept · r Reject')
  await c.opts.a!()
  expect(d.calls.at(-1)).toEqual(['local', 'factory.accept', { project: 'p1', key: 'ENG-164', verdict: 'accept' }])
  await d.again()
  expect(d.shown(d.row('ENG-164'))).toMatch(/ENG-164\s+●{8} .*accepted\s+2t · \$0\.90/)
})

test("/factory: a proposal's row with the product's decision; y confirms it (factory.confirm)", async () => {
  const d = await demo()
  expect(d.shown(d.row('FP-2'))).toMatch(/FP-2 .*at the gate · product suggests go/)
  expect(d.text()).toContain('product go blocked by the watch (journal)')
  const c = await d.open('FP-2')
  // the decision in the approval block: its matter, the product's reason
  expect(c.text).toContain('FP-2: Extract the cookie parser')
  expect(c.card).toBe('Extract the cookie parser')
  expect(c.doc).toContain('the store needs it; small and in scope of the goal')
  expect(c.hint).toContain('y Confirm · n No · g Go · k Kill')
  await c.opts.y!()
  expect(d.calls.at(-1)).toMatchObject(['local', 'factory.confirm', { project: 'p1', ok: true }])
  await d.again()
  expect(d.shown(d.row('FP-2'))).toMatch(/FP-2\s+●○{7} .*queued · position \d/) // a go as the human's own
})

test("/factory: a queued item shows its ticket's text and link; c sets its class", async () => {
  const d = await demo()
  const c = await d.open('ENG-162')
  expect(c.text).toBe('ENG-162: https://linear.app/acme/issue/eng-162')
  expect(c.doc).toContain('ENG-162: fix it')
  expect(c.hint).toContain('scroll')
  expect(c.hint).toContain('c Class: standard')
  await c.opts.c!()
  const k = d.choice()
  expect(k.text).toContain('standard (default): up to $10 and 30 turns')
  expect(k.hint).toBe('1 light · 2 standard · 3 deep')
  await k.opts['3']!()
  expect(d.calls.at(-1)).toEqual(['local', 'factory.class', { project: 'p1', key: 'ENG-162', class: 'deep' }])
  await d.again()
  expect(d.shown(d.row('ENG-162'))).toMatch(/ENG-162\s+\S+ deep · fix it/)
})

test("/factory: a merged item's escaped defect, its reason typed (factory.escape)", async () => {
  const d = await demo()
  expect(d.shown(d.row('ENG-158'))).toMatch(/ENG-158#2\s+●●●●●●●◐ .*held · /)
  const c = await d.open('ENG-158')
  expect(c.hint).toContain('e Escaped defect')
  await c.opts.e!()
  const why = d.top()
  if (why?.k !== 'rename') throw new Error(`its reason, not ${why?.k}`)
  expect(why.text).toContain('ENG-158: What escaped')
  await why.save('logins loop again')
  expect(d.calls.slice(-2)).toEqual([
    ['local', 'factory.escape', { project: 'p1', key: 'ENG-158', reason: 'logins loop again' }],
    ['local', 'factory.list', {}],
  ])
  expect(d.shown(d.row('ENG-158'))).toMatch(/ENG-158#2\s+\S+ .*escaped/)
})

// [factory.merge] and [factory.release]: a pr row's a accepts its sha, an escaped one blocking the release settles,
// the project's Sign off release row signs the candidate; the waits in the rows.
test("/factory: Accept a pr row's sha, Settle an escaped one, Sign off the release", async () => {
  const d = await demo()
  expect(d.shown(d.row('ENG-160'))).toMatch(/ENG-160\s+\S+ .*merge waits for M6/)
  expect(d.row('signoff').left).toBe('  Sign off release a81f3c9e5d2b')
  const a = await d.open('ENG-160')
  expect(a.hint).toContain('a Accept 7c41d0e2a9b8')
  await a.opts.a!()
  expect(d.calls.at(-1)).toEqual(['local', 'factory.accept', { project: 'p1', key: 'ENG-160', verdict: 'accept' }])
  await d.again()
  expect(d.shown(d.row('ENG-160'))).toMatch(/ENG-160\s+\S+ .*accepted at 7c41d0e2a9b8/)
  const s = await d.open('ENG-159')
  expect(s.hint).toContain('s Settle')
  await s.opts.s!()
  expect(d.calls.slice(-2)).toEqual([
    ['local', 'factory.settle', { project: 'p1', key: 'ENG-159' }],
    ['local', 'factory.list', {}],
  ])
  await d.row('signoff').run!()
  expect(d.calls.slice(-2)).toEqual([
    ['local', 'factory.release_signoff', { project: 'p1', sha: expect.stringMatching(/^a81f3c9e5d2b/) }],
    ['local', 'factory.list', {}],
  ])
  expect(d.text()).not.toContain('Sign off release')
  expect(d.shown(d.row('ENG-158'))).toMatch(/ENG-158#2\s+\S+ .*release ready at a81f3c9e5d2b/)
})

// Views on (the lab): ENG-160's row shows its views' builds; v in a row's popup chooses between them.
test("views: a row's glyphs; v with several views a chooser, its rows", async () => {
  const d = await demo(160, (h, id) => findProject(h, id)?.views ?? [])
  expect(d.shown(d.row('ENG-160'))).toMatch(/ENG-160 .*◆ floorplan  ◌ graphify/)
  const c = await d.open('ENG-161') // no view built yet
  expect(c.hint).toContain('v view')
  c.opts.v!()
  const v = d.top()
  if (v?.k !== 'menu') throw new Error(`the chooser, not ${v?.k}`)
  expect(v.title).toBe('ENG-161 · views')
  expect(v.rows!.map((r) => [r.left, r.right, !!r.add])).toEqual([
    ['floorplan', 'no build', true],
    ['graphify', 'no build', true],
  ])
})

test("/factory: shift+↑↓ on a queued row moves it past its neighbour in its project's queue (factory.rank)", () => {
  const calls: unknown[][] = [],
    q = (key: string, at: number) => factoryItem(asProjectId('p1'), key, 'queued', at)
  const fac = {
    box: list([q('DD-1', 1), q('DD-2', 2), q('DD-3', 3), factoryItem(asProjectId('p1'), 'DD-4', 'working', 0)]),
  }
  const rows = factoryItems({ fac, cols: 120, now: 0 }, acts([], calls)),
    row = (k: string) => rows.find((x) => x.id === `box/p1/${k}`)!
  row('DD-2').shift!(-1)
  row('DD-2').shift!(1)
  row('DD-1').shift!(-1) // first: nowhere up
  row('DD-3').shift!(1) // last: nowhere down
  expect(row('DD-4').shift).toBeUndefined()
  expect(calls).toEqual([
    ['box', 'factory.rank', { project: 'p1', key: 'DD-2', before: 'DD-1' }],
    ['box', 'factory.rank', { project: 'p1', key: 'DD-2', before: null }],
  ])
})

// The Terminal view (100+ columns): a line as it reads, the spinner a frame; a segment's colour and bold.
const txt = (l: Cell[]) => l.map((x) => (x === 'spin' ? '⠋' : x[0])).join('')
const p1 = asProjectId('p1')
// DD-7 under review: in, the gate's go by decide at .96 (its class), its run by claude and check passed; its three
// criteria, one failed, codex reviewing.
const reviewed = {
  items: [
    factoryItem(p1, 'DD-7', 'reviewing', 0, {
      source: 'agent',
      agent: 'claude',
      reviewerAgent: 'codex',
      class: 'standard',
      prompt: 'DD-7: fix it\n\n## Acceptance criteria\n- [ ] one\n- [ ] two\n- [ ] three',
      verdict: {
        run: 1,
        round: 1,
        sha: 'a1b2c3d',
        pass: false,
        ts: 5,
        notes: '',
        criteria: [
          { id: 'c1', text: 'one', pass: true, evidence: '' },
          { id: 'c2', text: 'two', pass: false, evidence: '' },
        ],
      },
    }),
  ],
  log: [
    logRow(1, 1, null, 'proposed', null, 'DD-7'),
    { ...logRow(1, 2, 'proposed', 'queued', null, 'DD-7'), by: 'decide:claude', p: 0.96 },
    logRow(1, 3, 'queued', 'working', null, 'DD-7'),
    logRow(1, 4, 'working', 'claimed', null, 'DD-7'),
    logRow(1, 5, 'claimed', 'reviewing', null, 'DD-7'),
  ],
}

// DD-141: a row: no state glyph; ` ! ` before a key that needs you; the key in the text's colour, each pip its own,
// the kind faint (172+); the path in the line's words, its origin first, the spinner at the end of the current step;
// line 2 where it stands, muted, no spend.
test('/factory from 172 columns: a ticket on two lines, its path in cells and where it stands, a spinner while it runs', () => {
  const fac = { box: { ...list(reviewed.items), log: reviewed.log } }
  const r = factoryItems({ fac, cols: 200, now: 0 }, acts([], [])).find((x) => x.id === 'box/p1/DD-7')!
  expect(r.lines!.map(txt)).toEqual([
    '    DD-7      ●●●◉○○○○ code      ○ agent ─ gate · go · decide .96 [standard] ─ claude ─ check ─ codex ✓✗· ⠋',
    expect.stringMatching(/^ {33}reviewers reading · \S+$/),
  ])
  expect(r.lines![0]!.at(-1)).toBe('spin')
  expect(r.glyph).toBeUndefined()
  expect(r.left).toStartWith('DD-7      ●●●◉○○○○ standard · fix it') // still the filter's text
  // the key in the text's colour, each pip its own (PIP_ROLE, DD-139 the design's: done green, the current the
  // text's bold; ahead dim, the TUI's faint under the glyph floor), the kind faint; the agents in theirs
  expect(r.lines![0]!.slice(1, 13)).toEqual([
    ['   ', C.dim],
    [' ', C.dim],
    ['DD-7      ', C.text],
    ['●', C.ok],
    ['●', C.ok],
    ['●', C.ok],
    ['◉', C.text, 'b'],
    ['○', C.dim],
    ['○', C.dim],
    ['○', C.dim],
    ['○', C.dim],
    [' ', C.dim],
  ])
  expect(r.lines![0]![13]).toEqual(['code      ', C.faint])
  expect(r.lines![0]!.filter((x) => x !== 'spin' && /^c(laude|odex)$/.test(x[0]))).toEqual([
    ['claude', C['agent-claude']],
    ['codex', C['agent-codex']],
  ])
  expect(r.lines![1]!.at(-1)).toMatchObject([expect.any(String), C.dim]) // muted
  // a criterion ahead ·, faint
  expect(r.lines![0]!.filter((x) => x !== 'spin' && x[0] === '·')).toEqual([['·', C.faint]])
})

// DD-141: a needs row: ` ! ` reversed, the key bold in the accent, its current pip bold; line 2 the accent, the
// matter's text after it; a blocked one's queue step its blockers, red; a queued one its place in its project.
test('/factory from 100 columns: needs you, blocked and queued rows', () => {
  const fac = {
    box: list([
      factoryItem(p1, 'DD-1', 'working', 0, {
        agent: 'claude',
        asking: { to: 'human', question: 'which way?', ts: 0 },
      }),
      factoryItem(p1, 'DD-2', 'queued', 0, { blocked: true, blockedBy: ['DD-9'] }),
      factoryItem(p1, 'DD-3', 'queued', 0),
    ]),
  }
  const rows = factoryItems({ fac, cols: 140, now: 0 }, acts([], []))
  const row = (k: string) => rows.find((x) => x.id === `box/p1/${k}`)!
  const n = row('DD-1').lines!
  expect(n[0]!.slice(1, 4)).toEqual([
    [' ! ', C.accent, 'rev'],
    [' ', C.dim],
    ['DD-1      ', C.accentText, 'b'],
  ])
  expect(n[0]!.find((x) => x !== 'spin' && x[0] === '!')).toEqual(['!', C.accent, 'b'])
  expect(txt(n[0]!)).toMatch(/○ you queued─claude \? you$/)
  expect(txt(n[1]!)).toMatch(/^ +needs you: asks you · \S+  «which way\?»$/)
  expect(n[1]!.slice(1).map((x) => x !== 'spin' && x[1])).toEqual([C.accentText, C.dim])
  expect(txt(row('DD-2').lines![0]!)).toEndWith('queue ⛔ DD-9')
  expect(row('DD-2').lines![0]!.at(-1)).toEqual(['⛔ DD-9', C.err])
  expect(row('DD-2').lines![1]!.at(-1)).toMatchObject([expect.any(String), C.err])
  expect(txt(row('DD-3').lines![0]!)).toEndWith('queue #1 in p1') // a blocked one holds no place
})

test('/factory from 172 columns: where it stands, its build waiting (⏸) or asking you, a fallback reviewer, ✋ on M6', () => {
  const w = (key: string, o: Partial<FactoryItem>) => factoryItem(p1, key, 'working', 0, { agent: 'claude', ...o })
  const fac = {
    box: {
      ...list([
        w('DD-1', { waitUntil: 10 }),
        w('DD-2', { asking: { to: 'human', question: 'which?', ts: 0 } }),
        factoryItem(p1, 'DD-3', 'reviewing', 0, { reviewerAgent: 'claude', fallback: 'codex' }),
        factoryItem(p1, 'DD-4', 'pr', 0, { mergeWait: "waits for M6 (the human's accept on 7c41d0e2a9b8)" }),
        factoryItem(p1, 'DD-5', 'pr', 0, { mergeWait: 'waits for M3 (checks)' }),
        factoryItem(p1, 'DD-6', 'merged', 0, { heldUntil: 3 * 86_400_000 }),
        factoryItem(p1, 'DD-7', 'claimed', 0),
      ]),
      mergeQueue: { [p1]: ['DD-4', 'DD-5'] },
    },
  }
  const rows = factoryItems({ fac, cols: 200, now: 5 }, acts([], []))
  const path = (k: string) => txt(rows.find((x) => x.id === `box/p1/${k}`)!.lines![0]!).slice(33)
  expect(['DD-1', 'DD-2', 'DD-3', 'DD-4', 'DD-5', 'DD-6', 'DD-7'].map(path)).toEqual([
    '○ you queued ─ claude ⏸',
    '○ you queued ─ claude ? you',
    '○ you queued ─ claude fallback · codex unavailable ⠋',
    '○ you queued ─ ◆ PR ─ merge ✓✓✓✓✓✋··· #1 in queue',
    '○ you queued ─ ◆ PR ─ merge ✓✓✗······ #2 in queue',
    '○ you queued ─ ◐ factory merged · held 3d/7d',
    '○ you queued ─ check ⠋ → box',
  ])
  // a current fact not the human's in the row's colour, bold; the human's the accent
  const facts = (k: string) => rows.find((x) => x.id === `box/p1/${k}`)!.lines![0]!
  expect(facts('DD-5').find((x) => x !== 'spin' && x[0] === '✗')).toEqual(['✗', C.text, 'b'])
  expect(facts('DD-4').find((x) => x !== 'spin' && x[0] === '✋')).toEqual(['✋', C.accentText, 'b'])
})

// DD-141: the gate deciding now (⠋ product: a decision asked of it), a document its acceptor's to take (◇ doc ⧗ who),
// the human's (! doc · you accept), kept (● kept, merged's colour).
test('/factory from 172 columns: the gate deciding, a document to accept, kept', () => {
  const asked = {
    id: 1,
    project: p1,
    key: 'FP-1',
    run: 1,
    subject: 'gate' as const,
    matter: 'm',
    verdict: null,
    reason: null,
    text: null,
    by: 'product:pm',
    watch: null,
    outcome: 'asked' as const,
    pending: false,
    watchUsd: 0,
    ts: 0,
    updatedAt: 0,
    revises: null,
  }
  const fac = {
    box: {
      ...list([
        factoryItem(p1, 'FP-1', 'proposed', 0, { source: 'agent' }),
        factoryItem(p1, 'DD-2', 'delivered', 0, { kind: 'research', acceptor: 'role:architect' }),
        factoryItem(p1, 'DD-3', 'delivered', 0, { kind: 'research', acceptor: 'human' }),
        factoryItem(p1, 'DD-4', 'kept', 0),
      ]),
      decisions: [asked],
    },
  }
  const rows = factoryItems({ fac, cols: 200, now: 0 }, acts([], []))
  const path = (k: string) => txt(rows.find((x) => x.id === `box/p1/${k}`)!.lines![0]!).slice(33)
  expect(['FP-1', 'DD-2', 'DD-3', 'DD-4'].map(path)).toEqual([
    '○ agent ─ gate ⠋ product',
    '○ you queued ─ ◇ research ⧗ architect',
    '○ you queued ─  !  research · you accept',
    '○ you queued ─ ● kept',
  ])
  expect(rows.find((x) => x.id === 'box/p1/DD-4')!.lines![0]!.at(-1)).toEqual(['● kept', C['gh-done']])
  // DD-137 decidingOf: a decide answer unsure with no decision of the product's yet: the product decides it (⠋ product);
  // the watch on the product's decision: ⠋ watch
  const now = (ds: FactoryDecision[]) =>
    txt(
      factoryItems({ fac: { box: { ...fac.box, decisions: ds } }, cols: 200, now: 0 }, acts([], [])).find(
        (x) => x.id === 'box/p1/FP-1',
      )!.lines![0]!,
    ).slice(33)
  const unsure = { ...asked, by: 'decide', outcome: 'unsure' as const, question: 'clear' as const, p: 0.6 }
  expect(now([unsure])).toBe('○ agent ─ gate ⠋ product')
  expect(now([{ ...asked, outcome: 'watching' as const }])).toBe('○ agent ─ gate ⠋ watch')
})

test('/factory from 100 to 171 columns: passed steps short, the current one whole; below 100 a row a line', () => {
  const fac = { box: { ...list(reviewed.items), log: reviewed.log } }
  const at = (cols: number) => factoryItems({ fac, cols, now: 0 }, acts([], [])).find((x) => x.id === 'box/p1/DD-7')!
  expect(txt(at(120).lines![0]!)).toBe('    DD-7      ●●●◉○○○○ ○ agent─gate·go·d.96─claude─check─codex ✓✗· ⠋')
  expect(at(99).lines).toBeUndefined()
  // too wide: the origin stays, the oldest steps after it go behind ─ …
  const [i] = reviewed.items
  expect(txt(pathSegs(i!, reviewed.log, false, 40, true, 0))).toBe('○ agent ─ … ─ check ─ codex ✓✗· ⠋')
  expect(txt(pathSegs(i!, reviewed.log, true, 30, true, 0))).toBe('○ agent─…─check─codex ✓✗· ⠋')
})

// DD-141: from 100 columns a follow-up sits under its parent whatever its lane (a merged one under a running parent),
// counted there: a section so left empty hides; ├─ before all but the last, └─ before it, │ carried down line 2 while
// one follows and under a parent's line 2; below 100 each in its lane's place.
test("/factory from 100 columns: follow-ups under their parent, across lanes, on rails; below 100 in their lanes' place", () => {
  const fac = {
    box: list([
      factoryItem(p1, 'DD-1', 'working', 0),
      factoryItem(p1, 'DD-3', 'working', 1),
      factoryItem(p1, 'DD-2', 'reviewing', 2, { spawnedFrom: 'DD-1' }),
      factoryItem(p1, 'DD-4', 'merged', 3, { spawnedFrom: 'DD-1' }),
      factoryItem(p1, 'DD-5', 'working', 4, { spawnedFrom: 'DD-2' }),
    ]),
  }
  const at = (cols: number) => factoryItems({ fac, cols, now: 0 }, acts([], []))
  const ids = (cols: number) =>
    at(cols)
      .map((x) => x.id ?? '')
      .filter((x) => x.startsWith('box/p1/') || x === '#sec/held')
  expect(ids(120)).toEqual(['box/p1/DD-1', 'box/p1/DD-2', 'box/p1/DD-5', 'box/p1/DD-4', 'box/p1/DD-3'])
  expect(ids(90)).toEqual(['box/p1/DD-1', 'box/p1/DD-3', 'box/p1/DD-2', 'box/p1/DD-5', '#sec/held', 'box/p1/DD-4'])
  const rows = at(120)
  expect(rows.find((x) => x.id === '#sec/running')!.left).toBe('── running · 5')
  const rail = (k: string) =>
    rows
      .find((x) => x.id === `box/p1/${k}`)!
      .lines!.map((l) => txt(l).slice(0, 6))
      .map((x) => x.trimEnd())
  expect(['DD-1', 'DD-2', 'DD-5', 'DD-4', 'DD-3'].map(rail)).toEqual([
    ['    DD', '│'],
    ['├─', '│  │'],
    ['│  └─', '│'],
    ['└─', ''],
    ['    DD', ''],
  ])
})

test('/factory from 100 columns: the merged runs join the release line as git log --graph; enter on it signs off', () => {
  const calls: unknown[][] = []
  const wait = "waits for R5 (the human's sign-off on a81f3c9e5d2b)",
    run = (key: string) => factoryItem(p1, key, 'merged', 0, { releaseWait: wait })
  const fac = {
    box: {
      ...list([run('DD-5'), factoryItem(p1, 'DD-4', 'working', 0), run('DD-6')]),
      signoff: { p1: 'a81f3c9e5d2b77' },
      releases: {
        p1: { next: 'v0.4.13', sha: 'a81f3c9e5d2b77', tags: [{ tag: 'v0.4.12', sha: '9c4e2a7f1b3d5e', n: 7 }] },
      },
    },
  }
  const rows = factoryItems({ fac, cols: 200, now: 0 }, acts([], calls))
  const tail = ['#sec/backlog', '#sec/done', '#sec/projects', 'box/p1']
  expect(rows.map((x) => x.id)).toEqual([
    ...SECS('#sec/running', 'box/p1/DD-4', '#sec/queued', '#sec/held', '#sec/release'),
    'box/p1/DD-5',
    'box/p1/DD-6',
    'box/p1/signoff',
    'box/p1/tag/v0.4.12',
    ...tail,
  ])
  const at = (id: string) => rows.findIndex((x) => x.id === id)
  expect(txt(rows[at('#sec/release')]!.lines![0]!)).toStartWith('─ release v0.4.13 candidate · 2 joined ─')
  const j = at('box/p1/DD-5')
  expect(rows.slice(j, j + 2).map((x) => txt(x.lines![0]!).slice(0, 15))).toEqual([
    '●   DD-5      ●',
    '│ ● DD-6      ●',
  ])
  expect(rows[j]!.lines![0]![0]).toEqual(['● ', C['gh-done']]) // its joined rail
  expect(rows[j]!.glyph).toBeUndefined() // the rail leads the row
  const rel = rows[j + 2]!
  expect(rel.lines!.map(txt)).toEqual([
    '├─┘',
    '◉ v0.4.13 candidate a81f3c9e5d2b · R1 ✓ R2 ✓ R3 ✓ R4 ✓ R5 ✋   !  you sign off a81f3c9e5d2b',
  ])
  expect(rows[j + 3]!.left).toBe('  ● v0.4.12 9c4e2a7f1b3d · 7 tickets') // the last tags under it, dim
  expect(rel.lines![1]!.find((x) => x !== 'spin' && x[0] === '✋')).toEqual(['✋', C.accentText, 'b'])
  rel.run!()
  expect(calls).toEqual([['box', 'factory.release_signoff', { project: 'p1', sha: 'a81f3c9e5d2b77' }]])
  // below 100: the rows in their lanes, the candidate's line its own row, no rails
  const narrow = factoryItems({ fac, cols: 90, now: 0 }, acts([], []))
  expect(narrow.map((x) => [x.id, !!x.lines])).toEqual([
    ...SECS(
      '#sec/running',
      'box/p1/DD-4',
      '#sec/queued',
      '#sec/held',
      'box/p1/DD-5',
      'box/p1/DD-6',
      '#sec/release',
      'box/p1/signoff',
      'box/p1/tag/v0.4.12',
    ).map((x) => [x, x === 'box/p1/signoff']),
    ...tail.map((x) => [x, false]),
  ])
  expect(narrow.find((x) => x.id === 'box/p1/signoff')!.lines!.map(txt)).toEqual([txt(rel.lines![1]!)])
  // no sign-off pending: the wait after the facts (a current fact not the human's in the row's colour), or all of them
  // holding while the recipe runs
  const line = (w: string) =>
    factoryItems(
      {
        fac: { box: list([factoryItem(p1, 'DD-5', 'merged', 0, { releaseWait: w })]) },
        cols: 200,
        now: 0,
      },
      acts([], []),
    ).find((x) => x.id === 'box/p1/signoff')!.lines![1]!
  expect(txt(line('waits for R3 (dirty)'))).toBe('◉ Release candidate · R1 ✓ R2 ✓ R3 ✗ R4 · R5 ·  waits for R3 (dirty)')
  expect(line('waits for R3 (dirty)').find((x) => x !== 'spin' && x[0] === '✗')).toEqual(['✗', C.text, 'b'])
  expect(txt(line('recipe running on a81f3c9e5d2b'))).toEndWith('R5 ✓  all facts hold · tag on the next tick ⠋')
})

test('factoryHosts: a host on two lines, its slots and what runs there, then cpu and memory bars with their way and sparks; hot in warn', () => {
  const sys = (load1: number, memAvailable: number): HostSystem => ({
    hostname: 'h',
    os: 'os',
    kernel: 'k',
    arch: 'arm64',
    cpus: 8,
    cpuModel: 'cpu',
    load: [load1, 0, 0],
    memTotal: 16 * 2 ** 30,
    memAvailable,
    uptimeS: 1,
    ips: [],
    hostd: { version: 'v', pid: 1, startedAt: 0 },
  })
  const fac = {
    box: {
      ...list([factoryItem(p1, 'DD-1', 'working', 0)]),
      configured: { p1: { wip: 1 } },
      slots: { wip: 2, held: { [p1]: 1 } },
    },
    cool: list([]),
  }
  const lines = factoryHosts(
    {
      fac,
      loads: { box: [sys(4, 8 * 2 ** 30), sys(12, 8 * 2 ** 30)], cool: [sys(2, 12 * 2 ** 30)] },
      cols: 120,
      now: 0,
    },
    { connectedHosts: () => ['box', 'cool'], findProject: () => undefined },
  )
  expect(lines.map(txt)).toEqual([
    `box      host 1/2 · p1 1/1  DD-1  ${hotLine('box', sys(12, 8 * 2 ** 30))}`,
    '         cpu ▕████████▸ 12.0/8 ↑ ▅█  mem ▕██▌  ▏ 8.0/16G → ▅▅',
    'cool     host 0/–  idle',
    '         cpu ▕██      ▏ 2.0/8 → ▃  mem ▕█▎   ▏ 4.0/16G → ▃',
  ])
  expect(lines[0]![0]).toEqual(['box      ', C.warn, 'b'])
  expect(lines[0]!.find((x) => x !== 'spin' && x[0] === '1/1')).toEqual(['1/1', C.text, 'b']) // full
  expect(lines[2]![0]).toEqual(['cool     ', C.text, 'b'])
  expect(lines[1]!.find((x) => x !== 'spin' && x[0] === '↑')).toEqual(['↑', C.warn])

  // H: the host's panel (DD-142): slots shared, the machine, load over 1 / 5 / 15 min, memory available, cpu and memory
  // over the history (a poll each), hot, what runs there
  const panel = hostPanel(
    'box',
    { r: fac.box, loads: { box: [sys(4, 8 * 2 ** 30), sys(12, 8 * 2 ** 30)] }, now: 0 },
    () => undefined,
  ).map(txt)
  expect(panel[0]).toMatch(/^slots +host 1\/2 shared · p1 1\/1$/)
  expect(panel).toContainEqual(expect.stringMatching(/^CPU +8 × cpu$/))
  expect(panel).toContainEqual(expect.stringMatching(/^load \(1 · 5 · 15 min\) +12\.00 \/ 0\.00 \/ 0\.00$/))
  // the load past its cores in warn
  const load = hostPanel('box', { r: fac.box, loads: { box: [sys(12, 8 * 2 ** 30)] }, now: 0 }, () => undefined).find(
    (l) => txt(l).startsWith('load'),
  )!
  expect(load.at(-1)).toEqual(['12.00 / 0.00 / 0.00', C.warn])
  expect(panel).toContainEqual(expect.stringMatching(/^memory +8\.0 GB available of 16\.0 GB$/))
  expect(panel).toContainEqual(expect.stringMatching(/^cpu 2t +▅█ ↑$/))
  expect(panel).toContainEqual(expect.stringMatching(/^mem 2t +/))
  expect(panel).toContainEqual(
    expect.stringMatching(new RegExp(`^state +${hotLine('box', sys(12, 8 * 2 ** 30)).replace(/[.()]/g, '\\$&')}$`)),
  )
  expect(panel.at(-1)).toMatch(/^runs here +DD-1 working$/)
  expect(
    hostPanel('cool', { r: fac.cool, now: 0 }, () => undefined)
      .map(txt)
      .at(-1),
  ).toMatch(/^runs here +nothing$/)
})
// DD-141: the views' builds and the spend, off the rows from 100 columns, in the inspector.
test("the inspector: its views' builds and its spend", () => {
  const i = factoryItem(p1, 'DD-1', 'working', 0, {
    agent: 'claude',
    turns: 3,
    costUsd: 1.2,
    views: [
      { name: 'floorplan', state: 'ready', stage: 'gate' },
      { name: 'graphify', state: 'failed', stage: 'gate' },
    ],
  })
  const text = inspectLines(inspectOf(i, { items: [i], log: [], decisions: [], now: 0 }), 100).map(txt)
  expect(text).toContainEqual(expect.stringMatching(/^views +◆ floorplan$/))
  expect(text).toContainEqual(expect.stringMatching(/^ +✕ graphify$/))
  expect(text).toContainEqual(expect.stringMatching(/^agent +.*3\/\d+ turns · \$1\.2 of /))
})

// DD-141: projects sharing a tracker share its backlog: a ticket on either one's line is off it, the rest shown once,
// the newest updated first.
test("/factory: a shared tracker's backlog over all its projects", () => {
  const p2 = asProjectId('p2')
  const fac = { box: list([factoryItem(p1, 'DD-20', 'queued', 0), factoryItem(p2, 'DD-21', 'queued', 0)]) }
  state.tickets.set('o', {
    fetchedAt: 0,
    tickets: [
      { ...tk('DD-20', 'on p1', 'To Do', 'todo'), updatedAt: '2026-11-03T00:00:00.000Z' },
      { ...tk('DD-21', 'on p2', 'To Do', 'todo'), updatedAt: '2026-11-03T00:00:00.000Z' },
      { ...tk('DD-22', 'older', 'To Do', 'todo'), updatedAt: '2026-11-01T00:00:00.000Z' },
      { ...tk('DD-23', 'newer', 'To Do', 'todo'), updatedAt: '2026-11-02T00:00:00.000Z' },
    ],
  })
  try {
    const rows = factoryItems(
      { fac, cols: 120, now: 0 },
      { ...acts([], []), findProject: () => ({ origin: 'o' }) as never },
    )
    const b = rows.findIndex((x) => x.id === '#sec/backlog')
    expect(rows[b]!.left).toBe(`── ${t('factory.term.backlog')} · ${t('factory.backlogOf', { of: 2, n: 2 })}`)
    expect(rows.slice(b + 1, b + 3).map((x) => x.left)).toEqual(['DD-23     newer', 'DD-22     older'])
  } finally {
    state.tickets.delete('o')
  }
})

// Its place in the queue is its rank: a queued follow-up is never nested, so shift+↑↓ moves it where it shows.
test('/factory from 100 columns: a queued follow-up of a queued parent stays in queue order; shift reranks it', () => {
  const calls: unknown[][] = []
  const fac = {
    box: list([
      factoryItem(p1, 'DD-1', 'queued', 1, { rank: 1 }),
      factoryItem(p1, 'DD-3', 'queued', 2, { rank: 2 }),
      factoryItem(p1, 'DD-2', 'queued', 3, { rank: 3, spawnedFrom: 'DD-1' }),
    ]),
  }
  const rows = factoryItems({ fac, cols: 120, now: 0 }, acts([], calls))
  expect(rows.map((x) => x.id ?? '').filter((x) => x.startsWith('box/p1/'))).toEqual([
    'box/p1/DD-1',
    'box/p1/DD-3',
    'box/p1/DD-2',
  ])
  const kid = rows.find((x) => x.id === 'box/p1/DD-2')!
  expect(kid.lines).toHaveLength(2) // two lines, as every row but the backlog's
  expect(txt(kid.lines![0]!)).toStartWith('    DD-2 ') // no rail
  expect(txt(kid.lines![0]!)).toEndWith('queue #3 in p1')
  kid.shift!(-1)
  expect(calls).toEqual([['box', 'factory.rank', { project: 'p1', key: 'DD-2', before: 'DD-3' }]])
})

test('/factory: done goes to the shelf, its last SHELF_N; the backlog the tracker todo tickets off the line, enter opens one', () => {
  const shown: unknown[][] = []
  const done = Array.from({ length: 8 }, (_, n) => factoryItem(p1, `DD-${n + 1}`, 'kept', 0, { updatedAt: n }))
  const fac = { box: list([...done, factoryItem(p1, 'DD-20', 'queued', 0)]) }
  state.tickets.set('o', {
    fetchedAt: 0,
    tickets: [
      { ...tk('DD-20', 'on the line', 'To Do', 'todo'), updatedAt: '2026-11-02T00:00:00.000Z' },
      { ...tk('DD-21', 'next up', 'To Do', 'todo'), updatedAt: '2026-11-01T00:00:00.000Z' },
      tk('DD-22', 'started', 'In Progress', 'started'),
    ],
  })
  try {
    const rows = factoryItems(
      { fac, cols: 120, now: Date.parse('2026-11-03T11:00:00.000Z') },
      {
        ...acts([], []),
        findProject: () => ({ origin: 'o' }) as never,
        showTicket: async (...a) => void shown.push(a),
      },
    )
    const at = rows.findIndex((x) => x.id === '#sec/done')
    expect(rows[at]!.left).toBe(`── ${t('factory.sec.done')} · ${t('factory.shelfOf', { n: 6, of: 8 })}`)
    expect(rows.slice(at + 1, at + 7).map((x) => x.id)).toEqual(
      [8, 7, 6, 5, 4, 3].map((n) => `box/p1/DD-${n}`), // the newest first
    )
    expect(rows[at + 1]!.lines).toHaveLength(2)
    // the backlog before done, its rows one line
    const b = rows.findIndex((x) => x.id === '#sec/backlog')
    expect(b).toBeLessThan(at)
    expect(rows[b]!.left).toBe(`── ${t('factory.term.backlog')} · ${t('factory.backlogOf', { of: 1, n: 1 })}`)
    expect(rows[b + 1]).toMatchObject({ id: 'box/p1/backlog/DD-21', left: 'DD-21     next up' })
    expect(rows[b + 1]!.lines).toBeUndefined()
    void rows[b + 1]!.run!()
    expect(shown).toEqual([['DD-21', 'o', undefined, { host: 'box', project: 'p1' }]])
  } finally {
    state.tickets.delete('o')
  }
})

// DD-131, DD-141: hostd's merge queue is the line box's (factoryLine), not the held header's.
test("DD-131: the line box says hostd's merge queue; the held header its count", () => {
  const fac = {
    box: {
      ...list([factoryItem(p1, 'DD-1', 'pr', 0), factoryItem(p1, 'DD-2', 'pr', 1)]),
      configured: { [p1]: { merge: { signoff: 'protected' as const } } },
      mergeQueue: { [p1]: ['DD-2', 'DD-1'] },
    },
  }
  const held = factoryItems({ fac, cols: 90, now: 0 }, acts([], [])).find((x) => x.id === '#sec/held')!
  expect(held.left).toBe('── held · 2')
  const lines = factoryLine(
    { fac, s: lineStats([fac.box], []), narrow: false },
    { connectedHosts: () => ['box'], findProject: () => undefined },
  )
  expect(lines.map(txt)).toContain('merge queue 1 DD-2 → 2 DD-1 · in order, M1–M9 first')
})

// DD-125: the inspector's merge scale wraps to the side panel's width (termPanel at 172 columns): M1–M9 all shown.
test("the inspector's merge scale fits the side panel, all nine facts", () => {
  const i = factoryItem(asProjectId('p1'), 'DD-1', 'pr', 0, { mergeWait: 'waits for M6 (your accept)' })
  const w = termPanel(172) - 2,
    ls = inspectLines(inspectOf(i, { items: [i], log: [], decisions: [], now: 0 }), w)
  expect(Math.max(...ls.map(segW))).toBeLessThanOrEqual(w)
  const text = ls.map((l) => l.map((c) => (c === 'spin' ? '' : c[0])).join('')).join('\n')
  expect(text).toContain('✋ M6')
  expect(text).toContain('· M9')
})

test("a row's newest step types in from when it changed, then stands (DD-130)", () => {
  const i = factoryItem(asProjectId('p1'), 'DD-9', 'reviewing', 0)
  const cells = pathSegs(i, [], false, 200, true, 0, 1000)
  const head = cells.find((c): c is Exclude<Cell, 'spin'> => c !== 'spin' && c[2] === 'type')!
  expect(head[0]).toBe(t('factory.term.st.review'))
  expect(live(cells, 1000)).toBe(true)
  expect(live(cells, 1000 + (1000 * head[0].length) / 70)).toBe(false)
  expect(pathSegs(i, [], false, 200, true, 0).some((c) => c !== 'spin' && c[2] === 'type')).toBe(false)
})

test('a flash lights its cell till its end; a decision types its bars in one after another (DD-133)', () => {
  const flash: Cell[] = [['DD-9', C.text, 'lit', 2000]]
  expect(live(flash, 1999)).toBe(true)
  expect(live(flash, 2000)).toBe(false)
  const d = (question: 'class' | 'injected', id: number) => ({
    id,
    project: asProjectId('p1'),
    key: 'DD-9',
    run: 1,
    subject: 'gate' as const,
    matter: 'm',
    verdict: 'no',
    reason: null,
    text: null,
    by: 'decide',
    watch: null,
    outcome: 'applied' as const,
    pending: false,
    watchUsd: 0,
    ts: 0,
    updatedAt: 0,
    revises: null,
    question,
    p: 0.95,
  })
  const s = { fast: [d('class', 1), d('injected', 2)], product: undefined }
  const at = (l: Cell[]) => l.flatMap((c) => (c !== 'spin' && c[2] === 'fill' ? [c[3]] : []))
  expect(at(stageSegs(s, undefined, 120, 1000))).toEqual([1000, 1192, 1150, 1342]) // a bar's fifth cell after its four
  // each bar fills over 240 ms: · then its blocks
  const bar = stageSegs(s, undefined, 120, 1000).find(
    (c): c is Exclude<Cell, 'spin'> => c !== 'spin' && c[2] === 'fill',
  )!
  expect(live([bar], 1100)).toBe(true)
  expect(live([bar], 1240)).toBe(false)
  expect(at(stageSegs(s, undefined, 120))).toEqual([])
})
// DD-142: a decision's bar: 0.5–1 in five cells of eighth blocks, ┃ the 0.9 threshold between the fourth and the
// fifth; ok at .9 and up, else warn; a shadow answer a ghost (▓ ░, ┆), faint.
test('decisionBar: 0.5–1, the 0.9 threshold ┃, eighth blocks; a shadow a ghost', () => {
  expect(txt(decisionBar(0.96, true, 0.9))).toBe('████┃▋')
  expect(decisionBar(0.96, true, 0.9)[0]).toEqual(['████', C.ok])
  expect(txt(decisionBar(0.75, true, 0.9))).toBe('██▌·┃·')
  expect(decisionBar(0.75, true, 0.9)[0]).toEqual(['██▌', C.warn])
  expect(txt(decisionBar(0.8, false, 0.9))).toBe('▓▓▓·┆·')
  expect(decisionBar(0.8, false, 0.9)[0]).toEqual(['▓▓▓', C.faint])
  expect(txt(decisionBar(0.4, true, 0.9))).toBe('····┃·')
  // the mark and the colour at the configured pass: .8 ┃ after the third cell, .85 ok there
  expect(txt(decisionBar(0.85, true, 0.8))).toBe('███┃▌·')
  expect(decisionBar(0.85, true, 0.8)[0]).toEqual(['███', C.ok])
  // it fills from then, the cells past the mark after the ones before it (the fifth too)
  expect(decisionBar(0.96, true, 0.9, 500)).toEqual([
    ['████', C.ok, 'fill', 500],
    ['┃', C.dim],
    ['▋', C.ok, 'fill', 692],
  ])
})

// DD-142: the rungs: decide's answers (marked ✓ ✗ or their word; a shadow «shadow · not admitted»), each rung after ▸,
// the product deciding «…», the human's «you …» while it waits for them.
test("stageSegs: the matter's rungs as the design", () => {
  const d = (o: Partial<FactoryDecision>): FactoryDecision => ({
    id: 1,
    project: p1,
    key: 'DD-9',
    run: 1,
    subject: 'gate',
    matter: 'm',
    verdict: null,
    reason: null,
    text: null,
    by: 'decide',
    watch: null,
    outcome: 'applied',
    pending: false,
    watchUsd: 0,
    ts: 0,
    updatedAt: 0,
    revises: null,
    ...o,
  })
  const fast = [
    d({ id: 1, question: 'one_task', verdict: 'yes', p: 0.96 }),
    d({ id: 2, question: 'injected', verdict: 'yes', p: 0.92 }),
    d({ id: 3, question: 'class', verdict: 'standard', p: 0.91 }),
    d({ id: 4, question: 'clear', verdict: 'yes', p: 0.71, outcome: 'shadow' }),
  ] as (FactoryDecision & { question: DecideQuestion })[]
  const asked = txt(stageSegs({ fast, product: d({ id: 5, by: 'product:pm', outcome: 'asked' }) }, undefined, 200))
  // the watch on the product's decision, before it answers (DD-137 decidingOf): watch …
  expect(
    txt(
      stageSegs(
        { fast: [], product: d({ id: 5, by: 'product:pm', verdict: 'go', outcome: 'watching' }) },
        undefined,
        200,
      ),
    ),
  ).toBe('product «go»  ▸ watch …')
  // the pass per question: one_task at .95 marks after the fifth cell's half, .96 still ok
  expect(
    txt(stageSegs({ fast: fast.slice(0, 1), product: undefined }, { decide: { pass: { one_task: 0.7 } } }, 200)),
  ).toBe('decide one_task ██┃██▋.96✓')
  expect(asked).toBe(
    'decide one_task ████┃▋.96✓  injected ████┃▎.92✗  class ████┃▏.91 standard  clear ▓▓░·┆·.71 shadow · not admitted  ▸ product …',
  )
  const pending = txt(
    stageSegs(
      { fast: [], product: d({ id: 5, verdict: 'go', reason: 'in scope', outcome: 'confirm', pending: true }) },
      undefined,
      200,
    ),
  )
  expect(pending).toBe('product «go» in scope  ▸ you …')
})

// DD-142: a log line new to this read (motion.ts log) types in at 110 chars/s, ▌ at its end till it is done; none on
// the first read, none on a poll that changed nothing.
test('factoryLog: a new line types in with its cursor; the first read and an unchanged poll do not', () => {
  const row = (ts: number, to: FactoryLog['to']): FactoryLog => logRow(1, ts, 'working', to, null, 'DD-1')
  const a = { ...list([]), log: [row(1, 'claimed')] },
    b = { ...list([]), log: [row(1, 'claimed'), row(2, 'reviewing')] }
  const kinds = (fac: Record<string, Result<'factory.list'>>, now: number) =>
    factoryLog(fac, ['logbox'], 80, 5, now).map((l) => l.map((c) => (c === 'spin' ? '' : (c[2] ?? ''))))
  noteMotion('logbox', undefined, a, 1000) // the first read: nothing moves
  expect(kinds({ logbox: a }, 1000)).toEqual([['', '', '', '']])
  noteMotion('logbox', a, a, 1100) // an unchanged poll
  expect(kinds({ logbox: a }, 1100).flat().filter(Boolean)).toEqual([])
  noteMotion('logbox', a, b, 1200)
  const [old, neu] = factoryLog({ logbox: b }, ['logbox'], 80, 5, 1200)
  expect(old!.every((c) => c === 'spin' || c[2] === undefined)).toBe(true)
  expect(neu!.slice(0, -1).every((c) => c !== 'spin' && c[2] === 'log')).toBe(true)
  expect(neu!.at(-1)).toMatchObject(['▌', C.accent, 'till', expect.any(Number)])
  expect(live(neu!, 1200)).toBe(true)
  expect(live(neu!, 1200 + (segW(neu!) * 1000) / 110 + 10)).toBe(false)
})

// DD-142: the inspector as the design: the goal, project · host, when it came in; its builder → its inspector
// (read-only); the criteria inline; ◆ the matter's subject · verdict «text», its rungs numbered; ` ! doing` at its foot.
test("the inspector's panel: goal, where, came in, inspector read-only, criteria inline, the matter, the footer", () => {
  const [i] = reviewed.items
  const decision: FactoryDecision = {
    id: 1,
    project: p1,
    key: 'DD-7',
    run: 1,
    subject: 'gate',
    matter: 'fix it',
    verdict: 'go',
    reason: 'small',
    text: null,
    by: 'product:pm',
    watch: null,
    outcome: 'confirm',
    pending: true,
    watchUsd: 0,
    ts: 0,
    updatedAt: 0,
    revises: null,
  }
  const ls = inspectLines(
    inspectOf(i!, { items: reviewed.items, log: reviewed.log, decisions: [decision], now: 0 }),
    110,
    { goal: 'ship v2', where: 'duckdock · mini-1', came: Date.now(), doing: 'needs you: confirm', needs: true },
  ).map(txt)
  expect(ls).toContain('           goal: ship v2')
  expect(ls).toContain('kind       duckdock · mini-1')
  expect(ls).toContainEqual(expect.stringMatching(/^ {11}agent · \d\d:\d\d$/))
  expect(ls).toContain('reviewer   → inspector codex (read-only)')
  expect(ls).toContainEqual(expect.stringMatching(/^criteria   ✓ one {2}✗ two {2}· three$/))
  expect(ls).toContain('           ◆ gate · go  «fix it»')
  expect(ls).toContain('           2 product «go» small')
  expect(ls).toContain('           4 you …')
  expect(ls.at(-1)).toBe(' !   needs you: confirm')
})

// DD-142: the release graph: the human's sign-off a reversed ! badge, the recipe's test (R4) spinning, all facts held
// ok; a tag ● tagged, merged's colour, bold; a joined run its last steps, then where it stands, faint.
test('/factory from 100 columns: the release graph as the design', () => {
  const run = (key: string, wait: string) => factoryItem(p1, key, 'merged', 0, { releaseWait: wait })
  const at = (fac: Record<string, Result<'factory.list'>>) => factoryItems({ fac, cols: 200, now: 0 }, acts([], []))
  const line = (w: string) =>
    at({ box: list([run('DD-5', w)]) })
      .find((x) => x.id === 'box/p1/signoff')!
      .lines!.at(-1)!
  // hostd's own words: an R4 wait is stuck till something changes (no spinner); the recipe running ends (one)
  expect(line('waits for R4 (test failed on mini-1: exit 1 after 12s)').at(-1)).toEqual([
    '  waits for R4 (test failed on mini-1: exit 1 after 12s)',
    C.dim,
  ])
  expect(line(`${RECIPE_RUNNING}a81f3c9e5d2b`).slice(-3)).toEqual([
    ['  all facts hold · tag on the next tick', C.ok],
    [' ', C.dim],
    'spin',
  ])
  const rows = at({
    box: {
      ...list([run('DD-5', 'waits for R3 (dirty)')]),
      signoff: { [p1]: 'a81f3c9e5d2b77' },
      releases: {
        [p1]: { next: 'v0.4.13', sha: 'a81f3c9e5d2b77', tags: [{ tag: 'v0.4.12', sha: '9c4e2a7f1b3d5e', n: 7 }] },
      },
    },
  })
  const so = rows.find((x) => x.id === 'box/p1/signoff')!.lines!.at(-1)!
  expect(so.slice(-2)).toEqual([
    [' ! ', C.accent, 'rev'],
    [' you sign off a81f3c9e5d2b', C.accentText, 'b'],
  ])
  expect(rows.find((x) => x.id === 'box/p1/tag/v0.4.12')!.lines).toEqual([
    [
      ['● ', C['gh-done'], 'b'],
      ['v0.4.12 tagged', C['gh-done'], 'b'],
      [' 9c4e2a7f1b3d · 7 tickets', C.faint],
    ],
  ])
  const join = rows.find((x) => x.id === 'box/p1/DD-5')!.lines![0]!
  expect(join.at(-1)).toMatchObject([expect.stringMatching(/^ {3}merged · release waits/), C.faint])
})

// DD-142: a running row's spinner dims while its project's line is stopped (it finishes what it claimed).
test('/factory: the spinner dims while the line is stopped', () => {
  const box = list([factoryItem(p1, 'DD-1', 'claimed', 0)])
  const spin = (r: Result<'factory.list'>) =>
    factoryItems({ fac: { box: r }, cols: 200, now: 0 }, acts([], []))
      .find((x) => x.id === 'box/p1/DD-1')!
      .lines![0]!.find((c) => c === 'spin')
  expect(spin(box)).toBe('spin')
  // halted: a still frame, dim, nothing ticking
  const still = factoryItems(
    { fac: { box: { ...box, halted: { [p1]: { at: 0, by: 'the human' } } } }, cols: 200, now: 0 },
    acts([], []),
  ).find((x) => x.id === 'box/p1/DD-1')!.lines![0]!
  expect(still).not.toContain('spin')
  expect(still).toContainEqual(['⠿', C.dim])
})
