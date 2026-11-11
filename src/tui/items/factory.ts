import {
  acceptable,
  BACKLOG_N,
  candidateFacts,
  candidateOf,
  chainOf,
  classable,
  classNames,
  classTip,
  epicOf,
  escapable,
  haltText,
  laneOf,
  heldWindow,
  laneOrder,
  lineProjects,
  nestOf,
  backlogOf,
  needsHuman,
  openBlockers,
  PIP_GLYPH,
  PIP_ROLE,
  pipsOf,
  pipText,
  queueIn,
  rankBefore,
  releaseLine,
  SHELF_N,
  shelfOf,
  short,
  stagesOf,
  standing,
  titleOf,
  toPrOk,
  unownedOf,
  roleName,
} from '../../client/lane.ts'
import { BLOCKED_GLYPH, PROBE, providerOut, spent, VIEW_LOOK } from '../../client/look.ts'
import { ageOf, FLASH_MS, MOTION_MS, type Motion } from '../../client/motion.ts'
import { ago, key, notify, state, type Key } from '../../client/store.ts'
import { hot, hotLine, type Loads, PULSE_MS, pulsing } from '../../client/system.ts'
import type { Client } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import {
  GATE,
  RUNNING,
  type FactoryItem,
  type Params,
  type Project,
  type Result,
  type ViewState,
  type ProjectId,
} from '../../protocol.ts'
import type { Ticket } from '../../tickets-shared.ts'
import { statePip } from '../cards.tsx'
import { cut, width } from '../keys.ts'
import { writesDoc } from '../lane.ts'
import { C } from '../views.tsx'
import { cutCells, factCells, type PathAt, pathSegs, segW, stageSegs, termPanel } from './factory-term.ts'
import type { Item, Pop, Run, Cell, SetPop } from './pop.ts'

type Lists = Record<string, Result<'factory.list'>>
// A follow-up's rails down to it: │ where that level's follow-up has one after it.
const railText = (rail: boolean[]) => rail.map((on) => (on ? '│  ' : '   ')).join('')
// fac: each connected host's factory.list, as /factory last read it.
// now: the time the rows are built (a row's run opens its choice then); clock: the time a later popup opens.
export type FactoryModel = { fac: Lists; loads?: Loads; cols: number; now: number }
export type FactoryActions = {
  clock: () => number
  setFac: (f: (m: Lists) => Lists) => void
  setPop: SetPop
  call: Client['call']
  run: Run
  tabTo: (k: Key | undefined) => unknown
  connectedHosts: () => string[]
  findProject: (host: string, id: ProjectId) => Project | undefined
  showTicket: (
    k: string,
    origin?: string,
    start?: () => unknown,
    line?: { host: string; project: ProjectId },
  ) => Promise<unknown>
  viewsOf: (host: string, project: ProjectId) => string[]
  openView: (host: string, p: Params<'view.open'>) => unknown
  viewsPop: (
    title: string,
    rows: { name: string; state?: ViewState['state']; open: () => unknown; rebuild: () => unknown }[],
  ) => unknown
  rebuildView: (host: string, p: Params<'view.run'>, key: string) => unknown
}

