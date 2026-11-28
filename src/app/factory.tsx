/** @jsxImportSource react */
// The Factory screen (overlay "factory", design-factory-floor §2–§5): every connected host's line (factory.list, polled
// while open, again when hostd says it changed) as one screen. On top the board's cells (fmt.ts board: LINE, WORK,
// YOU, WAIT, FAIL, a provider out), the project switcher (All or one: it filters everything below), the views [Floor]
// [Board] and ? (the vocabulary), ⋯ (halt, resume, the enqueue form, a project's models) and ⚙ (its numbers and
// settings, factory-metrics.tsx; M too). Then
// the YOU strip: one entry per thing the human owes (a gate proposal, an agent's question, a document, a dispute, a
// merge's accept M5/M6, a release's sign-off R5, a decision, a lesson, a lost admission), a line of its question and
// one button. A chip, a card or an entry opens the ticket card (factory-card.tsx) with its answer form on top: the
// forms are factory-needs.tsx's and factory-gate.tsx's. Each item's words are fmt.ts's: board codes, not translated.
// Motion is a change of state only (motion.ts); a ticket the line dropped by itself (done or canceled outside) says
// so in one toast at the bottom, 4 s.
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { board, fmt, type Cell, type FmtCtx, oneSignoff, PHASES, CONDS } from '../client/fmt.ts'
import {
  acceptable,
  backlogOf,
  classable,
  classNames,
  escapable,
  GATE_KEYS,
  gateVerdicts,
  needsYou,
  refinable,
  refine,
  short,
  stoppable,
  titleOf,
  whyLine,
  wipMax,
} from '../client/lane.ts'
import { providerOut } from '../client/look.ts'
import { gateChoices } from '../client/models.ts'
import { noteMotion } from '../client/motion.ts'
import { peekTickets, readSettings } from '../client/scope.ts'
import { msg, state } from '../client/store.ts'
import { FACTORY_FALLBACK_MS, onFactory } from '../client/ticket-lane.ts'
import { feed } from '../client/views.ts'
import { t } from '../i18n/index.ts'
import {
  GATE,
  OFF_LINE,
  RUNNING,
  type FactoryItem,
  type FactoryKind,
  type ProjectId,
  type Result,
  type Session,
  needsHuman,
} from '../protocol.ts'
import { drawer, ticketCard, type CardTab } from './factory-card.tsx'
import { EnqueueForm, flipId } from './factory-enqueue.tsx'
import { board as boardView, BOARD_UI, floor, useMoves, type Back, type BoardUi, type Tok } from './factory-floor.tsx'
import { gateForm, type GateEntry } from './factory-gate.tsx'
import { ReleaseInspect, type InspectAct } from './factory-inspect.tsx'
import { metricsPanel } from './factory-metrics.tsx'
import { inboxOf, type NeedEntry } from './factory-needs.tsx'
import { openView, projectsOf, viewTip, type FactoryProject } from './factory-parts.tsx'
import { enqueueAt, fitting, originOf } from './factory-pool.ts'
import { useMetrics } from './hooks/use-metrics.ts'
import { chipMenu, lineMenu } from './items/factory.ts'
import { keyOf, letter } from './keys.ts'
import type { Client } from './modals.tsx'
import { loadout } from './models.tsx'
import { Menu, Popover, type Anchor, type MenuItems } from './ui/menu.tsx'
import { IconButton } from './ui/ui.tsx'

export interface Enqueue {
  host: string
  project: string
  key: string
} // host, project: "" when not settled
export type Lists = Record<string, Result<'factory.list'>> // by host

export type SetUp = (host: string, project?: string) => void // no project: the host's and the app's factory settings

export type FactoryView = 'floor' | 'board'
// What the sidebar shows of the Factory: the human's entries, the gate's, the first set-up project (its settings).
export interface FactoryCounts {
  needs: number
  gate: number
  first?: { host: string; id: string }
}
// A project's colour (its stripe), by its place on the screen.
const pcOf = (n: number) => `var(--series-${(n % 8) + 1})`
const TOAST_MS = 4000

// A YOU strip entry: its key, the action (board code), its question in a line, its one button; k: the card it opens.
type You = {
  k: string
  key: string
  pc?: string
  action: string
  q: string
  btn: { label: string; act: () => unknown }
  fail?: boolean // it waits for you on a failure (a failed review, a dispute, a run back from its limits)
  ts?: number // since when
}
const YOU_N = 3 // the strip's entries shown before its +N (a phone's: 1, CSS)

