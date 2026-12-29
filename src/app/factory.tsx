/** @jsxImportSource react */
// The Factory screen (overlay "factory", design-factory-floor §2–§5): every connected host's line (factory.list, polled
// while open, again when hostd says it changed) as one screen. On top the board's cells (fmt.ts board: LINE, WORK,
// YOU, WAIT, FAIL, a provider out), the project switcher (All or one: it filters everything below), the views (the
// foreman's feed first, factory-feed.tsx) and ? (the vocabulary), ⋯ (halt, resume, the enqueue form, a project's models) and ⚙ (its numbers and
// settings, factory-metrics.tsx; M too). Then
// the YOU strip, on each view but the feed, whose cards say the same: one entry per thing the human owes (a gate proposal, an agent's question, a document, a dispute, a
// merge's accept M5/M6, a project's release to sign off, a repeated cause), a line of its question and
// one button. A chip, a card or an entry opens the ticket card (factory-card.tsx) with its answer form on top: the
// forms are factory-needs.tsx's and factory-gate.tsx's. Each item's words are fmt.ts's: board codes, not translated.
// Motion is a change of state only (motion.ts); a ticket the line dropped by itself (done or canceled outside) says
// so in one toast at the bottom, 4 s.
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { answerOffer, enqueueAll, doAct, askForeman, sendTold } from '../client/factory-act.ts'
import { onLanded, readFactory, useFactoryLists } from '../client/factory-reads.ts'
import { failing, factoryScreen, haltLine, questionOf, signoffText, type ScreenTok } from '../client/factory-screen.ts'
import { feedQuestion, otherQuestion, signoffQuestion } from '../client/feed.ts'
import { PHASES, CONDS } from '../client/fmt.ts'
import { didsOf } from '../client/foreman-did.ts'
import { foremanOf } from '../client/foreman.ts'
import { heldBy } from '../client/held-by.ts'
import {
  actsFor,
  backlogOf,
  type CardAct,
  type PlainAct,
  CLASS_NAMES,
  dropAsk,
  GATE_KEYS,
  gateVerdicts,
  refine,
  resolveActs,
  failedReview,
  short,
  PUSH,
  whyLine,
  outcomeText,
  titleOf,
} from '../client/lane.ts'
import { placeWord, providerOut } from '../client/look.ts'
import { useMetrics } from '../client/metrics.ts'
import { peekTickets, readSettings } from '../client/scope.ts'
import { msg, state, ticketIdOf } from '../client/store.ts'
import { ticketIdIn } from '../client/ticket-links.ts'
import { t } from '../i18n/index.ts'
import {
  builderOf,
  type FactoryAct,
  type FactoryItem,
  type FactoryKind,
  type GateVerdict,
  type ProjectId,
  type Result,
  type Session,
  type SessionId,
  needOf,
  perKind,
  waitOf,
  placeOf,
  atGate,
  isOffLine,
} from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { drawer, ticketCard, type CardTab } from './factory-card.tsx'
import { Causes } from './factory-cause.tsx'
import { LineTalk } from './factory-chat.tsx'
import { DidWithout } from './factory-did.tsx'
import { EnqueueForm, flipId } from './factory-enqueue.tsx'
import { feedView, HeldForm, QuestionForm } from './factory-feed.tsx'
import {
  board as boardView,
  BOARD_UI,
  condClass,
  floor,
  toastOf,
  useMoves,
  type Back,
  type BoardUi,
  type Tok,
} from './factory-floor.tsx'
import { gateForm, type GateEntry } from './factory-gate.tsx'
import { ReleaseInspect, type InspectAct } from './factory-inspect.tsx'
import { lineScreen, useLineScreen } from './factory-line.tsx'
import { metricsPanel } from './factory-metrics.tsx'
import { formNeed, inboxOf } from './factory-needs.tsx'
import { justTaken, type TakenRule } from './factory-offer.tsx'
import { type FactoryProject } from './factory-parts.tsx'
import { enqueueAt, fitting, originOf } from './factory-pool.ts'
import { useAsk } from './hooks/use-ask.ts'
import { chipMenu, lineMenu, rankMenu } from './items/factory.ts'
import { keyOf, letter } from './keys.ts'
import { ForemanMemory, JustKept } from './notes.tsx'
import { Menu, Popover, Select, type Anchor, type MenuItems } from './ui/menu.tsx'
import { ConfirmDialog, IconButton, Tabs } from './ui/ui.tsx'

export interface Enqueue {
  host: string
  project: string
  key: string
} // host, project: "" when not settled
export type Lists = Record<string, Result<'factory.list'>> // by host

export type SetUp = (host: string, project?: string) => void // no project: the host's and the app's factory settings

export type FactoryView = 'feed' | 'floor' | 'board' | 'causes' | 'line'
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
  where?: string // project · host
  fail?: boolean // it waits for you on a failure (a failed review, a dispute, a run back from its limits)
  ts?: number // since when
  open?: () => void // its key's click, else its card
}

