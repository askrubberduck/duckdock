import { decisionValue } from '../../client/factory-keys.ts'
import {
  acceptable,
  candidateFacts,
  candidateOf,
  chainOf,
  classable,
  classNames,
  classTip,
  epicOf,
  escapable,
  haltText,
  headOf,
  laneOf,
  lineProjects,
  nestOf,
  backlogOf,
  needsHuman,
  pipText,
  rankBefore,
  releaseLine,
  sectionsOf,
  mergeLine,
  SHELF_N,
  shelfOf,
  short,
  stagesOf,
  standing,
  titleOf,
  toPrOk,
  unownedOf,
  waysIn,
  roleName,
} from '../../client/lane.ts'
import { PROBE, providerOut, spent } from '../../client/look.ts'
import { decisionModels, type Slot } from '../../client/models.ts'
import { ageOf, FLASH_MS, MOTION_MS, type Motion } from '../../client/motion.ts'
import { ago, key, notify, state, type Key } from '../../client/store.ts'
import { hot, hotLine, PULSE_MS, pulsing, type Loads } from '../../client/system.ts'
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
import { statePip } from '../cards.tsx'
import { cut, width } from '../keys.ts'
import { writesDoc } from '../lane.ts'
import { C } from '../views.tsx'
import { decisionChoice } from './factory-settings.ts'
import { factCells, pathSegs, segW, stageSegs, termPanel } from './factory-term.ts'
import type { Item, Pop, Run, Cell, SetPop } from './pop.ts'

type Lists = Record<string, Result<'factory.list'>>
// fac: each connected host's factory.list, as /factory last read it.
// now: the time the rows are built (a row's run opens its choice then); clock: the time a later popup opens.
export type FactoryModel = { fac: Lists; loads?: Loads; cols: number; slots: Slot[] | undefined; now: number }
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

// A project's ways in (lane.ts waysIn), one row: its sources, its auto rules with the week cap's meter, its gate.
const waysRow = (id: string, w: ReturnType<typeof waysIn>): Item => {
  const used = w.pct === null ? 0 : Math.round(w.pct * 10),
    meter: Cell[] =
      w.pct === null
        ? []
        : [
            ['[', C.dim],
            ['■'.repeat(used), C.ok],
            ['□'.repeat(10 - used), C.faint],
            ['] ', C.dim],
          ]
  const text = `${t('factory.ways')} · ${w.srcText} · ${w.autoText} · ${w.gateText}`
  return {
    id: `${id}/ways`,
    left: `  ${text}`,
    right: '',
    keep: true,
    lines: [
      [
        ['  ', C.dim],
        [`${t('factory.ways')} · `, C.dim],
        [`${w.srcText} · `, C.text],
        ...meter,
        [`${w.autoText} · `, C.dim],
        [w.gateText, w.gate.p ? C.text : C.dim],
      ],
    ],
  }
}