export function Factory({
  client,
  pre,
  item,
  fv = 'floor',
  go,
  close,
  nav,
  openChat,
  openTicket,
  setUp,
  openProject,
  onCounts,
}: {
  client: Client
  pre?: Enqueue
  item?: string // the card to open once its item is on the line: host/project/key
  fv?: FactoryView
  go: (fv: FactoryView) => void
  close: () => void
  nav?: ReactNode
  openChat: (host: string, s: Session) => void
  openTicket?: (key: string) => void
  setUp: SetUp
  openProject: (host: string, id: ProjectId) => void // the project's settings page
  onCounts?: (n: FactoryCounts) => void
}) {
  const [lists, setLists] = useState<Lists>({})
  const [err, setErr] = useState('')
  const [tick, setTick] = useState(0)
  const [notes, setNotes] = useState<Record<string, string>>({}) // a form's note, by its k
  const [kinds, setKinds] = useState<Record<string, FactoryKind>>({}) // a gate item's kind as the human set it, by k
  const [classes, setClasses] = useState<Record<string, string>>({}) // a gate item's class as the human set it, by k
  const [off, setOff] = useState<Record<string, number[]>>({}) // a write batch's rows the human flipped from their default (checked; changed: unchecked), as flipId, by k
  const [form, setForm] = useState(!!pre) // the enqueue form under the bar
  const [legend, setLegend] = useState(false) // ? the vocabulary
  const [met, setMet] = useState(false) // ⚙ the numbers
  const [proj, setProj] = useState('') // the project picked (host/id), '' All
  const [open, setOpen] = useState('') // the card open: an item's host/project/key, else a strip entry's k
  const [rel, setRel] = useState('') // the release panel open: host/project
  const [ctx, setCtx] = useState<{ at: Anchor; items: MenuItems } | null>(null) // a menu: ⋯, or a chip's
  const [escaping, setEscaping] = useState({ k: '', why: '' }) // a held run's escaped defect being told
  const [toast, setToast] = useState({ text: '', at: 0 })
  const [floorUi, setFloorUi] = useState({ all: false }) // the Floor's queue stack opened
  const [boardUi, setBoardUi] = useState<BoardUi>(BOARD_UI) // the Board's folds, opened cells, phone column, drag
  const [more, setMore] = useState(false) // the open card's details
  const [tab, setTab] = useState<CardTab>('log') // the open card's tab
  const [allYou, setAllYou] = useState(false) // the YOU strip opened past its first entries
  useEffect(() => (setMore(false), setTab('log')), [open])
  const box = useRef<HTMLElement>(null)
  useMoves(box)
  const connected = () => state.hosts.filter((h) => h.connected).map((h) => h.name)
  const up = connected()
  const [typesafe, setTypesafe] = useState<Record<string, string | undefined>>({}) // each host's TypeSafe model, for the pickers
  useEffect(() => onFactory(client, () => setTick((n) => n + 1)), [])
  // a ticket the line dropped by itself since the last read (done or canceled in its tracker): one line, 4 s
  const outside = (was: Result<'factory.list'> | undefined, r: Result<'factory.list'>) => {
    for (const i of r.items) {
      const why = i.why?.code === 'outside' ? i.why.args.how : undefined
      const o = was?.items.find((x) => x.project === i.project && x.key === i.key)
      if (why && i.state === 'dropped' && o && o.state !== 'dropped')
        setToast({
          text: t(why === 'done' ? 'factory.toast.done' : 'factory.toast.canceled', { key: i.key }),
          at: Date.now(),
        })
    }
  }
  useEffect(() => {
    if (!toast.text) return
    const x = setTimeout(() => setToast({ text: '', at: 0 }), TOAST_MS)
    return () => clearTimeout(x)
  }, [toast.at])
  useEffect(() => {
    let live = true,
      timer: Timer | undefined
    void Promise.all(
      up.flatMap((h) => [
        client.call(h, 'factory.list', {}).then(
          (r) =>
            live && (feed(h, r.items), setLists((m) => (noteMotion(h, m[h], r), outside(m[h], r), { ...m, [h]: r }))),
          () => {},
        ),
        readSettings(client.call, h).then(
          (r) => live && setTypesafe((m) => ({ ...m, [h]: r.host.typesafe?.model })),
          () => {},
        ),
      ]),
    ).then(() => void (live && (timer = setTimeout(() => setTick((n) => n + 1), FACTORY_FALLBACK_MS))))
    return () => void ((live = false), clearTimeout(timer))
  }, [tick, up.join()])
  const act = (p: Promise<unknown>) =>
    p.then(
      () => (setErr(''), setTick((n) => n + 1)),
      (e) => setErr(msg(e)),
    )
  // A waiting item's To PR (a push and gh pr create): its buttons give way to a progress line till the call is back.
  const [going, setGoing] = useState('')
  const resolve = (host: string, k: string, project: ProjectId, key: string, to: 'queued' | 'pr' | 'dropped') => {
    if (to === 'pr') setGoing(k)
    return act(client.call(host, 'factory.resolve', { project, key, to })).finally(() =>
      setGoing((g) => (g === k ? '' : g)),
    )
  }

  // The projects shown (set up, with items or halted), each its colour; the one picked filters what follows.
  const shown = Object.entries(lists).filter(([host]) => up.includes(host))
  const every = projectsOf(shown),
    pc = new Map(every.map((p, n) => [p, pcOf(n)])),
    projects = every.filter((p) => !proj || `${p.host}/${p.id}` === proj)
  useEffect(() => void (proj && !every.some((p) => `${p.host}/${p.id}` === proj) && setProj('')), [proj, every.length])
  const ctxOf = (p: FactoryProject): FmtCtx => ({
    items: p.items,
    config: p.config,
    decisions: p.decisions,
    halted: !!p.halted,
    mergeQueue: p.mergeQueue,
    providers: lists[p.host]?.providers,
    release: p.releases,
    signoff: p.signoff,
  })
  // Every ticket on the line (a dropped one off it, but one sent back to its author), with its words.
  const toks: Tok[] = projects.flatMap((p) =>
    p.items
      .filter((i) => i.state !== 'dropped' || i.notReady)
      .map((i) => ({ p, i, k: `${p.host}/${p.id}/${i.key}`, f: fmt(i, ctxOf(p)), pc: pc.get(p)! })),
  )
  const openUsageChat = (k: string) => {
    const tok = toks.find((x) => x.k === k)
    const chat = tok?.i.usageLimit && chatOf(tok.p.host, tok.i, tok.i.usageLimit.session)
    if (tok && chat) openChat(tok.p.host, chat)
    else setOpen(k)
  }
  const chatOf = (host: string, i: FactoryItem, id = i.session) =>
    state.hosts.find((h) => h.name === host)?.sessions.find((s) => s.id === id)

  // The forms (factory-needs.tsx): a lost admission, a proposed lesson, a pending decision, a waiting item. A busy
  // one (its To PR under way) shows its progress line, never counted.
  let primary: (() => unknown) | undefined
  const prim = (f: () => unknown) => ((primary ??= f), f)
  const note = (k: string) => ({
    value: notes[k] ?? '',
    onChange: (e: { target: { value: string } }) => setNotes({ ...notes, [k]: e.target.value }),
  })
  const clear = (k: string) => () => setNotes((n) => ({ ...n, [k]: '' }))
  const where = (p: FactoryProject) => `${p.name} · ${p.host}`
  const inbox = inboxOf(
    {
      client,
      notes,
      going,
      needs: toks.filter((x) => needsHuman(x.i) || x.i.busy).map(({ p, i, k }) => ({ p, i, k })),
      ruling: projects.flatMap((p) => p.decisions.filter((d) => d.pending).map((d) => ({ p, d }))),
      lost: projects.filter((p) => p.admission?.lost),
      proposed: projects.flatMap((p) =>
        (lists[p.host]?.lessons ?? []).filter((l) => l.project === p.id).map((l) => ({ p, l })),
      ),
    },
    { openChat, setNotes, act, resolve, chatOf, prim, note, clear, where },
  )
  // an entry's item: its project's ticket of that key
  const tokOf = (x: NeedEntry) =>
    x.item
      ? toks.find((y) => y.i === x.item)
      : toks.find(
          (y) =>
            x.k.startsWith(`${y.p.host}/`)
            && y.i.key === x.key
            && y.p.decisions.some((d) => `${y.p.host}/${d.id}` === x.k),
        )

  // The gate (factory-gate.tsx): a proposal's verdict with its note, kind, class and a write batch's rows.
  const checked = (x: GateEntry) =>
    (x.i.writes ?? []).flatMap((w, n) => (!w.changed !== !!off[x.k]?.includes(flipId(w, n)) ? [n] : []))
  const verdict = (x: GateEntry, v: 'go' | 'clarify' | 'defer' | 'research' | 'kill') =>
    act(
      client
        .call(x.p.host, 'factory.gate', {
          project: x.p.id,
          key: x.i.key,
          verdict: v,
          ...(notes[x.k]?.trim() && { note: notes[x.k] }),
          ...(v !== 'research' && v !== 'kill' && kinds[x.k] && kinds[x.k] !== x.i.kind && { kind: kinds[x.k] }),
          ...(v === 'go' && classes[x.k] && classes[x.k] !== x.i.class && { class: classes[x.k] }),
          ...(v === 'go' && x.i.writes && { rows: checked(x) }),
        })
        .then(clear(x.k)),
    )
  const gateActs = { setKinds, setClasses, setOff, prim, note, where, checked, verdict }

  // An item's acts: its card's buttons and its chip's menu.
  const call =
    (
      x: Tok,
      m: 'factory.stop' | 'factory.accept' | 'factory.resolve' | 'factory.settle' | 'factory.class',
      rest: object = {},
    ) =>
    () =>
      act(client.call(x.p.host, m, { project: x.p.id, key: x.i.key, ...rest } as never))
  const actsOf = (x: Tok): InspectAct[] => {
    const { p, i } = x,
      chat = chatOf(p.host, i)
    return [
      ...(acceptable(i, p.config)
        ? [
            {
              label: t('factory.accept.sha', { sha: short(i.sha!) }),
              title: i.sha!,
              act: call(x, 'factory.accept', { verdict: 'accept' }),
              primary: true,
            },
          ]
        : []),
      ...(i.state === 'proposed' && refinable(i) // a waiting-human one's: its Needs you card
        ? [
            {
              label: t('factory.refine'),
              title: t('factory.refineTip'),
              act: () => act(refine(client.call, p.host, i).then((s) => openChat(p.host, s))),
            },
          ]
        : []),
      ...(stoppable(i) ? [{ label: t('factory.stop'), act: call(x, 'factory.stop') }] : []),
      ...(i.state === 'pr'
        ? [{ label: t('factory.drop'), act: call(x, 'factory.resolve', { to: 'dropped' }), danger: true }]
        : []),
      ...(i.unsettled
        ? [{ label: t('factory.settle'), title: t('factory.settleWhy'), act: call(x, 'factory.settle') }]
        : []),
      ...(escapable(i)
        ? [
            {
              label: t('factory.escape'),
              // its reason's field, on its card
              act: () => (setEscaping(escaping.k === x.k ? { k: '', why: '' } : { k: x.k, why: '' }), setOpen(x.k)),
            },
          ]
        : []),
      ...p.views.map((name) => {
        const v = i.views?.find((y) => y.name === name)
        return {
          label: name,
          title: viewTip(v, name),
          disabled: v?.state === 'building',
          act: () => openView(p.host, i, name),
        }
      }),
      ...(classable(i) && !GATE.includes(i.state)
        ? classNames(p.config)
            .filter((c) => c !== i.class)
            .map((c) => ({ label: t('factory.classSet', { cls: c }), act: call(x, 'factory.class', { class: c }) }))
        : []),
      ...(openTicket && i.url ? [{ label: t('work.menu.openTicket'), act: () => openTicket(i.key) }] : []),
      ...(chat ? [{ label: t('work.openChat'), act: () => openChat(p.host, chat) }] : []),
    ]
  }
  const menu = (k: string, at: { x: number; y: number }) => {
    const x = toks.find((y) => y.k === k)
    if (x)
      setCtx({
        at,
        items: [
          ...actsOf(x).map(({ label, title, danger, disabled, act }) => ({ label, title, danger, disabled, act })),
          null,
          { label: t('factory.card.open'), act: () => setOpen(k) },
        ],
      })
  }

  // The answer form an item's card opens with: its gate verdict, its entries' forms, its merge's accept, its release's
  // sign-off, a held run's escape; null: it waits for no one.
  const formOf = (x: Tok): ReactNode => {
    const { p, i } = x,
      parts: ReactNode[] = []
    if (GATE.includes(i.state)) parts.push(<div key="gate">{gateForm(x, { kinds, classes, off }, gateActs)}</div>)
    for (const e of inbox.filter((e) => tokOf(e) === x))
      parts.push(
        <div
          key={e.k}
          className="fac-det"
          {...e.attr}
        >
          <p>{e.why}</p>
          {e.body()}
        </div>,
      )
    if (i.state === 'pr' && x.f.cond === 'YOU' && acceptable(i, p.config))
      parts.push(
        <div key="merge">
          <p>{t('factory.q.merge', { sha: short(i.sha!), wait: whyLine(i.mergeWhy) })}</p>
          <button
            className="sm primary"
            onClick={prim(call(x, 'factory.accept', { verdict: 'accept' }))}
          >
            {t('factory.accept.sha', { sha: short(i.sha!) })}
          </button>
        </div>,
      )
    if (x.f.cond === 'YOU' && x.f.phase === 'RELEASE' && p.signoff)
      parts.push(
        <div key="signoff">
          <p>{t('factory.q.signoff', { tag: p.releases?.next ?? '', sha: short(p.signoff) })}</p>
          <button
            className="sm primary"
            onClick={prim(() =>
              act(client.call(p.host, 'factory.release_signoff', { project: p.id, sha: p.signoff! })),
            )}
          >
            {t('factory.signoff', { sha: short(p.signoff) })}
          </button>
        </div>,
      )
    if (escaping.k === x.k)
      parts.push(
        <div
          key="escape"
          className="fac-acts"
          data-escape={i.key}
        >
          <input
            autoFocus
            aria-label={t('factory.escapeWhy')}
            placeholder={t('factory.escapeWhy')}
            value={escaping.why}
            onChange={(e) => setEscaping({ k: x.k, why: e.target.value })}
          />
          <button
            className="sm primary"
            disabled={!escaping.why.trim()}
            onClick={() =>
              act(
                client
                  .call(p.host, 'factory.escape', { project: p.id, key: i.key, reason: escaping.why.trim() })
                  .then(() => setEscaping({ k: '', why: '' })),
              )
            }
          >
            {t('factory.escapeSend')}
          </button>
        </div>,
      )
    return parts.length ? parts : null
  }

  // The YOU strip: an entry per YOU item, then the entries on no item (a lesson, an admission, a decision of a ticket
  // not shown); a one-click act as its button where it needs no words, else Answer, opening its card.
  const question = (x: Tok) => {
    const { i, p } = x,
      e = inbox.find((y) => tokOf(y) === x)
    return GATE.includes(i.state)
      ? t('factory.q.gate', { title: titleOf(i) })
      : i.state === 'pr' && acceptable(i, p.config)
        ? t('factory.q.merge', { sha: short(i.sha!), wait: whyLine(i.mergeWhy) })
        : x.f.phase === 'RELEASE' && p.signoff
          ? t('factory.q.signoff', { tag: p.releases?.next ?? '', sha: short(p.signoff) })
          : i.asking?.to === 'human'
            ? i.asking.question
            : i.dispute
              ? `${i.dispute.criterion}: ${i.dispute.text}`
              : i.state === 'delivered'
                ? t('factory.q.accept', { title: titleOf(i) })
                : (e?.why ?? (whyLine(i.why) || titleOf(i)))
  }
  const answer = (k: string) => ({ label: t('factory.you.open'), act: () => setOpen(k) })
  const mine = oneSignoff(
    toks.filter((x) => x.f.cond === 'YOU'),
    (x) => x.p.signoff,
  )
  const yous: You[] = [
    ...mine.map((x): You => {
      const { p, i } = x,
        d = p.decisions.find((d) => d.pending && d.key === i.key)
      const btn =
        x.f.detail === 'confirm' && d
          ? {
              label: t('factory.confirm'),
              act: () => act(client.call(p.host, 'factory.confirm', { project: p.id, decision: d.id, ok: true })),
            }
          : i.state === 'proposed' && !i.writes && !i.notReady
            ? { label: t('factory.enqueue'), act: () => verdict(x, 'go') }
            : i.state === 'pr' && acceptable(i, p.config)
              ? {
                  label: t('factory.accept.sha', { sha: short(i.sha!) }),
                  act: call(x, 'factory.accept', { verdict: 'accept' }),
                }
              : x.f.phase === 'RELEASE' && p.signoff
                ? {
                    label: t('factory.signoff', { sha: short(p.signoff) }),
                    act: () => act(client.call(p.host, 'factory.release_signoff', { project: p.id, sha: p.signoff! })),
                  }
                : i.report
                  ? { label: t('factory.seen'), act: call(x, 'factory.accept', { verdict: 'seen' }) }
                  : answer(x.k)
      return {
        k: x.k,
        key: i.key,
        pc: x.pc,
        action: x.f.detail,
        q: question(x),
        btn,
        fail: (!!i.verdict && !i.verdict.pass) || !!i.dispute || i.state === 'waiting-human',
        ts: i.updatedAt,
      }
    }),
    ...inbox
      .filter((e) => !tokOf(e))
      .map((e): You => ({
        k: e.k,
        key: e.key,
        action: e.row.split(':')[0]!,
        q: e.why,
        btn: answer(e.k),
        ...(e.ts && { ts: e.ts }),
      })),
  ].sort((a, b) => +!!b.fail - +!!a.fail || (a.ts ?? Infinity) - (b.ts ?? Infinity)) // a failure's first, then the oldest

  // The board's cells over the projects shown; the line stops when all of them halt.
  const outs = [...new Set(projects.map((p) => p.host))].flatMap((host) =>
    (lists[host]?.providers ?? []).map((p) => ({ ...p, host })),
  )
  // Needs you as the badge and serve's push count it (lane.ts needsYou): over the hosts shown, and over the project picked
  // (its cut of its host's list and chats) for the YOU cell; the strip may group rows, the number is that one rule.
  const sessionsOf = (h: string) => state.hosts.find((x) => x.name === h)?.sessions ?? []
  const needs = shown.reduce((n, [h, r]) => n + needsYou(r, sessionsOf(h)), 0)
  const cut = (h: string, r: Result<'factory.list'>, id: ProjectId) =>
    needsYou(
      {
        items: r.items.filter((i) => i.project === id),
        decisions: r.decisions.filter((d) => d.project === id),
        lessons: r.lessons.filter((l) => l.project === id),
        admission: r.admission[id] ? { [id]: r.admission[id] } : {},
        ...(r.signoff?.[id] && { signoff: { [id]: r.signoff[id] } }),
        ...(r.settingsError?.[id] && { settingsError: { [id]: r.settingsError[id] } }),
      },
      sessionsOf(h).filter((s) => s.workspace.projectId === id),
    )
  // A project whose settings do not read (hostd's settingsError): a row each under the bar, the one picked alone.
  const broken = shown.flatMap(([host, r]) =>
    (state.hosts.find((x) => x.name === host)?.projects ?? []).flatMap(({ id, name }) => {
      const error = r.settingsError?.[id],
        p = every.find((x) => x.host === host && x.id === id)
      return error && (!proj || proj === `${host}/${id}`) ? [{ host, id, name, error, pc: p && pc.get(p) }] : []
    }),
  )
  const shownNeeds = proj ? projects.reduce((n, p) => n + cut(p.host, lists[p.host]!, p.id), 0) : needs
  const stopped = !!projects.length && projects.every((p) => p.halted),
    cells: Cell[] = board(
      toks.filter((x) => x.f.cond !== 'YOU' || mine.includes(x)).map((x) => x.f), // YOU as the strip counts it
      {
        work: toks.filter((x) => RUNNING.includes(x.i.state)).length,
        wip: wipMax(projects.map((p) => lists[p.host]!)),
        stopped,
        providers: outs,
        you: Math.max(0, shownNeeds - mine.length), // YOU in all: needsYou's count
      },
    )
  const gateN = every.reduce((n, p) => n + p.items.filter((i) => GATE.includes(i.state)).length, 0)
  const first = every.find((p) => p.config)
  const firstK = first ? `${first.host}/${first.id}` : ''
  const none = up.length > 0 && up.every((h) => lists[h]) && !every.length,
    unset = every.filter((p) => !p.config && p.items.some((i) => !OFF_LINE.includes(i.state)))
  useEffect(
    () => void onCounts?.({ needs, gate: gateN, ...(first && { first: { host: first.host, id: first.id } }) }),
    [needs, gateN, firstK],
  )
  // ? the vocabulary; M the numbers; G the enqueue form; F, B the views; ⌘↵ the open card's primary act; never while
  // typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (
        e.defaultPrevented
        || el?.closest?.('.menu, .modal, .q-card')
        || (el?.closest && el.tagName !== 'BODY' && !el.closest('.factory, .ff-drawer'))
      )
        return
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') return primary && (e.preventDefault(), void primary())
      if (e.key === 'Escape' && met) return (e.preventDefault(), setMet(false))
      if (e.key === 'Escape' && open) return (e.preventDefault(), setOpen(''))
      if (e.metaKey || e.ctrlKey || e.altKey || el?.isContentEditable || el?.matches?.('input, textarea, select'))
        return
      const k = letter(e),
        cur = toks.find((x) => x.k === open)
      if (keyOf(e) === '?' || (e.shiftKey && e.code === 'Slash')) setLegend((v) => !v)
      else if (k === 'm' && !open) setMet((v) => !v)
      else if (k === 'g' && !open) setForm((f) => !f)
      else if ((k === 'f' || k === 'b') && !open) go(k === 'f' ? 'floor' : 'board')
      else if (cur && GATE.includes(cur.i.state) && k && GATE_KEYS[k] && gateVerdicts(cur.i).includes(GATE_KEYS[k]))
        void verdict(cur, GATE_KEYS[k])
      else return
      e.preventDefault()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  const halt = (ps: FactoryProject[], on: boolean) =>
    act(Promise.all(ps.map((p) => client.call(p.host, 'factory.halt', { project: p.id, on }))))
  const lineItems = () =>
    lineMenu(
      { projects: every, form },
      {
        toggleForm: () => setForm((f) => !f),
        halt,
        resumeAuto: (p) => act(client.call(p.host, 'factory.resume', { project: p.id })),
        setUp,
        models: (p, k) => gateChoices(loadout(), p.config?.[k]?.model, typesafe[p.host]),
        setModel: (p, k, model) =>
          act(
            client.call(p.host, 'settings.setLocal', {
              project: p.id,
              patch: { factory: { [k]: { model: model ?? false } } },
            }),
          ),
      },
    )
  // The backlog: each tracker's open tickets on no line yet, under the projects it may go to.
  const backlog: Back[] = [...new Set(projects.map(originOf).filter((o): o is string => !!o))].flatMap((origin) =>
    backlogOf(
      peekTickets(origin)?.tickets ?? [],
      projects.flatMap((p) => p.items),
      Infinity,
    ).rows.map((x) => {
      const ps = fitting(projects, origin, x.key)
      return { origin, x, pc: pc.get(ps[0]!) ?? pcOf(0), ids: ps.map((p) => p.id).join(' ') }
    }),
  )
  const settingsOf = projects.find((p) => p.config) ?? first
  const cur = toks.find((x) => x.k === open),
    entry = !cur ? inbox.find((e) => e.k === open) : undefined
  useEffect(() => void (open && !cur && !entry && setOpen('')), [open, !!cur, !!entry])
  const [want, setWant] = useState(item)
  useEffect(
    () => void (want && toks.some((x) => x.k === want) && (setOpen(want), setWant(undefined))),
    [want, toks.length],
  )
  const relP = every.find((p) => `${p.host}/${p.id}` === rel)
  const metrics = useMetrics(client, [...new Set(projects.map((p) => p.host))], met)
  return (
    <section
      ref={box}
      className="work factory ff"
      aria-label={t('factory.title')}
    >
      <div
        className="bar work-bar ff-top"
        data-tauri-drag-region
      >
        {nav}
        <b className="ttl">{t('factory.title')}</b>
        <div
          className="annr"
          data-board-cells
        >
          {cells.map((c, n) =>
            c.agent ? (
              // a provider out: its next probe as the tip; a click brings it back (factory.providerResume)
              <button
                key={n}
                className={`ac ${c.id} lit`}
                data-cell={c.id}
                title={outs
                  .filter((p) => p.agent === c.agent)
                  .map((p) => providerOut(p).text)
                  .join('\n')}
                onClick={() =>
                  act(
                    Promise.all(
                      outs
                        .filter((p) => p.agent === c.agent)
                        .map((p) => client.call(p.host, 'factory.providerResume', { key: p.key })),
                    ),
                  )
                }
              >
                {c.text}
              </button>
            ) : (
              <span
                key={n}
                className={`ac ${c.id}${c.lit ? ' lit' : ''}`}
                data-cell={c.id}
              >
                {c.text}
              </span>
            ),
          )}
        </div>
        <nav
          className="projs"
          aria-label={t('factory.projects')}
        >
          {[null, ...every].map((p) => {
            const pk = p ? `${p.host}/${p.id}` : '',
              mine = p ? [p] : every,
              n = mine.reduce((n, q) => n + q.items.filter((i) => i.state !== 'dropped').length, 0),
              you = p ? yous.some((y) => y.k.startsWith(`${pk}/`)) : yous.length > 0
            return (
              <button
                key={pk}
                aria-pressed={proj === pk}
                data-project={p?.id ?? ''}
                onClick={() => setProj(pk)}
              >
                {p && (
                  <i
                    className="pc"
                    style={{ ['--pc' as string]: pc.get(p) }}
                  />
                )}
                {p ? p.name : t('factory.projects.all')}
                <span className="n">{n}</span>
                {you && <i className="nd" />}
              </button>
            )
          })}
        </nav>
        <div
          className="tabs"
          role="tablist"
        >
          {(['floor', 'board'] as const).map((v) => (
            <button
              key={v}
              role="tab"
              aria-selected={fv === v}
              onClick={() => go(v)}
            >
              {t(`factory.tab.${v}`)}
            </button>
          ))}
        </div>
        <span className="ff-tools">
          <button
            className="sm ghost"
            aria-label={t('factory.legend.open')}
            aria-haspopup="dialog"
            aria-expanded={legend}
            onClick={() => setLegend((v) => !v)}
          >
            ?
          </button>
          {legend && vocab(() => setLegend(false))}
          <IconButton
            icon="more"
            label={t('menu.more')}
            aria-haspopup="menu"
            data-line-menu
            onClick={(e) => setCtx({ at: e.currentTarget.getBoundingClientRect(), items: lineItems() })}
          />
          <IconButton
            icon="settings"
            label={t('factory.met.open')}
            aria-haspopup="dialog"
            aria-expanded={met}
            data-met-open
            onClick={() => setMet((v) => !v)}
          />
          <IconButton
            icon="x"
            label={`${t('settings.close')} (esc)`}
            onClick={close}
          />
        </span>
      </div>
      {broken.map((b) => (
        <div
          key={`${b.host}/${b.id}`}
          className="banner err flat ff-broken"
          role="alert"
          data-broken={b.id}
        >
          <b>
            {b.pc && (
              <i
                className="pc"
                style={{ ['--pc' as string]: b.pc }}
              />
            )}
            {b.name}
          </b>
          <span>{t('factory.settingsBroken', { error: b.error })}</span>
          <button
            className="sm"
            onClick={() => openProject(b.host, b.id)}
          >
            {t('factory.settingsOpen')}
          </button>
        </div>
      ))}
      {yous.length > 0 && (
        <div
          className="ff-needs"
          role="region"
          aria-label={t('factory.you.title')}
        >
          {(allYou ? yous : yous.slice(0, YOU_N)).map((y, n) => (
            <div
              key={y.k}
              className={`need${n > 0 && !allYou ? ' later' : ''}`}
              data-you={y.key}
            >
              <div className="q">
                <span className="hd">
                  <button
                    className="pill"
                    style={y.pc ? { ['--pc' as string]: y.pc } : undefined}
                    onClick={() => setOpen(y.k)}
                  >
                    <i className="mk" />
                    {y.key}
                  </button>
                  <span className="an YOU">YOU</span>
                  <span>{y.action}</span>
                </span>
                <small
                  className="trunc"
                  title={y.q}
                >
                  {y.q}
                </small>
              </div>
              <button
                className="go"
                onClick={() => y.btn.act()}
              >
                {y.btn.label}
              </button>
            </div>
          ))}
          {yous.length > 1 && (
            // +N: the rest in place, and back (a phone shows one entry, the rest under its +N)
            <button
              className={`ff-you-more${yous.length > YOU_N ? '' : ' phone-only'}`}
              aria-expanded={allYou}
              data-you-more
              onClick={() => setAllYou((v) => !v)}
            >
              {allYou ? (
                t('factory.you.less')
              ) : (
                <>
                  <span className="wide">{t('factory.you.more', { n: Math.max(0, yous.length - YOU_N) })}</span>
                  <span className="narrow">{t('factory.you.more', { n: yous.length - 1 })}</span>
                </>
              )}
            </button>
          )}
        </div>
      )}
      {form && (
        <EnqueueForm
          client={client}
          pre={pre}
          lists={lists}
          setUp={setUp}
          done={() => setTick((n) => n + 1)}
        />
      )}
      {err && (
        <div
          className="err small ff-err"
          role="alert"
        >
          {err}
        </div>
      )}
      {unset.length > 0 && (
        // items on the line, but hostd applies no factory settings for the project (an untrusted or broken file)
        <div className="fac-empty">
          <p>{t('factory.unset', { names: unset.map((p) => p.name).join(', ') })}</p>
          <button
            className="sm"
            onClick={() => setUp(unset[0]!.host, unset[0]!.id)}
          >
            {t('factory.settings')}
          </button>
        </div>
      )}
      {none ? (
        // hostd's lists are in: no project has the factory on, nor anything on a line
        <div className="fac-empty">
          <b>{t('factory.empty')}</b>
          <p className="dim">{t('factory.emptyHow')}</p>
          <button
            className="sm"
            onClick={() => setUp(up[0]!)}
          >
            {t('factory.settings')}
          </button>
        </div>
      ) : fv === 'floor' ? (
        floor({
          ui: floorUi,
          setUi: setFloorUi,
          toks,
          projects: projects.map((p) => ({ p, pc: pc.get(p)! })),
          open: openUsageChat,
          menu,
          openRelease: (p) => setRel(`${p.host}/${p.id}`),
          stopped,
          board: () => go('board'),
          toast: toast.text,
        })
      ) : (
        boardView({
          ui: boardUi,
          setUi: setBoardUi,
          toks,
          backlog,
          rows: projects.map((p) => ({
            p,
            pc: pc.get(p)!,
            you: yous.some((y) => y.k.startsWith(`${p.host}/${p.id}/`)),
          })),
          open: openUsageChat,
          menu,
          rank: (p, key, before) => act(client.call(p.host, 'factory.rank', { project: p.id, key, before })),
          enqueue: (p, key, before) => enqueueAt(client, act, p, key, before),
          backMenu: (b, at) =>
            setCtx({
              at,
              items: chipMenu(
                { key: b.x.key, projects: fitting(projects, b.origin, b.x.key) },
                { put: (p) => enqueueAt(client, act, p, b.x.key, null) },
              ),
            }),
          toast: toast.text,
        })
      )}
      {cur
        && ticketCard({
          client,
          p: cur.p,
          i: cur.i,
          f: cur.f,
          form: formOf(cur),
          acts: actsOf(cur),
          chat: (id) => chatOf(cur.p.host, cur.i, id as never),
          openChat: (s) => openChat(cur.p.host, s),
          close: () => setOpen(''),
          more,
          setMore,
          tab,
          setTab,
        })}
      {entry
        && drawer(
          entry.key,
          () => setOpen(''),
          <span className="mono">{`${entry.key} · ${entry.where}`}</span>,
          entry.key,
          <div
            className="ans you fac-det"
            {...entry.attr}
          >
            <p>{entry.why}</p>
            {entry.body()}
          </div>,
        )}
      {relP && (
        <ReleaseInspect
          p={relP}
          acts={
            relP.signoff
              ? [
                  {
                    label: t('factory.signoff', { sha: short(relP.signoff) }),
                    title: relP.signoff,
                    act: () =>
                      act(client.call(relP.host, 'factory.release_signoff', { project: relP.id, sha: relP.signoff! })),
                  },
                ]
              : []
          }
          close={() => setRel('')}
        />
      )}
      {met
        && metricsPanel({
          data: metrics,
          projects: projects.map((p) => ({ ...p, pc: pc.get(p)! })),
          title: `${t('factory.met.title')} · ${proj ? (projects[0]?.name ?? '') : t('factory.projects.all')}`,
          pc: proj && projects[0] ? pc.get(projects[0]) : undefined,
          checks: Object.fromEntries(shown.map(([h, r]) => [h, r.items.find((i) => i.state === 'claimed')?.key])),
          call: client.call,
          settings: () => (settingsOf ? setUp(settingsOf.host, settingsOf.id) : setUp(up[0]!)),
          close: () => setMet(false),
        })}
      {ctx && (
        <Menu
          anchor={ctx.at}
          items={ctx.items}
          close={() => setCtx(null)}
        />
      )}
    </section>
  )
}

// ? : the board's vocabulary, each code and what it means.
const vocab = (close: () => void) => (
  <Popover
    anchor={(el) => el.parentElement!.getBoundingClientRect()}
    close={close}
    role="dialog"
    aria-label={t('factory.legend.title')}
    className="fac-key ff-vocab"
  >
    <h3>{t('factory.legend.title')}</h3>
    <table>
      <tbody>
        {[...PHASES, ...CONDS].map((c) => (
          <tr
            key={c}
            data-code={c}
          >
            <td>
              <span className={`an ${(CONDS as readonly string[]).includes(c) ? c : 'ph'}`}>{c}</span>
            </td>
            <td>{t(`factory.vocab.${c}`)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </Popover>
)