// /factory's rows (see App's fac): one set of sections over every connected host's projects, in the line's order:
// needs you (none: nothing needs you), running, queued, blocked (only with rows), held, release (from 100 columns the
// candidates' runs on their rails, the candidate, the last tags), backlog, done (the last SHELF_N); then the projects,
// a row each with its facts (name, host, no initiative, halted or paused, its watch and decide models): enter halts or
// resumes it. From 100 columns a ticket takes two lines and a follow-up (spawnedFrom) sits under its parent, wherever
// its parent's section, unless it needs you or its parent is in the release.
export function factoryItems(
  { fac, loads = {}, cols, now }: FactoryModel,
  {
    clock,
    setFac,
    setPop,
    call,
    run,
    tabTo,
    connectedHosts,
    findProject,
    showTicket,
    viewsOf,
    openView,
    viewsPop,
    rebuildView,
  }: FactoryActions,
): Item[] {
  const projects = Object.entries(fac)
    .filter(([h]) => connectedHosts().includes(h))
    .flatMap(([host, r]) => {
      return lineProjects(r).map((id) => {
        const halt = r.halted[id],
          paused = (r.paused ?? []).includes(id),
          name = findProject(host, id)?.name ?? id,
          a = r.admission?.[id]
        // The watch's admission: admitted k/n, else shadow (each decision the human's), and lost to a weekly run.
        const adm = !a
          ? ''
          : ` (${a.admitted ? t('factory.admitted', { agree: a.eval!.agree, n: a.eval!.n }) : `${t('factory.shadow')}${a.lost ? `, ${t('factory.lost')}` : ''}`})`
        const items = r.items.filter((i) => i.project === id),
          c = r.configured[id],
          un = unownedOf(items)
        const reload = () => call(host, 'factory.list', {}).then((x) => setFac((m) => ({ ...m, [host]: x })))
        const kn = (k: 'watch' | 'decide') =>
          t(k === 'watch' ? 'factory.watchModel' : 'factory.decideModel').toLowerCase()
        const spec = (k: 'watch' | 'decide') => c?.[k]?.model ?? t('factory.modelOff').toLowerCase()
        const label = [
          `${name} · ${host}`,
          un.n && t('factory.unowned', un),
          halt && `${t('factory.halted')} · ${haltText(halt)}`,
          paused && t('factory.paused'),
          c && `${kn('watch')} ${spec('watch')}${adm} · ${kn('decide')} ${spec('decide')}`,
        ]
          .filter(Boolean)
          .join(' · ')
        // [factory.release]: the candidate's runs, the human's sign-off R5 waits on (factory.release_signoff), the last tags
        const so = r.signoff?.[id],
          rl = r.releases?.[id],
          runs = candidateOf(items)
        // From 100 columns: the release candidate's runs out of the lanes, under the release header as git log --graph
        // joins them.
        const mid = cols >= 100,
          wide = cols >= 172,
          rel = mid ? runs : []
        const origin = findProject(host, id)?.origin ?? undefined
        // the list's width (less the panel and its gap) less the mark; below 100 the state glyph too
        const room = cols - 6 - (termPanel(cols) && termPanel(cols) + 1) - (mid ? 2 : 4)
        // The candidate's line: the tag it gets, its sha, R1–R5 from its runs' wait, then the wait (releaseLine) or the
        // sign-off, enter's; from 100 columns under the rails it closes. Under it the last tags, the tickets each shipped.
        const wait = releaseLine(runs[0]?.releaseWait),
          sha = rl?.sha ?? so
        const candidate: Item[] =
          runs.length || so
            ? [
                {
                  id: `${host}/${id}/signoff`,
                  left: `  ${so ? t('factory.signoff', { sha: short(so) }) : t('factory.rel.candidate')}`,
                  right: '',
                  keep: true,
                  ...(so && {
                    fg: C.accentText,
                    run: () => run(call(host, 'factory.release_signoff', { project: id, sha: so }).then(reload)),
                  }),
                  lines: [
                    ...(rel.length
                      ? [[[rel.length > 1 ? `├${'─┴'.repeat(rel.length - 2)}─┘` : '│', C.text] satisfies Cell]]
                      : []),
                    [
                      ['◉ ', so ? C.accentText : C.text, 'b'],
                      [
                        `${rl?.next ? t('factory.rel.candidateOf', { tag: rl.next }) : t('factory.rel.candidate')} `,
                        C.text,
                        'b',
                      ],
                      ...(sha ? [[`${short(sha)} `, C.dim] satisfies Cell] : []),
                      ['· ', C.faint],
                      ...factCells(candidateFacts(runs, so), true),
                      // the human's sign-off a badge; the recipe's test (R4) spinning; all held, ok
                      ...(so
                        ? ([
                            ['  ', C.text],
                            [' ! ', C.accent, 'rev'],
                            [` ${t('factory.rel.youSignOff', { sha: short(so) })}`, C.accentText, 'b'],
                          ] satisfies Cell[])
                        : wait === 'hold'
                          ? [[`  ${t('factory.rel.hold')}`, C.ok] satisfies Cell]
                          : wait
                            ? ([
                                [`  ${wait}`, C.dim],
                                ...(wait.startsWith('waits for R4') ? ([[' ', C.dim], 'spin'] satisfies Cell[]) : []),
                              ] satisfies Cell[])
                            : []),
                    ],
                  ],
                },
              ]
            : []
        // the last tags: ● the tag tagged, its sha and how many tickets shipped, merged's colour
        const tags: Item[] = (rl?.tags ?? []).map((x) => ({
          id: `${host}/${id}/tag/${x.tag}`,
          left: `  ● ${x.tag} ${short(x.sha)} · ${tn('factory.rel.tagged', x.n)}`,
          right: '',
          fg: C.dim,
          keep: true,
          ...(mid && {
            lines: [
              [
                ['● ', C['gh-done'], 'b'],
                [t('factory.rel.tag', { tag: x.tag }), C['gh-done'], 'b'],
                [` ${short(x.sha)} · ${tn('factory.rel.tagged', x.n)}`, C.faint],
              ],
            ],
          }),
        }))
        // shift+↑↓ on a queued row: past its neighbour in the project's queue (factory.rank).
        const shift = (i: FactoryItem, d: -1 | 1) => {
          const before = rankBefore(items, i, d)
          if (before !== undefined) run(call(host, 'factory.rank', { project: id, key: i.key, before }).then(reload))
        }
        const rowOf = ({
          i,
          depth,
          join,
          kids = 0,
          rail = [],
        }: {
          i: FactoryItem
          depth: number
          join?: number
          kids?: number
          rail?: boolean[]
        }): Item => {
          const chat = state.hosts.find((h) => h.name === host)?.sessions.find((x) => x.id === i.session)
          const open = chat ? () => tabTo(key(host, chat.id)) : undefined
          const waiting = i.state === 'waiting-human',
            pr = i.state === 'pr',
            running = RUNNING.includes(i.state),
            gate = GATE.includes(i.state),
            delivered = i.state === 'delivered'
          const toPr = waiting && toPrOk(i, r.configured[id]) // the human's, over the reviewer
          // Its question (answered in its chat) or watchdog note first: what needs the human now.
          // Its links (blocked: its reason names what it waits for); who waits for it is the app's card alone (a PR's URL fills the row).
          // The product's decision on it: with the product (or under watch), or the human's to confirm (y / n on a gate row).
          const d = (r.decisions ?? []).find((x) => x.project === id && x.key === i.key && !x.question),
            ruling = d?.pending && d.outcome !== 'escalated' ? d : undefined
          const product = d && !d.pending && t(`factory.outcome.${d.outcome}`) // pending: its reason says so
          const confirm = (ok: boolean) => () =>
            run(call(host, 'factory.confirm', { project: id, decision: ruling!.id, ok }))
          const why = [
            product,
            i.ask && `? ${i.ask.questions[0]?.text ?? ''}`,
            i.dispute && t('factory.disputes', { id: i.dispute.criterion }),
            i.asking && t('factory.asksTo', { to: i.asking.to === 'human' ? t('factory.human') : i.asking.to }),
            delivered && i.acceptor !== 'human' && t('factory.roleAccepts', { role: roleName(i.acceptor) }),
            i.acceptedBy?.startsWith('role:') && t('factory.acceptedBy', { who: roleName(i.acceptedBy) }),
            i.watch,
            ...(i.blocked ? [] : i.blockedBy.map((k) => t('factory.after', { key: k }))),
            i.spawnedFrom && t('factory.from', { key: i.spawnedFrom }),
            i.state === 'accepted' && i.acceptedBy !== 'human' ? null : i.reason,
          ]
            .filter(Boolean)
            .join(' · ') // a role's: who accepted it is the row, its note the choice's
          const verdict = (v: 'go' | 'kill') => () =>
            run(call(host, 'factory.gate', { project: id, key: i.key, verdict: v }))
          // A write batch: its rows, checked unless unchecked here (a digit toggles one) or changed in the tracker since;
          // an edit's diff, the rest the agent's text fenced (shown, never rendered). g applies the checked ones in order.
          const writesPop = (off: number[], at = now): void => {
            const ws = i.writes!,
              rows = ws.flatMap((w, n) => (w.changed || off.includes(n) ? [] : [n]))
            const doc = writesDoc(ws, off)
            const flip = (o: number[], n: number) =>
              ws[n]?.changed ? o : o.includes(n) ? o.filter((x) => x !== n) : [...o, n]
            const toggle = (n: number) => () => writesPop(flip(off, n), 0)
            // t: any rows by number (a batch holds up to 30; digits reach the first 9)
            const pick = () =>
              setPop({
                k: 'rename',
                text: t('factory.writes.pickRows', { of: ws.length }),
                q: '',
                save: async (v) =>
                  writesPop(
                    v
                      .split(/[\s,]+/)
                      .map(Number)
                      .filter((n) => Number.isInteger(n) && n >= 1 && n <= ws.length)
                      .reduce((o, n) => flip(o, n - 1), off),
                    0,
                  ),
              })
            pop({
              k: 'choose',
              at,
              text: `${i.key}: ${titleOf(i)} · ${t('factory.writes.checked', { n: rows.length, of: ws.length })}`,
              doc,
              hint: `↑↓ ${t('factory.scroll')} · 1–${Math.min(9, ws.length)} ${t('factory.writes.toggle')} · t ${t('factory.writes.pick')} · g ${t('factory.writes.apply')} · k ${t('factory.kill')}`,
              opts: {
                ...Object.fromEntries(ws.slice(0, 9).map((_, n) => [String(n + 1), toggle(n)])),
                t: pick,
                ...(rows.length && {
                  g: () => run(call(host, 'factory.gate', { project: id, key: i.key, verdict: 'go', rows })),
                }),
                k: verdict('kill'),
              },
            })
          }
          const accept = (v: 'accept' | 'reject' | 'seen') => () =>
            run(call(host, 'factory.accept', { project: id, key: i.key, verdict: v }))
          const dispute = (v: 'keep' | 'drop') => () =>
            run(call(host, 'factory.dispute', { project: id, key: i.key, verdict: v }))
          // its popup's: the latest verdict and its reviewer chat's agent and model, as the app's card
          const revs = i.reviewer
            ? state.hosts.find((h) => h.name === host)?.sessions.find((x) => x.id === i.reviewer)
            : undefined
          const facts = {
            verdict: i.verdict,
            verdictBy: revs && `${revs.agent} ${revs.model ?? t('common.default')}`,
          }
          const scroll = i.verdict || i.dispute ? `↑↓ ${t('factory.scroll')} · ` : ''
          // The app's queue row: key, pips, title (its epic's key and title), where it stands with its state pip, its spend (short);
          // the needs-you accent, the blocked red. Where it stands takes what the row leaves past the key and pips (the
          // popup's inner width less the mark and pip): those are never cut away behind it, the title may be.
          const st = standing(i, items, c),
            sp = spent(i.turns, i.costUsd, true)
          // Its first view: v in its popup opens it; its last build's state a glyph on the row (◆ ready, ◌ building, ✕ failed).
          // Its views: v in its popup opens the one, or chooses among several; each last build a glyph (◆ ready, ◌ building, ✕ failed).
          const vns = viewsOf(host, id),
            vstate = (name: string) => i.views?.find((x) => x.name === name)?.state
          const vtag = vns
            .filter(vstate)
            .map((n) => `${VIEW_LOOK[vstate(n)!].glyph} ${n}  `)
            .join('')
          const vopen = (name: string) => openView(host, { project: id, key: i.key, name })
          const v = () =>
            vns.length === 1
              ? vopen(vns[0]!)
              : viewsPop(
                  t('view.chooser', { key: i.key }),
                  vns.map((name) => ({
                    name,
                    state: vstate(name),
                    open: () => vopen(name),
                    rebuild: () => rebuildView(host, { project: id, key: i.key, name }, i.key),
                  })),
                )
          // its class (c in its popup, not a write batch's): a digit picks one, factory.class
          const names = classNames(c)
          const classPop = () =>
            setPop({
              k: 'choose',
              at: clock(),
              text: `${i.key}: ${i.class ? classTip(i) : t('factory.class')}`,
              hint: names.map((x, n) => `${n + 1} ${x}`).join(' · '),
              opts: Object.fromEntries(
                names.map((x, n) => [
                  String(n + 1),
                  () => run(call(host, 'factory.class', { project: id, key: i.key, class: x })),
                ]),
              ),
            })
          // needs you: why it runs (its epic, the goal) under what it asks, as the app's entry
          const pop = (y: Extract<Pop, { k: 'choose' }>) => {
            const x0 = needsHuman(i)
              ? { ...y, text: `${y.text}\n${t('factory.chain', { chain: chainOf(i, c?.product?.goal) })}` }
              : y
            const x =
              classable(i) && !i.writes
                ? {
                    ...x0,
                    hint: `${x0.hint ? `${x0.hint} · ` : ''}c ${t('factory.classSet', { cls: i.class ?? '—' })}`,
                    opts: { ...x0.opts, c: classPop },
                  }
                : x0
            setPop(
              vns.length
                ? { ...x, hint: `${x.hint ? `${x.hint} · ` : ''}v ${t('view.key')}`, opts: { ...x.opts, v } }
                : x,
            )
          }
          const kp = `${(i.run > 1 ? `${i.key}#${i.run}` : i.key).padEnd(9)} ${pipText(i)} `
          const left = `${kp}${i.class ? `${i.class} · ` : ''}${titleOf(i)}${i.parent ? ` · ${epicOf(i)}` : ''}`
          const needs = st.tone === 'need',
            ended = laneOf(i) === 'done'
          const fg = needs ? C.accentText : st.tone === 'blocked' ? C.err : ended ? C.dim : undefined
          // 100+: a candidate's run one line on its rail (its last steps); another ticket its path, then where it stands.
          // motion (motion.ts): its newest step and where it stands type in, its decide bars one after another; its key
          // flashes on a verdict, a question, an acceptance or a stop, and while a check just started on its host
          const mk = `${host}/${id}/${i.key}`,
            since = (m: Motion) => {
              const a = ageOf(m, mk, now)
              return a < MOTION_MS ? now - a : undefined
            },
            typeAt = since('step'),
            flashAt = since('flash'),
            doingAt = since('doing')
          // its key in the text's colour: the accent, bold, when it needs you; dim once ended
          const kt = `${(i.run > 1 ? `${i.key}#${i.run}` : i.key).padEnd(9)} `,
            kf = needs ? C.accentText : ended ? C.dim : C.text
          const keyCell: Cell =
            flashAt !== undefined
              ? [kt, kf, 'lit', flashAt + FLASH_MS]
              : i.state === 'claimed' && pulsing(host, now)
                ? [kt, kf, 'lit', now + PULSE_MS]
                : needs
                  ? [kt, kf, 'b']
                  : [kt, kf]
          // each pip its own colour (PIP_ROLE), the one waiting for you bold; then its kind, faint, from 172 columns
          const pips: Cell[] = [
            ...pipsOf(i).map((x): Cell => (x === 'w' ? [PIP_GLYPH[x], C.accent, 'b'] : [PIP_GLYPH[x], C[PIP_ROLE[x]]])),
            [' ', C.dim],
            ...(wide ? [[cut(i.kind, 9).padEnd(10), C.faint] satisfies Cell] : []),
          ]
          const lead: Cell[] =
            join !== undefined
              ? [
                  ...rel.map((_, k): Cell => [
                    `${k < join ? '│' : k === join ? '●' : ' '} `,
                    k === join ? C['gh-done'] : C.faint,
                  ]),
                  keyCell,
                  ...pips,
                ]
              : [
                  [`${railText(rail.slice(0, -1))}${depth ? (rail.at(-1) ? '├─ ' : '└─ ') : ''}`, C.faint],
                  needs ? [' ! ', C.accent, 'rev'] : ['   ', C.dim],
                  [' ', C.dim],
                  keyCell,
                  ...pips,
                ]
          // where it stands, line 2: a gate row's matter's rungs (decide, product, watch); else muted, faint once ended,
          // warn while its build waits at its provider, red blocked; needs you: the accent, the matter's text after it
          const line2 = room - segW(lead) - 2,
            sg = stagesOf(r.decisions ?? [], i),
            stages = gate && mid ? stageSegs(sg, line2, since('decide')) : []
          const matter = needs
            ? (i.ask?.questions[0]?.text ?? i.asking?.question ?? i.dispute?.text ?? ruling?.matter)
            : undefined
          const tone = needs
            ? C.accentText
            : st.tone === 'blocked'
              ? C.err
              : i.waitUntil && i.waitUntil > now
                ? C.warn
                : ended
                  ? C.faint
                  : C.dim
          const doing = cut(st.text, Math.max(8, line2))
          // its place in its project's queue, or its open blockers; its place in the merge queue; a merged one's window
          const pos: Cell | undefined =
            i.state !== 'queued'
              ? undefined
              : i.blocked
                ? [`${BLOCKED_GLYPH} ${openBlockers(i, items).join(' ')}`, C.err]
                : [t('factory.term.st.inProject', { n: queueIn(items, id).indexOf(i) + 1, project: name }), C.text]
          // the product deciding it now (asked), or the watch on its decision
          const deciding = sg.product?.outcome,
            hw = heldWindow(i, c, now)
          const at: PathAt = {
            ...((deciding === 'asked' || deciding === 'watching') && {
              live: t(deciding === 'asked' ? 'factory.stage.product' : 'factory.stage.watch'),
            }),
            ...(pos && { queue: pos }),
            host,
            mergeAt: (r.mergeQueue[id] ?? []).indexOf(i.key) + 1,
            ...(hw && { held: t('factory.term.st.held', { left: Math.ceil(hw.left / 86_400_000), days: hw.days }) }),
            fg: kf,
            stopped: !!halt,
          }
          // below 100: one line (left, right)
          const lines: Cell[][] | undefined = !mid
            ? undefined
            : join !== undefined
              ? [
                  cutCells(
                    [
                      ...lead,
                      ...pathSegs(i, r.log, true, room - segW(lead), false, now, typeAt, { ...at, last: 6 }),
                      [`   ${st.text}`, C.faint],
                    ],
                    room,
                  ),
                ]
              : [
                  [...lead, ...pathSegs(i, r.log, !wide, room - segW(lead), true, now, typeAt, at)],
                  [
                    // the rails go on: │ under a follow-up with one after it, and under the └ of its own
                    [`${railText(rail)}${kids ? '│' : ''}`.padEnd(segW(lead)), C.faint],
                    ...(stages.length
                      ? stages
                      : ([
                          doingAt === undefined ? [doing, tone] : [doing, tone, 'type', doingAt],
                          ...(matter && line2 - width(doing) > 6
                            ? [
                                [
                                  `  «${cut(matter.replace(/\s+/g, ' '), line2 - width(doing) - 4)}»`,
                                  C.dim,
                                ] satisfies Cell,
                              ]
                            : []),
                        ] satisfies Cell[])),
                  ],
                ]
          return {
            ...(lines && { lines }),
            id: `${host}/${id}/${i.key}`,
            insp: true,
            ...(i.state === 'queued' && !i.blocked && { shift: (d: -1 | 1) => shift(i, d) }),
            view: () =>
              run(showTicket(i.key, findProject(host, id)?.origin ?? undefined, undefined, { host, project: id })),
            ...(!mid && { glyph: statePip(i.state) }), // below 100 its state's glyph leads its row
            left,
            right: `${vtag}${cut(st.text, Math.max(8, Math.min(cols - 4, 100) - 4 - 5 - Math.min(width(left), 20) - width(sp) - width(vtag) - 2))}  ${sp}`,
            fg,
            run: delivered
              ? () =>
                  pop({
                    k: 'choose',
                    at: now,
                    text: `${i.key}: ${t('factory.delivered')}`,
                    card: titleOf(i),
                    doc: i.result ?? '',
                    hint: `↑↓ ${t('factory.scroll')} · a ${t('factory.accept')} · r ${t('factory.reject')}${open ? ` · o ${t('tui.k.open')}` : ''}`,
                    opts: { a: accept('accept'), r: accept('reject'), ...(open && { o: open }) },
                  })
              : i.report
                ? () =>
                    pop({
                      k: 'choose',
                      at: now,
                      text: `${i.key}: ${t('factory.report', { role: roleName(i.acceptedBy ?? '') })}${i.reason ? ` (${i.reason})` : ''}`,
                      card: titleOf(i),
                      doc: i.result ?? '',
                      hint: `↑↓ ${t('factory.scroll')} · s ${t('factory.seen')}`,
                      opts: { s: accept('seen') },
                    })
                : gate && i.writes
                  ? () => writesPop([])
                  : gate
                    ? () =>
                        pop({
                          k: 'choose',
                          at: now,
                          text: `${i.key}: ${i.prompt.split('\n')[0]} (${why})`,
                          // the product's reason and its text (a model's), fenced: shown, never rendered
                          ...(ruling && {
                            card: ruling.matter,
                            note: '',
                            doc: [ruling.reason, ...(ruling.text ? ['', '```', ruling.text, '```'] : [])].join('\n'),
                          }),
                          hint: `${ruling ? `↑↓ ${t('factory.scroll')} · y ${t('factory.confirm')} · n ${t('factory.rejectDecision')} · ` : ''}g ${t('factory.go')} · k ${t('factory.kill')}`,
                          opts: {
                            g: verdict('go'),
                            k: verdict('kill'),
                            ...(ruling && { y: confirm(true), n: confirm(false) }),
                          },
                        })
                    : running
                      ? () =>
                          pop({
                            k: 'choose',
                            at: now,
                            text: `${i.key}: ${why || t(`factory.state.${i.state}`)}`,
                            ...(i.asking && !i.dispute && { ask: i.asking }),
                            ...facts,
                            ...(i.dispute && { dispute: i.dispute }),
                            hint: `${scroll}${i.dispute ? `k ${t('factory.keep')} · d ${t('factory.dropCriterion')} · ` : ''}s ${t('factory.stop')}${open ? ` · o ${t('tui.k.open')}` : ''}`,
                            opts: {
                              ...(i.dispute && { k: dispute('keep'), d: dispute('drop') }),
                              s: () => run(call(host, 'factory.stop', { project: id, key: i.key })),
                              ...(open && { o: open }),
                            },
                          })
                      : // queued: its ticket's text as the line read it (read only: its kind, criteria and blockers are the ticket's), its link
                        i.state === 'queued'
                        ? () =>
                            pop({
                              k: 'choose',
                              at: now,
                              text: `${i.key}: ${i.url ?? t(`factory.state.${i.state}`)}`,
                              doc: i.prompt,
                              hint: `↑↓ ${t('factory.scroll')}${open ? ` · o ${t('tui.k.open')}` : ''}`,
                              opts: { ...(open && { o: open }) },
                            })
                        : // its escaped run blocks a release: settled (factory.settle), it no longer does
                          i.unsettled
                          ? () =>
                              pop({
                                k: 'choose',
                                at: now,
                                text: `${i.key}: ${st.text}`,
                                ...facts,
                                hint: `${scroll}s ${t('factory.settle')}${open ? ` · o ${t('tui.k.open')}` : ''}`,
                                opts: {
                                  s: () => run(call(host, 'factory.settle', { project: id, key: i.key }).then(reload)),
                                  ...(open && { o: open }),
                                },
                              })
                          : // held (merged, or accepted in its window): an escaped defect told (factory.escape), its reason required, as the app's row
                            escapable(i)
                            ? () =>
                                pop({
                                  k: 'choose',
                                  at: now,
                                  text: `${i.key}: ${st.text}`,
                                  ...facts,
                                  hint: `${scroll}e ${t('factory.escape')}${open ? ` · o ${t('tui.k.open')}` : ''}`,
                                  opts: {
                                    e: () =>
                                      setPop({
                                        k: 'rename',
                                        text: `${i.key}: ${t('factory.escapeWhy')}`,
                                        q: '',
                                        save: (why) =>
                                          why.trim()
                                            ? call(host, 'factory.escape', {
                                                project: id,
                                                key: i.key,
                                                reason: why.trim(),
                                              })
                                                .then(() => call(host, 'factory.list', {}))
                                                .then((x) => setFac((m) => ({ ...m, [host]: x })))
                                            : Promise.reject(new Error(t('factory.escapeWhy'))),
                                      }),
                                    ...(open && { o: open }),
                                  },
                                })
                            : (!waiting && !pr) || i.busy
                              ? open
                              : () =>
                                  pop({
                                    k: 'choose',
                                    at: now,
                                    text: `${i.key}: ${i.reason ?? t(`factory.state.${i.state}`)}`,
                                    ...facts,
                                    hint: `${scroll}${waiting ? `q ${t('factory.requeue')} · ` : ''}${toPr ? `p ${t('factory.toPr')} · ` : ''}${acceptable(i, c) ? `a ${t('factory.accept.sha', { sha: short(i.sha!) })} · ` : ''}d ${t('factory.drop')}${open ? ` · o ${t('tui.k.open')}` : ''}`,
                                    opts: {
                                      ...(acceptable(i, c) && { a: accept('accept') }),
                                      ...(waiting && {
                                        q: () =>
                                          run(
                                            call(host, 'factory.resolve', {
                                              project: id,
                                              key: i.key,
                                              to: 'queued',
                                            }),
                                          ),
                                      }),
                                      ...(toPr && {
                                        p: () => (
                                          notify(`${i.key}: ${t('lane.need.busy')}`),
                                          run(call(host, 'factory.resolve', { project: id, key: i.key, to: 'pr' }))
                                        ),
                                      }),
                                      d: () =>
                                        run(call(host, 'factory.resolve', { project: id, key: i.key, to: 'dropped' })),
                                      ...(open && { o: open }),
                                    },
                                  }),
          }
        }
        // the release's rows: the candidate's runs on their rails, the candidate, the last tags
        const release = [...rel.map((i, join) => rowOf({ i, depth: 0, join })), ...candidate, ...tags]
        const ticketRow = (x: Ticket): Item => ({
          id: `${host}/${id}/backlog/${x.key}`,
          left: `${x.key.padEnd(9)} ${x.title}`,
          right: ago(now - Date.parse(x.createdAt ?? x.updatedAt)),
          fg: C.dim,
          run: () => run(showTicket(x.key, origin, undefined, { host, project: id })),
        })
        const project: Item = {
          id: `${host}/${id}`,
          left: label,
          right: t(halt ? 'factory.resume' : 'factory.halt'),
          fg: halt || paused ? C.err : C.text,
          keep: true,
          run: () => run(call(host, 'factory.halt', { project: id, on: !halt }).then(reload)),
        }
        return {
          host,
          all: items,
          items: items.filter((i) => !rel.includes(i)),
          rowOf,
          release,
          candidate: rl?.next && (runs.length || so) ? { tag: rl.next, n: runs.length } : undefined,
          queue: r.mergeQueue[id] ?? [],
          origin,
          ticketRow,
          project,
        }
      })
    })
  // one set of sections over all of them: each item its project's row builder
  const mid = cols >= 100
  const of = new Map(projects.flatMap((p) => p.items.map((i) => [i, p] as const)))
  const onLine = laneOrder([...of.keys()]).filter((i) => laneOf(i) !== 'done')
  const proj = (i: FactoryItem) => of.get(i)!
  const room = cols - 6 - (termPanel(cols) && termPanel(cols) + 1) - 2
  // a section's header: ─ its label in its colour, its count and note faint, ─ to the frame's edge (below 100 its words)
  // ids in a namespace no host takes (a host's begin with its name)
  const head = (k: string, label: string, n: string, fg: string): Item => {
    const left = `── ${label} · ${n}`
    return {
      id: `#sec/${k}`,
      left,
      right: '',
      fg,
      keep: true,
      ...(mid && {
        lines: [
          [
            ['─ ', C.faint],
            fg === C.accentText ? [label, fg, 'b'] : [label, fg],
            [` ${n} `, C.faint],
            ['─'.repeat(Math.max(0, room - width(label) - width(n) - 4)), C.faint],
          ],
        ],
      }),
    }
  }
  // each section's rows as drawn (nestOf, across lanes from 100 columns): a follow-up under its parent wherever that
  // is, counted there; a section left empty so hides (but needs you), blocked hides empty
  const sections = (['needs', 'running', 'queued', 'blocked', 'held'] as const).flatMap((l): Item[] => {
    const rs = onLine.filter((i) => laneOf(i) === l),
      drawn = nestOf(rs, onLine, mid, true)
    if ((l === 'blocked' || rs.length) && !drawn.length && l !== 'needs') return []
    const rank = l === 'queued' && drawn.length > 1 ? ` · ${t('factory.sec.shiftNote')}` : ''
    return [
      head(
        l,
        t(`factory.sec.${l}`),
        `${drawn.length}${rank}`,
        l === 'needs'
          ? drawn.length
            ? C.accentText
            : C.dim
          : l === 'blocked'
            ? C.err
            : l === 'running'
              ? C.text
              : C.dim,
      ),
      ...drawn.map((x) => proj(x.i).rowOf(x)),
      ...(l === 'needs' && !drawn.length
        ? [{ id: '#sec/needs/none', left: `    ${t('factory.sec.noNeeds')}`, right: '', fg: C.faint, keep: true }]
        : []),
    ]
  })
  const cands = projects.flatMap((p) => (p.candidate ? [p.candidate] : []))
  const shelf = shelfOf([...of.keys()], SHELF_N)
  // the backlog: each tracker's open tickets off the line of all its projects, the newest updated first over them all
  const origins = [...new Set(projects.flatMap((p) => (p.origin ? [p.origin] : [])))]
  const open = origins.map((o) => {
    const ps = projects.filter((p) => p.origin === o)
    return {
      first: ps[0]!,
      b: backlogOf(
        state.tickets.get(o)?.tickets ?? [],
        ps.flatMap((p) => p.all),
        Infinity,
      ),
    }
  })
  const backlog = open
    .flatMap(({ first, b }) => b.rows.map((x) => ({ x, row: first.ticketRow })))
    .sort((a, b) => b.x.updatedAt.localeCompare(a.x.updatedAt))
    .slice(0, BACKLOG_N)
  const backlogN = open.reduce((n, x) => n + x.b.of, 0)
  const rows = projects.length
    ? [
        ...sections,
        head(
          'release',
          t('factory.term.release'),
          cands.length
            ? cands.map((x) => `${x.tag} ${t('factory.term.joined', { n: x.n })}`).join(' · ')
            : t('factory.term.noCandidate'),
          C.text,
        ),
        ...projects.flatMap((p) => p.release),
        head('backlog', t('factory.term.backlog'), t('factory.backlogOf', { of: backlogN, n: backlog.length }), C.dim),
        ...backlog.map(({ x, row }) => row(x)),
        head('done', t('factory.sec.done'), t('factory.shelfOf', { n: shelf.rows.length, of: shelf.of }), C.dim),
        ...shelf.rows.map((i) => proj(i).rowOf({ i, depth: 0 })),
        head('projects', t('factory.sec.projects'), String(projects.length), C.dim),
        ...projects.map((p) => p.project),
      ]
    : []
  // Below 100 columns (no band, no line box): each host's out providers first, enter brings one back
  // (factory.providerResume); then a hot host (host.system, polled while /factory is open).
  const narrow = !mid ? connectedHosts().filter((h) => fac[h]) : []
  const outs = narrow.flatMap((host) =>
    fac[host]!.providers.map((x): Item => {
      const o = providerOut(x)
      return {
        id: `${host}/provider/${x.key}`,
        left: `${o.text}${o.probes ? ` ${PROBE.repeat(o.probes)}` : ''} · ${host}`,
        right: t('factory.providerResume'),
        fg: C[o.role],
        keep: true,
        run: () =>
          run(
            call(host, 'factory.providerResume', { key: x.key }).then(() =>
              call(host, 'factory.list', {}).then((y) => setFac((m) => ({ ...m, [host]: y }))),
            ),
          ),
      }
    }),
  )
  const hots = narrow.flatMap((h): Item[] => {
    const s = loads[h]?.at(-1)
    return s && hot(s) ? [{ id: `${h}/hot`, left: hotLine(h, s), right: '', fg: C.warn }] : []
  })
  return [
    ...hots,
    ...outs,
    ...(rows.length
      ? rows
      : [{ left: Object.keys(fac).length ? t('factory.empty') : t('common.loading'), right: '', fg: C.dim }]),
  ]
}