export function Factory({
  client,
  pre,
  item,
  fv = 'feed',
  go,
  close,
  nav,
  openChat,
  openTicket,
  setUp,
  openProject,
  onCounts,
}: {
  client: WsClient
  pre?: Enqueue
  item?: string // the card to open once its item is on the line: host/project/key
  fv?: FactoryView
  go: (fv: FactoryView) => void
  close: () => void
  nav?: ReactNode
  openChat: (host: string, s: Session) => void
  openTicket?: (id: string) => void // by its ticketId
  setUp: SetUp
  openProject: (host: string, id: ProjectId, sec?: string) => void // the project's settings page, on that section
  onCounts?: (n: FactoryCounts) => void
}) {
  const [err, setErr] = useState('')
  const [taken, setTaken] = useState<TakenRule[]>([]) // rules taken since the screen opened
  const [noted, setNoted] = useState(0),
    touched = () => setNoted((n) => n + 1)
  const [notes, setNotes] = useState<Record<string, string>>({}) // a form's note, by its k
  const notedFor = useRef<Record<string, string | undefined>>({}) // the wait each note was begun for, its id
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
  const lining = fv === 'line',
    feeding = fv === 'feed'
  const [picked, setPicked] = useState('') // the feed's open card, kept as others come
  const [boardUi, setBoardUi] = useState<BoardUi>(BOARD_UI) // the Board's folds, opened cells, phone column, drag
  const [more, setMore] = useState(false) // the open card's details
  const [tab, setTab] = useState<CardTab>('log') // the open card's tab
  const [allYou, setAllYou] = useState(false) // the YOU strip opened past its first entries
  // Kill, Drop and Stop ask first: no call undoes them (a dropped item comes back only as a new run). k: its item;
  // the item gone or moved on since, the question goes (useAsk).
  type Ask = { text: string; label: string; act: () => unknown }
  const asks = useAsk<Ask & { k: string }>((a) => ((i) => i && placeOf(i))(byK.get(a.k)?.i))
  const ask = (k: string, a: Ask) => asks.ask({ ...a, k })
  useEffect(() => (setMore(false), setTab('log')), [open])
  const box = useRef<HTMLElement>(null)
  useMoves(box)
  const connected = () => state.hosts.filter((h) => h.connected).map((h) => h.name)
  const up = connected()
  const lists: Lists = useFactoryLists(client, up)
  // a ticket the line dropped by itself since the last read (done or canceled in its tracker): one line, 4 s
  const outside = (was: Result<'factory.list'> | undefined, r: Result<'factory.list'>) => {
    for (const i of r.items) {
      const why = i.why?.code === 'outside' ? i.why.args.how : undefined
      const o = was?.items.find((x) => x.project === i.project && x.key === i.key)
      if (why && placeOf(i) === 'dropped' && o && placeOf(o) !== 'dropped')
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
  // each host's list that lands, set against the last one its readers saw (factory-reads.ts onLanded, as the motion)
  useEffect(() => onLanded((_, was, r) => outside(was, r)), [])
  useEffect(() => up.forEach((h) => void readSettings(client.call, h).catch(() => {})), [up.join()])
  // after an act, its host's list again (null: an act on several hosts, each host's). Another host's list that the act
  // changes later (a hub's move) comes with that host's push.
  const reread = (host: string | null = null) =>
    up.forEach((h) => void ((host === null || h === host) && readFactory(client.call, h).catch(() => {})))
  const act = (host: string | null, p: Promise<unknown>) =>
    p.then(
      () => (setErr(''), reread(host)),
      (e) => setErr(msg(e)),
    )
  // A waiting item's To PR (a push and gh pr create): its buttons give way to a progress line till the call is back.
  const [going, setGoing] = useState('')
  const send = (host: string, i: FactoryItem, a: FactoryAct) => act(host, doAct(client.call, host, i, a))
  const resolve = (host: string, k: string, i: FactoryItem, a: PlainAct) => {
    const go = () => {
      if (a === 'toPr') setGoing(k)
      return send(host, i, { do: a }).finally(() => setGoing((g) => (g === k ? '' : g)))
    }
    return a === 'drop' ? ask(k, dropAsk(i.key, go)) : go()
  }

  // The screen (client/factory-screen.ts): the projects shown, each its colour; the one picked filters what follows.
  const s = factoryScreen(
    lists,
    {
      connected: up,
      projectsOf: (h) => state.hosts.find((x) => x.name === h)?.projects ?? [],
      sessionsOf: (h) => state.hosts.find((x) => x.name === h)?.sessions ?? [],
    },
    Date.now(),
    { project: proj },
  )
  const { every, projects } = s,
    pc = new Map(every.map((p, n) => [p, pcOf(n)]))
  useEffect(() => void (proj && !every.some((p) => `${p.host}/${p.id}` === proj) && setProj('')), [proj, every.length])
  const withPc = (x: ScreenTok): Tok => ({ ...x, pc: pc.get(x.p)! })
  const toks: Tok[] = s.toks.map(withPc),
    byK = new Map(toks.map((x) => [x.k, x]))
  const live = asks.live()
  // When to read a project's memory again: an item moved, hostd logged that it kept something, the human changed one.
  const notesAt = (p: (typeof projects)[number]) =>
    `${Math.max(0, ...toks.filter((x) => x.p === p).map((x) => x.i.updatedAt), ...p.log.map((l) => l.ts))}/${noted}`
  const openUsageChat = (k: string) => {
    const tok = toks.find((x) => x.k === k)
    const out = tok && waitOf(tok.i, 'outage'),
      chat = out?.limit && chatOf(tok!.p.host, tok!.i, out.session)
    if (tok && chat) openChat(tok.p.host, chat)
    else setOpen(k)
  }
  const chatOf = (host: string, i: FactoryItem, id: SessionId | null | undefined = builderOf(i)?.session) =>
    state.hosts.find((h) => h.name === host)?.sessions.find((s) => s.id === id)

  // The forms (factory-needs.tsx): a repeated cause, a waiting item. A busy
  // one (its To PR under way) shows its progress line, never counted.
  let primary: (() => unknown) | undefined
  const prim = (f: () => unknown) => ((primary ??= f), f)
  const note = (k: string, wait: string | undefined) => ({
    value: notes[k] ?? '',
    onChange: (e: { target: { value: string } }) => {
      if (!notes[k]?.trim()) notedFor.current[k] = wait
      setNotes({ ...notes, [k]: e.target.value })
    },
  })
  // An act with the note k, on the wait that the note was begun for. Refused: the note stays, and the next click sends
  // it on the wait shown then.
  const sendNoted = (host: string, k: string, i: FactoryItem, a: FactoryAct) =>
    act(
      host,
      doAct(client.call, host, i, a, notes[k]?.trim() ? notedFor.current[k] : undefined)
        .then(() => setNotes(({ [k]: _, ...n }) => n)) // gone, not empty: the next hold's draft shows
        .finally(() => delete notedFor.current[k]),
    )
  const where = (p: FactoryProject) => `${p.name} · ${p.host}`
  const inbox = inboxOf(
    {
      client,
      notes,
      going,
      needs: toks.flatMap(({ p, i, k }) => {
        const n = formNeed(i)
        return n ? [{ p, i, k, n }] : []
      }),
      causes: projects.flatMap((p) => p.r.causes.filter((c) => c.project === p.id).map((c) => ({ p, c }))),
      offers: projects.flatMap((p) => p.r.offers.filter((o) => o.project === p.id).map((o) => ({ p, o }))),
    },
    {
      openChat,
      act,
      send,
      sendNoted,
      resolve,
      chatOf,
      prim,
      note,
      taken: (x) => setTaken((xs) => [...xs, x]),
      where,
      openItem: (k) => (byK.has(k) ? () => setOpen(k) : undefined),
    },
  )
  // A project's release sign-off, on the candidate it shows.
  const signoff = (p: FactoryProject) => ({
    label: t('factory.signoff', { sha: short(p.signoff!) }),
    title: p.signoff,
    act: () => act(p.host, client.call(p.host, 'factory.release_signoff', { project: p.id, sha: p.signoff! })),
  })

  // The gate (factory-gate.tsx): a proposal's verdict with its note, kind, class and a write batch's rows.
  const checked = (x: GateEntry) =>
    (x.i.writes ?? []).flatMap((w, n) => (!w.changed !== !!off[x.k]?.includes(flipId(w, n)) ? [n] : []))
  const verdict = (x: GateEntry, v: GateVerdict) =>
    v === 'kill'
      ? ask(x.k, {
          text: t('factory.killAsk', { key: x.i.key }),
          label: t('factory.kill'),
          act: () => verdictNow(x, v),
        })
      : verdictNow(x, v)
  const verdictNow = (x: GateEntry, v: GateVerdict) => {
    const { i, p, k } = x,
      // the foreman's draft, untouched, goes with the act that it is for alone
      f = foremanOf(i),
      words = notes[k] ?? (v === 'clarify' && f?.pick === v ? f.note : undefined),
      text = words?.trim() ? words : undefined,
      note = text ? { note: text } : {},
      kind = kinds[k] && kinds[k] !== i.kind ? { kind: kinds[k] } : {}
    const a: FactoryAct =
      v === 'go'
        ? {
            do: v,
            ...note,
            ...kind,
            ...(classes[k] && classes[k] !== i.class && { class: classes[k] }),
            ...(i.writes && { rows: checked(x) }),
          }
        : v === 'clarify' || v === 'defer'
          ? { do: v, ...note, ...kind }
          : { do: v, ...note }
    return sendNoted(p.host, k, i, a)
  }
  const gateActs = {
    setKinds,
    setClasses,
    setOff,
    prim,
    note: (k: string, wait: string | undefined) => ({ ...note(k, wait), value: notes[k] }), // unset: the draft's place
    where,
    checked,
    verdict,
    ask: ({ p, i }: GateEntry, text: string) => {
      // the field's the call itself (refused: its text stays), the error shown aside
      const a = askForeman(client.call, p.host, i, text)
      void act(p.host, a)
      return a
    },
  }

  // An item's acts: its card's buttons and its chip's menu, lane.ts actsFor's (a note's own: its card opens on its
  // form); then its ticket, chat and its project's halt.
  const call = (x: Tok, a: FactoryAct) => () => send(x.p.host, x.i, a)
  // own: the open card's own row, where a note's act has its form below it already
  const actsOf = (x: Tok, own = false): InspectAct[] => {
    const { p, i } = x,
      chat = chatOf(p.host, i)
    const card = () => setOpen(x.k)
    const ACT: Record<CardAct, () => InspectAct[]> = {
      answer: () => (own ? [] : [{ label: t('factory.answer'), act: card }]),
      keep: () => [{ label: t('factory.keep'), act: call(x, { do: 'keep' }) }],
      dropCriterion: () => [{ label: t('factory.dropCriterion'), act: call(x, { do: 'dropCriterion' }) }],
      choose: () =>
        (waitOf(i, 'step')?.outcomes ?? []).map((outcome, n) => ({
          label: outcomeText(outcome),
          act: call(x, { do: 'choose', outcome }),
          ...(!n && { primary: true }),
        })),
      go: () => [{ label: t('factory.go'), act: () => verdict(x, 'go'), primary: true }],
      goAll: () => [
        {
          label: t('factory.writes.goAll'),
          act: call(x, { do: 'go', rows: (i.writes ?? []).map((_, n) => n) }),
        },
      ],
      kill: () => [{ label: t('factory.kill'), act: () => verdict(x, 'kill'), danger: true }],
      defer: () => [{ label: t('factory.defer'), act: () => verdict(x, 'defer') }],
      research: () => [{ label: t('factory.research'), act: () => verdict(x, 'research') }],
      clarify: () => (own ? [] : [{ label: t('factory.clarify'), act: card }]),
      sign: () => [
        {
          label: t('factory.accept.sha', { sha: short(i.sha!) }),
          title: i.sha!,
          act: call(x, { do: 'sign' }),
          primary: true,
        },
      ],
      signoff: () => [signoff(p)],
      refine: () => [
        {
          label: t('factory.refine'),
          title: t('factory.refineTip'),
          act: () =>
            act(
              p.host,
              refine(client.call, p.host, i).then((s) => openChat(p.host, s)),
            ),
        },
      ],
      rework: () => (own ? [] : [{ label: t('factory.rework'), act: card }]),
      rerun: () => [{ label: t('factory.rerun'), act: () => resolve(p.host, x.k, i, 'rerun'), primary: true }],
      skip: () => [{ label: t('factory.skip'), act: () => resolve(p.host, x.k, i, 'skip') }],
      swap: () => [{ label: t('factory.swap'), act: () => resolve(p.host, x.k, i, 'swap') }],
      already: () => [{ label: t('factory.doneAlready'), act: () => resolve(p.host, x.k, i, 'already') }],
      reviewAgain: () => [{ label: t('factory.reviewAgain'), act: () => resolve(p.host, x.k, i, 'reviewAgain') }],
      amend: () => (own ? [] : [{ label: t('factory.amend'), title: t('factory.amendTip'), act: card }]),
      requeue: () => [{ label: t('factory.requeue'), act: () => resolve(p.host, x.k, i, 'requeue') }],
      toPr: () => [
        {
          label: t(failedReview(i) ? 'factory.toPrAnyway' : 'factory.toPr'),
          act: () => resolve(p.host, x.k, i, 'toPr'),
        },
      ],
      drop: () => [{ label: t('factory.drop'), act: () => resolve(p.host, x.k, i, 'drop'), danger: true }],
      stop: () => [
        {
          label: t('factory.stop'),
          act: () =>
            ask(x.k, {
              text: t('factory.stopAsk', { key: i.key }),
              label: t('factory.stop'),
              act: call(x, { do: 'stop' }),
            }),
          danger: true,
        },
      ],
      settle: () => [{ label: t('factory.settle'), title: t('factory.settleWhy'), act: call(x, { do: 'settle' }) }],
      // its reason's field, on its card
      escape: () => [
        {
          label: t('factory.escape'),
          act: () => (setEscaping(escaping.k === x.k ? { k: '', why: '' } : { k: x.k, why: '' }), setOpen(x.k)),
        },
      ],
      class: () =>
        CLASS_NAMES.filter((c) => c !== i.class).map((c) => ({
          label: t('factory.classSet', { cls: c }),
          act: call(x, { do: 'class', class: c }),
          cls: c,
        })),
    }
    // a To PR under way here is busy before its list says so
    const acts = actsFor(
      going === x.k ? { ...i, waits: [PUSH] } : i,
      { signoff: x.f.phase === 'RELEASE' && !!p.signoff },
      Date.now(),
    )
      // the foreman's card below has them
      .filter((k) => !own || !foremanOf(i)?.act || !resolveActs(i).some((a) => a === k))
      .flatMap((k) => ACT[k]())
      // one primary: the first
      .map((y, n, all) => (y.primary && all.findIndex((z) => z.primary) !== n ? { ...y, primary: false } : y))
    return [
      ...acts,
      ...(openTicket && i.url
        ? [{ label: t('work.menu.openTicket'), act: () => openTicket(ticketIdOf(p.host, i.project, i.key)) }]
        : []),
      // the card has its own in its head
      ...(chat && !own ? [{ label: t('work.openChat'), act: () => openChat(p.host, chat) }] : []),
      {
        label: t(p.halted ? 'factory.resume' : 'factory.halt'),
        act: () => halt([p], !p.halted),
      },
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
          ...rankMenu({ items: x.p.items, i: x.i }, { rank: (before) => rank(x.p.host, x.i, before) }),
          { label: t('factory.card.open'), act: () => setOpen(k) },
        ],
      })
  }

  // The answer form an item's card opens with: its gate verdict, its entries' forms, its merge's accept, its release's
  // sign-off, a held run's escape; null: it waits for no one.
  const formOf = (x: Tok, release = true): ReactNode => {
    const { p, i } = x,
      parts: ReactNode[] = []
    if (atGate(placeOf(i))) parts.push(<div key="gate">{gateForm(x, { kinds, classes, off }, gateActs)}</div>)
    for (const e of inbox.filter((e) => e.item === i))
      parts.push(
        <div
          key={e.k}
          className="vstack"
          {...e.attr}
        >
          <div>{e.why}</div>
          {e.body()}
        </div>,
      )
    if (waitOf(i, 'merge')?.by === 'human')
      parts.push(
        <div
          key="merge"
          className="vstack items-start"
        >
          <div>{t('factory.q.merge', { sha: short(i.sha!), wait: whyLine(waitOf(i, 'merge')?.why) })}</div>
          <button
            className="btn sm solid"
            onClick={prim(call(x, { do: 'sign' }))}
          >
            {t('factory.accept.sha', { sha: short(i.sha!) })}
          </button>
        </div>,
      )
    if (release && x.f.phase === 'RELEASE' && p.signoff)
      parts.push(
        <div
          key="signoff"
          className="vstack items-start"
        >
          <div>{signoffText(p)}</div>
          <button
            className="btn sm solid"
            onClick={prim(signoff(p).act)}
          >
            {signoff(p).label}
          </button>
        </div>,
      )
    if (escaping.k === x.k)
      parts.push(
        <div
          key="escape"
          className="hrow flex-wrap gap-1"
          data-escape={i.key}
        >
          <input
            className="input grow"
            autoFocus
            aria-label={t('factory.escapeWhy')}
            placeholder={t('factory.escapeWhy')}
            value={escaping.why}
            onChange={(e) => setEscaping({ k: x.k, why: e.target.value })}
          />
          <button
            className="btn sm solid"
            disabled={!escaping.why.trim()}
            onClick={() =>
              act(
                p.host,
                doAct(client.call, p.host, i, { do: 'escape', reason: escaping.why.trim() }).then(() =>
                  setEscaping({ k: '', why: '' }),
                ),
              )
            }
          >
            {t('factory.escapeSend')}
          </button>
        </div>,
      )
    return parts.length ? parts : null
  }

  // The YOU strip: an entry per YOU item, a release's sign-off one a project, then the entries on no item (a repeated cause,
  // a chat's approval, broken settings…): as many as Needs you counts; a one-click act as its button where it needs no words, else Answer, opening its card.
  const answer = (k: string) => ({ label: t('factory.you.open'), act: () => setOpen(k) })
  const mine = s.yous.map((x) => byK.get(x.k)!)
  const yous: You[] = [
    ...mine.map((x): You => {
      const { p, i } = x,
        n = needOf(i),
        held = heldBy(x),
        card = () => (held ? { label: t('factory.you.open'), act: () => (setPicked(x.k), go('feed')) } : answer(x.k))
      // the one click of what it waits for; a kind that needs words or a choice opens its card
      const btn =
        n
        && perKind(
          {
            question: card,
            dispute: card,
            approval: card,
            step: card,
            hold: card,
            go: () => (i.writes ? card() : { label: t('factory.enqueue'), act: () => verdict(x, 'go') }),
            watch: card,
            merge: () => ({ label: t('factory.accept.sha', { sha: short(i.sha!) }), act: call(x, { do: 'sign' }) }),
          },
          n,
        )
      return {
        k: x.k,
        key: i.key,
        pc: x.pc,
        action: x.f.detail,
        q: held?.question ?? questionOf(x),
        where: where(p),
        btn: btn ?? card(),
        fail: failing(i),
        ts: i.updatedAt,
      }
    }),
    ...s.signoffs.map((p): You => ({
      k: `${p.host}/${p.id}/signoff`,
      key: p.releases?.next ?? p.name,
      pc: pc.get(p),
      action: 'sign off',
      q: signoffText(p),
      where: where(p),
      btn: signoff(p),
      open: () => setRel(`${p.host}/${p.id}`),
    })),
    ...s.others.map((e): You => {
      const p = every.find((p) => p.host === e.host && p.id === e.project),
        chat =
          e.what === 'approval' && state.hosts.find((h) => h.name === e.host)?.sessions.find((x) => x.id === e.chat.id)
      const btn = chat
        ? { label: t('work.openChat'), act: () => openChat(e.host, chat) }
        : inbox.some((x) => x.k === e.k)
          ? answer(e.k)
          : { label: t('factory.settingsOpen'), act: () => openProject(e.host, e.project) } // no form here: its settings do not read
      return {
        k: e.k,
        key: e.key,
        pc: p && pc.get(p),
        action: e.what,
        q: e.q,
        where: p ? where(p) : e.host,
        btn,
        open: btn.act,
        ...(e.what === 'cause' && { ts: e.cause.updatedAt }),
        ...(e.what === 'offer' && { ts: e.offer.updatedAt }),
      }
    }),
  ].sort((a, b) => +!!b.fail - +!!a.fail || (a.ts ?? Infinity) - (b.ts ?? Infinity)) // a failure's first, then the oldest

  const rank = (host: string, i: FactoryItem, before: string | null) => send(host, i, { do: 'rank', before })

  // the feed's open card: the picked one while it waits, else the first
  const top = feeding ? (yous.find((y) => y.k === picked) ?? yous[0])?.k : undefined
  useEffect(() => void (top && top !== picked && setPicked(top)), [top])
  const front = open || (rel ? '' : top) // whose form shows: the drawer's, else the feed's
  const feedForm = (k: string): ReactNode => {
    const x = byK.get(k),
      y = yous.find((y) => y.k === k)!,
      f = x && going !== k ? foremanOf(x.i) : null,
      h = x && heldBy(x)
    if (x && h)
      return (
        <HeldForm
          key={k}
          h={h}
          prim={prim}
          open={(i) => setOpen(`${x.p.host}/${x.p.id}/${i.key}`)}
          send={(a) => {
            const go = () => act(x.p.host, a.send(client.call))
            return a.confirm ? ask(k, { text: a.confirm, label: t('factory.drop'), act: go }) : go()
          }}
          ask={(text) => {
            const sent = askForeman(client.call, x.p.host, h.lead, text)
            void act(x.p.host, sent)
            return sent
          }}
        />
      )
    if (x && f?.plain)
      return (
        <QuestionForm
          key={f.id}
          f={f}
          plain={f.plain}
          i={x.i}
          prim={prim}
          send={(a) =>
            a.send.do === 'toPr' || a.send.do === 'drop'
              ? resolve(x.p.host, k, x.i, a.send.do)
              : act(x.p.host, sendTold(client.call, x.p.host, x.i, a.send))
          }
          ask={(text) => {
            // to the builder who asked, else to the foreman; the field's the call itself (refused: its text stays), the
            // error shown aside
            const a =
              needOf(x.i)?.kind === 'question'
                ? doAct(client.call, x.p.host, x.i, { do: 'answer', text })
                : askForeman(client.call, x.p.host, x.i, text)
            void act(x.p.host, a)
            return a
          }}
        />
      )
    return (
      (x
        ? formOf(x, false) // the release has its own card
        : inbox.find((e) => e.k === k)?.body()) ?? (
        <div className="decision-actions">
          <button
            className="btn sm solid"
            onClick={prim(y.btn.act)}
          >
            {y.btn.label}
          </button>
        </div>
      )
    )
  }

  // The board's cells, the providers out, the broken settings, the counts: the screen's.
  const { cells, outs, stopped, counts } = s,
    failed = s.failed.map(withPc)
  const broken = s.broken.map((b) => {
    const p = every.find((x) => x.host === b.host && x.id === b.id)
    return { ...b, pc: p && pc.get(p) }
  })
  const first = counts.first,
    firstK = first ? `${first.host}/${first.id}` : ''
  const none = s.none,
    unset = every.filter((p) => !p.config && p.items.some((i) => !isOffLine(placeOf(i))))
  useEffect(() => void onCounts?.(counts), [counts.needs, counts.gate, firstK])
  // ? the vocabulary; M the numbers; G the enqueue form; Y, F, B the views; ⌘↵ the open card's primary act; never while
  // typing. The feed's card acts on a key from the page itself or from its own form, not from another control.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (
        e.defaultPrevented
        || el?.closest?.('.menu, .modal, .q-card')
        || (el?.closest && el.tagName !== 'BODY' && !el.closest('.factory, .ff-drawer'))
      )
        return
      const aside = feeding && !open && !!el?.closest && el.tagName !== 'BODY' && !el.closest('[data-on]')
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.repeat)
        return primary && !aside && (e.preventDefault(), void primary())
      if (e.key === 'Escape' && met) return (e.preventDefault(), setMet(false))
      if (e.key === 'Escape' && open) return (e.preventDefault(), setOpen(''))
      if (e.metaKey || e.ctrlKey || e.altKey || el?.isContentEditable || el?.matches?.('input, textarea, select'))
        return
      const k = letter(e),
        cur = aside ? undefined : toks.find((x) => x.k === front) // the feed's open card shows the gate's keys too
      if (keyOf(e) === '?' || (e.shiftKey && e.code === 'Slash')) setLegend((v) => !v)
      else if (
        cur
        && atGate(placeOf(cur.i))
        && (open || !feeding || !foremanOf(cur.i)?.plain) // its verdicts are not on the feed's question
        && k
        && !e.repeat
        && GATE_KEYS[k]
        && gateVerdicts(cur.i).includes(GATE_KEYS[k])
      )
        void verdict(cur, GATE_KEYS[k])
      else if (k === 'm' && !open) setMet((v) => !v)
      else if (k === 'g' && !open) setForm((f) => !f)
      else if ((k === 'y' || k === 'f' || k === 'b') && !open) go(k === 'y' ? 'feed' : k === 'f' ? 'floor' : 'board')
      else return
      e.preventDefault()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  const halt = (ps: FactoryProject[], on: boolean) =>
    act(
      null,
      haltLine((host, project, on) => client.call(host, 'factory.halt', { project, on }), ps, on),
    )
  const running = every.filter((p) => !p.halted)
  const lineItems = () =>
    lineMenu(
      { projects: every, form },
      {
        toggleForm: () => setForm((f) => !f),
        halt,
        setUp,
      },
    )
  // The backlog: each tracker's open tickets on no line yet, under the projects it may go to.
  const backlog: Back[] = [...new Set(projects.map(originOf).filter((o): o is string => !!o))].flatMap((origin) =>
    backlogOf(
      peekTickets(origin)?.tickets ?? [],
      projects.flatMap((p) => p.items.filter((i) => ticketIdOf(p.host, p.id, i.key) === ticketIdIn(i.key, origin))),
      Infinity,
    ).rows.map((x) => {
      const ps = fitting(projects, origin, x.key)
      return { origin, x, pc: pc.get(ps[0]!) ?? pcOf(0), ids: ps.map((p) => p.id).join(' ') }
    }),
  )
  const settingsOf = projects.find((p) => p.config) ?? every.find((p) => p.config)
  const cur = toks.find((x) => x.k === open),
    entry = !cur ? inbox.find((e) => e.k === open) : undefined
  useEffect(() => void (open && !cur && !entry && setOpen('')), [open, !!cur, !!entry])
  const [want, setWant] = useState(item)
  useEffect(
    () => void (want && toks.some((x) => x.k === want) && (setOpen(want), setWant(undefined))),
    [want, toks.length],
  )
  // one project's line: the one picked, else the first that is set up
  const lineP = every.find((p) => `${p.host}/${p.id}` === proj) ?? every.find((p) => p.config) ?? every[0],
    line = useLineScreen(client, lineP, toks, lining)
  const relP = every.find((p) => `${p.host}/${p.id}` === rel)
  const metrics = useMetrics(client, [...new Set(projects.map((p) => p.host))], met)
  return (
    <section
      ref={box}
      className="work factory ff"
      aria-label={t('factory.title')}
    >
      <header
        className="topbar gap-3"
        data-tauri-drag-region
      >
        <div className="hrow gap-2">
          {nav}
          <h1 className="title">{t('factory.title')}</h1>
          <Select
            label={t('factory.projects')}
            value={lining && lineP ? `${lineP.host}/${lineP.id}` : proj}
            onChange={setProj}
            options={(lining && lineP ? every : [null, ...every]).map((p) => {
              const mine = p ? [p] : every,
                n = mine.reduce((n, q) => n + q.items.filter((i) => placeOf(i) !== 'dropped').length, 0),
                pk = p ? `${p.host}/${p.id}` : '',
                you = p ? yous.some((y) => y.k.startsWith(`${pk}/`)) : yous.length > 0
              return { value: pk, label: `${p ? p.name : t('factory.projects.all')} ${n}${you ? ' ●' : ''}` }
            })}
          />
          <Tabs
            className="bare"
            style={{ marginLeft: 'var(--sp-2)' }}
          >
            {(['feed', 'floor', 'board', 'causes', 'line'] as const).map((v) => (
              <button
                key={v}
                role="tab"
                className={`tab${fv === v ? ' on' : ''}`}
                aria-selected={fv === v}
                onClick={() => go(v)}
              >
                {t(`factory.tab.${v}`)}
              </button>
            ))}
          </Tabs>
        </div>
        <div className="hrow gap-2 ff-acts ml-auto">
          <button
            className="btn ghost sm"
            aria-label={t('factory.legend.open')}
            aria-haspopup="dialog"
            aria-expanded={legend}
            onClick={() => setLegend((v) => !v)}
          >
            ?
          </button>
          {legend && vocab(() => setLegend(false))}
          <button
            className="btn ghost sm"
            title={t('factory.met.open')}
            aria-haspopup="dialog"
            aria-expanded={met}
            data-met-open
            onClick={() => setMet((v) => !v)}
          >
            {t('factory.met.button')}
          </button>
          {every.length > 0 && (
            // the whole line: halt the running projects, else resume the halted ones
            <button
              className="btn sm"
              data-pause
              onClick={() =>
                running.length
                  ? halt(running, true)
                  : halt(
                      every.filter((p) => p.halted),
                      false,
                    )
              }
            >
              {t(running.length ? 'factory.pause' : 'factory.resume')}
            </button>
          )}
          <IconButton
            icon="more"
            label={t('menu.more')}
            aria-haspopup="menu"
            data-line-menu
            onClick={(e) => setCtx({ at: e.currentTarget.getBoundingClientRect(), items: lineItems() })}
          />
          <button
            className="btn solid sm"
            aria-expanded={form}
            onClick={() => setForm((f) => !f)}
          >
            {t('factory.enqueue')}…
          </button>
        </div>
        <IconButton
          icon="x"
          label={`${t('settings.close')} (esc)`}
          onClick={close}
        />
      </header>
      <div className="ff-body">
        <div className="floor-wrap">
          {broken.map((b) =>
            // the line's own error is in its view, the feed's in its card
            (lining && b.host === lineP?.host && b.id === lineP.id)
            || (feeding && yous.some((y) => y.k === `${b.host}/${b.id}/settings`)) ? null : (
              <div
                key={`${b.host}/${b.id}`}
                className="banner err"
                role="alert"
                data-broken={b.id}
              >
                <b className="hstack flex-none">
                  {b.pc && (
                    <i
                      className="pc"
                      style={{ ['--pc' as string]: b.pc }}
                    />
                  )}
                  {b.name}
                </b>
                <span className="grow">{t('factory.settingsBroken', { error: b.error })}</span>
                <button
                  className="btn sm"
                  onClick={() => openProject(b.host, b.id)}
                >
                  {t('factory.settingsOpen')}
                </button>
              </div>
            ),
          )}
          {!feeding && yous.length > 0 && (
            <div
              className="vstack"
              role="region"
              aria-label={t('factory.you.title')}
            >
              {(allYou ? yous : yous.slice(0, 1)).map((y, n) => (
                <div
                  key={y.k}
                  className="decision"
                  data-you={y.key}
                >
                  <div className="decision-head">
                    <b>
                      <button
                        className="link mono"
                        onClick={() => (y.open ? y.open() : setOpen(y.k))}
                      >
                        {y.key}
                      </button>
                      {' · '}
                      {y.action}
                    </b>
                    {y.where && <span className="meta">{y.where}</span>}
                  </div>
                  <span
                    className="xs muted trunc"
                    title={y.q}
                  >
                    {y.q}
                  </span>
                  <div className="decision-actions">
                    <button
                      className="btn accent sm"
                      onClick={() => y.btn.act()}
                    >
                      {y.btn.label}
                    </button>
                    {n === 0 && yous.length > 1 && (
                      // the count: the rest in place, and back
                      <button
                        className="btn ghost sm"
                        aria-expanded={allYou}
                        data-you-more
                        onClick={() => setAllYou((v) => !v)}
                      >
                        {t(allYou ? 'factory.you.less' : 'factory.you.count', { n: yous.length })}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
          {form && (
            <EnqueueForm
              client={client}
              pre={pre}
              lists={lists}
              setUp={setUp}
              done={reread}
            />
          )}
          {err && (
            <div
              className="err"
              role="alert"
            >
              {err}
            </div>
          )}
          {unset.length > 0 && (
            // items on the line, but hostd applies no factory settings for the project (an untrusted or broken file)
            <div className="vstack items-start">
              <span>{t('factory.unset', { names: unset.map((p) => p.name).join(', ') })}</span>
              <button
                className="btn sm"
                onClick={() => setUp(unset[0]!.host, unset[0]!.id)}
              >
                {t('factory.settings')}
              </button>
            </div>
          )}
          {none && !(feeding && yous.length) ? (
            // hostd's lists are in: no project has the factory on, nor anything on a line
            <div className="vstack items-start">
              <b>{t('factory.empty')}</b>
              <span className="muted">{t('factory.emptyHow')}</span>
              <button
                className="btn sm"
                onClick={() => setUp(up[0]!)}
              >
                {t('factory.settings')}
              </button>
            </div>
          ) : feeding ? (
            feedView({
              cards: yous.map((y) => {
                const x = byK.get(y.k),
                  h = x && heldBy(x),
                  e = s.others.find((e) => e.k === y.k)
                return {
                  ...y,
                  q: h ? h.question : x ? feedQuestion(x.i) : e ? otherQuestion(e) : signoffQuestion(y.key),
                  title: x && titleOf(x.i),
                  plain: (!h && x && foremanOf(x.i)?.plain) || undefined,
                  open: x ? () => setOpen(x.k) : y.k.endsWith('/signoff') ? y.open : undefined,
                }
              }),
              picked: open || rel ? undefined : top, // the drawer has the one form of the screen
              pick: (k) => (setOpen(''), setRel(''), setPicked(k)),
              form: feedForm,
              toks,
              open: setOpen,
              queueAll: ({ p, keys }) => act(p.host, enqueueAll(client.call, p.host, p.id, keys)),
              now: Date.now(),
              kept: [
                ...taken
                  .filter((x) => projects.some((p) => p.host === x.host && p.id === x.offer.project))
                  .map((x) =>
                    justTaken(x, () => {
                      const undone = answerOffer(client.call, x.host, x.offer, { do: 'undo' })
                      void act(
                        x.host,
                        undone.then(() => setTaken((xs) => xs.filter((y) => y !== x))),
                      )
                    }),
                  ),
                ...projects.map((p) => (
                  <JustKept
                    key={`${p.host}/${p.id}`}
                    client={client}
                    p={p}
                    again={notesAt(p)}
                    task={(key) => {
                      const x = toks.find((y) => y.p === p && y.i.key === key)
                      return (
                        x && {
                          title: titleOf(x.i),
                          word: placeWord(placeOf(x.i), x.i.steps),
                          open: () => setOpen(x.k),
                        }
                      )
                    }}
                    changed={touched}
                  />
                )),
              ],
              talk: (
                <LineTalk
                  client={client}
                  projects={projects.filter((p) => p.config).map((p) => ({ host: p.host, id: p.id, name: where(p) }))}
                  open={(p, key) => (setOpen(''), setRel(''), setPicked(`${p.host}/${p.id}/${key}`))}
                  setUp={(p) => setUp(p.host, p.id)}
                  changed={touched}
                />
              ),
              did: (
                <DidWithout
                  client={client}
                  rows={didsOf(projects).map((x) => ({ ...x, pc: pc.get(x.p) }))}
                  setUp={(p) => openProject(p.host, p.id, 'deciders')}
                  changed={(host) => void act(host, Promise.resolve())}
                />
              ),
              memory: projects.map((p) => (
                <ForemanMemory
                  key={`${p.host}/${p.id}`}
                  client={client}
                  p={p}
                  again={notesAt(p)}
                  changed={touched}
                  name={projects.length > 1 ? where(p) : undefined}
                  openChat={openChat}
                />
              )),
            })
          ) : fv === 'floor' ? (
            floor({
              ui: floorUi,
              setUi: setFloorUi,
              toks,
              projects: projects.map((p) => ({ p, pc: pc.get(p)! })),
              open: openUsageChat,
              sel: open,
              menu,
              openRelease: (p) => setRel(`${p.host}/${p.id}`),
              rank,
              stopped,
            })
          ) : lining ? (
            lineScreen(line, () => lineP && openProject(lineP.host, lineP.id))
          ) : fv === 'causes' ? (
            // each project's causes on the line, its name over them in All
            <div className="vstack gap-4">
              {projects
                .filter((p) => p.config)
                .map((p) => (
                  <section
                    key={`${p.host}/${p.id}`}
                    data-causes-of={p.id}
                  >
                    {projects.length > 1 && <h2 className="section-label">{where(p)}</h2>}
                    <Causes
                      client={client}
                      host={p.host}
                      project={p.id}
                      rev={p.r}
                      open={(key) => {
                        const k = `${p.host}/${p.id}/${key}`
                        return byK.has(k) ? () => setOpen(k) : undefined
                      }}
                      answer={(id) => (setPicked(`${p.host}/${p.id}/cause/${id}`), go('feed'))}
                    />
                  </section>
                ))}
            </div>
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
              rank,
              enqueue: (p, key, before) => enqueueAt(client, act, p, key, before),
              backMenu: (b, at) =>
                setCtx({
                  at,
                  items: chipMenu(
                    { key: b.x.key, projects: fitting(projects, b.origin, b.x.key) },
                    { put: (p) => enqueueAt(client, act, p, b.x.key, null) },
                  ),
                }),
            })
          )}
        </div>
        {cur
          && ticketCard({
            client,
            p: cur.p,
            i: cur.i,
            f: cur.f,
            form: formOf(cur),
            acts: actsOf(cur, true),
            chat: (id) => chatOf(cur.p.host, cur.i, id ?? null),
            openChat: (s) => openChat(cur.p.host, s),
            openTalk: openTicket && (() => openTicket(ticketIdOf(cur.p.host, cur.i.project, cur.i.key))),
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
            `${entry.key} · ${entry.where}`,
            entry.key,
            <div
              className="decision"
              {...entry.attr}
            >
              <div>{entry.why}</div>
              {entry.body()}
            </div>,
          )}
      </div>
      {relP && (
        <ReleaseInspect
          p={relP}
          acts={relP.signoff ? [signoff(relP)] : []}
          close={() => setRel('')}
        />
      )}
      {met
        && metricsPanel({
          data: metrics,
          projects: projects.map((p) => ({ ...p, pc: pc.get(p)! })),
          title: `${t('factory.met.title')} · ${proj ? (projects[0]?.name ?? '') : t('factory.projects.all')}`,
          pc: proj && projects[0] ? pc.get(projects[0]) : undefined,
          checks: Object.fromEntries(
            Object.entries(lists)
              .filter(([h]) => up.includes(h))
              .map(([h, r]) => [h, r.items.find((i) => placeOf(i) === 'check')?.key]),
          ),
          settings: () => (settingsOf ? setUp(settingsOf.host, settingsOf.id) : setUp(up[0]!)),
          close: () => setMet(false),
        })}
      <footer className="ff-foot">
        <span>
          {t('factory.week.kept')}: <b className="mono ink">{s.kept}</b> · {t('factory.week.failed')}:{' '}
          <button
            className={`link mono${failed.length ? ' err' : ''}`}
            onClick={() => go('board')}
          >
            {failed.length}
          </button>
          {failed.length > 0 && ' '}
          {failed.length > 0 && (
            // the failed tickets: a click opens a card
            <span
              className="hstack gap-2"
              data-tray
            >
              {failed.map((x) => (
                <button
                  key={x.k}
                  className="link mono"
                  data-tok={x.k}
                  data-key={x.i.key}
                  data-state={placeOf(x.i)}
                  onClick={() => openUsageChat(x.k)}
                  onContextMenu={(e) => (e.preventDefault(), menu(x.k, { x: e.clientX, y: e.clientY }))}
                >
                  {x.i.key}
                </button>
              ))}
            </span>
          )}
        </span>
        {toastOf(toast.text)}
        <span className="hrow gap-2">
          {cells
            .filter((c) => c.agent)
            .map((c) => (
              // a provider out: its next probe as the tip; a click brings it back (factory.providerResume)
              <button
                key={c.agent}
                className="link mono warn"
                data-cell={c.id}
                title={outs
                  .filter((p) => p.agent === c.agent)
                  .map((p) => providerOut(p).text)
                  .join('\n')}
                onClick={() =>
                  act(
                    null,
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
            ))}
          <span className="mono">{t('factory.slots', { n: `${s.slots.work}/${s.slots.wip ?? '–'}` })}</span>
        </span>
      </footer>
      {ctx && (
        <Menu
          anchor={ctx.at}
          items={ctx.items}
          close={() => setCtx(null)}
        />
      )}
      {live && (
        <ConfirmDialog
          text={live.text}
          label={live.label}
          act={live.act}
          close={asks.close}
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
    className="fac-key vstack"
  >
    <b>{t('factory.legend.title')}</b>
    <table className="table">
      <tbody>
        {[...PHASES, ...CONDS].map((c) => (
          <tr
            key={c}
            data-code={c}
          >
            <td>
              <span className={(CONDS as readonly string[]).includes(c) ? condClass(c) : 'badge'}>{c}</span>
            </td>
            <td className="muted">{t(`factory.vocab.${c}`)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </Popover>
)