// /factory's rows (see App's fac): each connected host's line by project, its head row, its items and their choices.
export function factoryItems(
  { fac, loads = {}, cols, slots, now }: FactoryModel,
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
  const rows = Object.entries(fac)
    .filter(([h]) => connectedHosts().includes(h))
    .flatMap(([host, r]) => {
      return lineProjects(r).flatMap((id): Item[] => {
        const halt = r.halted[id],
          halted = !!halt,
          paused = (r.paused ?? []).includes(id),
          name = findProject(host, id)?.name ?? id,
          a = r.admission?.[id]
        // The watch's admission: admitted k/n, else shadow (each decision the human's), and lost to a weekly run.
        const adm = !a
          ? ''
          : ` (${a.admitted ? t('factory.admitted', { agree: a.eval!.agree, n: a.eval!.n }) : `${t('factory.shadow')}${a.lost ? `, ${t('factory.lost')}` : ''}`})`
        const items = r.items.filter((i) => i.project === id),
          c = r.configured[id],
          hd = c && headOf(items, c),
          un = unownedOf(items)
        const reload = () => call(host, 'factory.list', {}).then((x) => setFac((m) => ({ ...m, [host]: x })))
        // Its watch and decide models (the app's pickers), a row of their own under its items (the project's row has no
        // room left): enter on it picks one, then the model; a local setting.
        const kn = (k: 'watch' | 'decide') => t(k === 'watch' ? 'factory.watchModel' : 'factory.decideModel')
        const spec = (k: 'watch' | 'decide') => c?.[k]?.model ?? t('factory.modelOff').toLowerCase()
        const models = `${kn('watch').toLowerCase()} ${spec('watch')}${adm} · ${kn('decide').toLowerCase()} ${spec('decide')}`
        const pickModel = (k: 'watch' | 'decide', typesafe?: string) => {
          setPop({
            k: 'choose',
            at: clock(),
            text: `${name}: ${kn(k)} ${spec(k)}`,
            ...decisionChoice(decisionModels(slots ?? [], c?.[k]?.model, typesafe), (model) =>
              run(
                call(host, 'settings.setLocal', {
                  project: id,
                  patch: { factory: { [k]: { model: decisionValue(false, model) } } },
                }).then(reload),
              ),
            ),
          })
        }
        const head: Item = {
          id: `${host}/${id}`,
          left: `── ${name} · ${host}${hd ? ` · ${hd.wip} · ${hd.week}` : ''}${un.n ? ` · ${t('factory.unowned', un)}` : ''}${halt ? ` · ${t('factory.halted')} · ${haltText(halt)}` : ''}${paused ? ` · ${t('factory.paused')}` : ''} ──`,
          right: t(halted ? 'factory.resume' : 'factory.halt'),
          fg: halted || paused ? C.err : C.text,
          keep: true,
          run: () => run(call(host, 'factory.halt', { project: id, on: !halted }).then(reload)),
        }
        const decision: Item[] = c
          ? [
              {
                id: `${host}/${id}/models`,
                left: `  ${models}`,
                right: '',
                fg: C.dim,
                keep: true,
                run: () =>
                  run(
                    call(host, 'settings.get', {}).then((v) =>
                      setPop((m) => ({
                        k: 'choose',
                        at: clock(),
                        up: m ?? undefined,
                        text: `${name}: ${models}`,
                        hint: `w ${kn('watch')} · d ${kn('decide')}`,
                        opts: {
                          w: () => pickModel('watch', v.host.typesafe?.model),
                          d: () => pickModel('decide', v.host.typesafe?.model),
                        },
                      })),
                    ),
                  ),
              },
              waysRow(`${host}/${id}`, waysIn(items, c, r.week[id])),
            ]
          : []
        // [factory.release]: the candidate's runs, the human's sign-off R5 waits on (factory.release_signoff), the last tags
        const so = r.signoff?.[id],
          rl = r.releases?.[id],
          runs = candidateOf(items)
        // The line in sections (sectionsOf), a header each; done off it, to the shelf. From 100 columns: the release
        // candidate's runs out of the lanes, under the sections as git log --graph joins them; a follow-up (spawnedFrom)
        // right under its parent in its section, unless it needs you or is queued (its place there is its rank, which
        // shift+↑↓ moves).
        const mid = cols >= 100,
          wide = cols >= 172,
          rel = mid ? runs : [],
          secs = sectionsOf(
            items.filter((i) => !rel.includes(i)),
            undefined,
            r.mergeQueue[id],
          ),
          lane = secs.flatMap((x) => x.rows)
        const secHead = (x: (typeof secs)[number]): Item => ({
          id: `${host}/${id}/sec/${x.lane}`,
          left: `── ${[t(`factory.sec.${x.lane}`), x.rows.length, x.note && (x.note === 'merge' ? t('factory.sec.mergeNote', { q: mergeLine(r.mergeQueue[id] ?? []) }) : t(x.note === 'blocked' ? 'factory.sec.blockedNote' : 'factory.sec.shiftNote'))].filter((v) => v !== undefined).join(' · ')}`,
          right: '',
          fg: x.lane === 'needs' ? C.accentText : x.lane === 'blocked' ? C.err : x.lane === 'running' ? C.text : C.dim,
          keep: true,
        })
        // The done shelf, its last SHELF_N; the backlog: the tracker's newest open tickets off the line, enter its page.
        const shelf = shelfOf(items, SHELF_N),
          origin = findProject(host, id)?.origin ?? undefined,
          backlog = backlogOf((origin && state.tickets.get(origin)?.tickets) || [], items)
        const room = cols - 6 - (termPanel(cols) && termPanel(cols) + 1) - 4 // the list's width (less the panel and its gap) less the mark and the glyph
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
                      ...(so
                        ? [
                            ['  ', C.text] satisfies Cell,
                            [t('factory.signoff', { sha: short(so) }), C.accentText, 'b'] satisfies Cell,
                          ]
                        : wait
                          ? [[`  ${wait === 'hold' ? t('factory.rel.hold') : wait}`, C.dim] satisfies Cell]
                          : []),
                    ],
                  ],
                },
              ]
            : []
        const tags: Item[] = (rl?.tags ?? []).map((x) => ({
          id: `${host}/${id}/tag/${x.tag}`,
          left: `  ● ${x.tag} ${short(x.sha)} · ${tn('factory.rel.tagged', x.n)}`,
          right: '',
          fg: C.dim,
          keep: true,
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
          compact,
        }: {
          i: FactoryItem
          depth: number
          join?: number
          compact?: boolean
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
            .map((n) => `${{ ready: '◆', building: '◌', failed: '✕' }[vstate(n)!]} ${n}  `)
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
          const kp = `${(i.run > 1 ? `${i.key}#${i.run}` : i.key).padEnd(9)} ${pipText(i)} `,
            kk = `${kp}${i.kind.padEnd(9)} ` // the lines' (100 columns and up): its kind too
          const left = `${kp}${i.class ? `${i.class} · ` : ''}${titleOf(i)}${i.parent ? ` · ${epicOf(i)}` : ''}`
          const fg =
            st.tone === 'need' ? C.accentText : st.tone === 'blocked' ? C.err : laneOf(i) === 'done' ? C.dim : undefined
          // 100+: a candidate's run one line on its rail (its last steps); another ticket its path, then where it stands
          // (a running one's spinner first) with its views and spend.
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
          const keyCell = (f: string): Cell =>
            flashAt !== undefined
              ? [kk, f, 'lit', flashAt + FLASH_MS]
              : i.state === 'claimed' && pulsing(host, now)
                ? [kk, f, 'lit', now + PULSE_MS]
                : [kk, f]
          const lead: Cell[] =
            join !== undefined
              ? [
                  ...rel.map((_, k): Cell => [
                    `${k < join ? '│' : k === join ? '●' : ' '} `,
                    k === join ? C.ok : C.faint,
                  ]),
                  keyCell(C.text),
                ]
              : [[depth ? `${'   '.repeat(depth - 1)}└─ ` : '', C.faint], keyCell(fg ?? C.text)]
          // a gate row's line 2: its matter's rungs (decide, product, watch) in place of where it stands
          const line2 = room - segW(lead) - width(vtag) - width(sp) - 2,
            stages = gate && mid && !compact ? stageSegs(stagesOf(r.decisions ?? [], i), c, line2, since('decide')) : []
          // compact (queued, blocked, the shelf): one line, as below 100
          const lines: Cell[][] | undefined =
            !mid || compact
              ? undefined
              : join !== undefined
                ? [[...lead, ...pathSegs(i, r.log, true, room - segW(lead), false, now, typeAt)]]
                : [
                    [...lead, ...pathSegs(i, r.log, !wide, room - segW(lead), true, now, typeAt)],
                    [
                      [' '.repeat(segW(lead)), C.text],
                      ...(running ? (['spin', [' ', C.text]] satisfies Cell[]) : []),
                      ...(stages.length
                        ? stages
                        : ([
                            doingAt === undefined
                              ? [cut(st.text, Math.max(8, line2 - (running ? 2 : 0))), fg ?? C.text]
                              : [cut(st.text, Math.max(8, line2 - (running ? 2 : 0))), fg ?? C.text, 'type', doingAt],
                          ] satisfies Cell[])),
                      [`  ${vtag}${sp}`, C.dim],
                    ],
                  ]
          return {
            ...(lines && { lines }),
            id: `${host}/${id}/${i.key}`,
            insp: true,
            ...(i.state === 'queued' && !i.blocked && { shift: (d: -1 | 1) => shift(i, d) }),
            view: () =>
              run(showTicket(i.key, findProject(host, id)?.origin ?? undefined, undefined, { host, project: id })),
            ...(join === undefined && { glyph: statePip(i.state) }), // a run's rail leads its row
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
        return [
          head,
          ...secs.flatMap((x) => [
            secHead(x),
            ...nestOf(x.rows, lane, mid).map((o) => rowOf({ ...o, compact: x.compact })),
          ]),
          ...rel.map((i, join) => rowOf({ i, depth: 0, join })),
          ...candidate,
          ...tags,
          ...(shelf.of
            ? [
                {
                  id: `${host}/${id}/shelf`,
                  left: `── ${t('factory.shelf')} · ${t('factory.shelfOf', { n: shelf.rows.length, of: shelf.of })}`,
                  right: '',
                  fg: C.dim,
                  keep: true,
                },
                ...shelf.rows.map((i) => rowOf({ i, depth: 0, compact: true })),
              ]
            : []),
          ...(backlog.of
            ? [
                {
                  id: `${host}/${id}/backlog`,
                  left: `── ${t('work.col.backlog')} · ${t('factory.backlogOf', { of: backlog.of, n: backlog.rows.length })}`,
                  right: '',
                  fg: C.dim,
                  keep: true,
                },
                ...backlog.rows.map((x): Item => ({
                  id: `${host}/${id}/backlog/${x.key}`,
                  left: `${x.key.padEnd(9)} ${x.title}`,
                  right: ago(now - Date.parse(x.createdAt ?? x.updatedAt)),
                  fg: C.dim,
                  run: () => run(showTicket(x.key, origin, undefined, { host, project: id })),
                })),
              ]
            : []),
          ...decision,
        ]
      })
    })
  // Each host's out providers first: enter brings one back (factory.providerResume).
  const outs = Object.entries(fac)
    .filter(([h]) => connectedHosts().includes(h))
    .flatMap(([host, r]) =>
      r.providers.map((x): Item => {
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
  // A hot host first (host.system, polled while /factory is open).
  const hots = connectedHosts().flatMap((h): Item[] => {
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
