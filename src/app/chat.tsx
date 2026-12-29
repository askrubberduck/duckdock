/** @jsxImportSource react */
// The chat feed: events grouped into turns (user bubble, tool rows, footer; no agent head: the tab names it), runs of
// ≥3 tool calls folded, a live timer under the running turn, and a jump-to-latest button.
import { Fragment, type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { boardRuns } from '../client/board.ts'
import { sameDay, talkEvents } from '../client/bot-talk.ts'
import { poolWaits } from '../client/box.ts'
import { useCleared } from '../client/cleared.ts'
import { spinFrame, useTick } from '../client/clock.ts'
import type { PendingSend } from '../client/composer-domain.ts'
import type { Foreman } from '../client/foreman.ts'
import type { HandoffAt, PlaceAt } from '../client/handoff.ts'
import { isDraft } from '../client/helpers.ts'
import { type copyHosts, fmtTime, fullTime, prevModels, statFoot, turnFoot, agentName } from '../client/look.ts'
import { notify } from '../client/notices.ts'
import { omittedOf, todoCount } from '../client/steps.ts'
import {
  hasOlder as olderOf,
  loadOlder as loadOlderOf,
  pendingApproval,
  isAgentTool,
  pinned,
  turnSince,
  release,
  forkSeqOf,
  see,
  seeBeside,
  state,
  type Key,
  timer,
  setInView,
  taskRuns,
  compactOf,
} from '../client/store.ts'
import { lineCall, planMirror } from '../client/tools.ts'
import {
  type Group,
  type Item,
  type Thread,
  type Turn,
  cardAt,
  duration,
  groupTurns,
  collapse,
  foldThreads,
  openKey,
  turnLine,
  type TurnLine,
  callsInView,
  type OpenKey,
  pendingMatched,
} from '../client/transcript.ts'
import { t, tn } from '../i18n/index.ts'
import {
  midTurn,
  type AgentId,
  type BgTask,
  type Session,
  type SessionEvent,
  type SessionId,
  type SessionStatus,
} from '../protocol.ts'
import type { LoadFile, LoadImage } from './attach.tsx'
import { DayLine, Greeting, Talk, TurnTime } from './bot-talk.tsx'
import { HostDown } from './chat-cards.tsx'
import { TodoList } from './chat-composer.tsx'
import { GroupRow } from './chat-group.tsx'
import {
  LiveRows,
  OpenEvent,
  CopyBtn,
  ForkBtn,
  Omitted,
  type Link,
  ChatKey,
  LineAsk,
  LinkRow,
  PendingBubble,
  Opens,
  since,
} from './chat-rows.tsx'
import { ItemView, ThreadRow } from './item-body.tsx'
import { turnMenu } from './items/turn.tsx'
import { groupSteps } from './models.tsx'
import { prefs, reduced } from './prefs.ts'
import { type QuoteActs, SelPop } from './sel-pop.tsx'
import { Elapsed } from './ui/elapsed.tsx'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'
import { Stat } from './ui/ui.tsx'

// A turn's Fork (to: session.fork, a subchat, or copyChat to another host) at its end's seq, and its ⋯ (session.rewind
// at seq, workspace.review at the turn number). hosts: where a copy can go (copyHosts). canSub: the human's chat, not a
// subchat. back: a subchat's, its answer at seq returned to its parent (session.return). planTo: a decided plan to the
// new-chat form at a place.
export type ForkAt = {
  to: (at: PlaceAt, seq: number) => void
  at: (how: 'reset' | 'review', seq: number) => void
  canSub?: boolean
  back?: (seq: number) => void
  hosts: () => ReturnType<typeof copyHosts>
  planTo: (plan: string, at: HandoffAt) => void
}

// A turn's files, the running one's so far too; a click opens its diff.
const TurnFiles = ({ f, open }: { f: ReturnType<typeof statFoot>; open: () => void }) => (
  <button
    className="link"
    title={f.paths.join('\n')}
    onClick={open}
  >
    {tn('count.files', f.files)}{' '}
    <Stat
      add={f.add}
      del={f.del}
    />
  </button>
)

// The turn line's spinner: a frame a tick, a frame a second with reduced motion (clock.ts spinFrame).
function Spin() {
  const r = reduced()
  useTick(true, r)
  return (
    <span
      className="turn-spin"
      aria-hidden
    >
      {spinFrame(Date.now(), r)}
    </span>
  )
}

// The one line at the transcript's end (transcript.ts turnLine): a turn at work, a wait on the human, a retry, a
// compaction, the host offline, or background commands after the turn. from: the turn's start; to: its clock stopped
// (the host offline: at its last event); wait: the human's wait's start.
function TurnStatus({
  line,
  from,
  to,
  wait,
  host,
  turnStat,
  changes,
}: {
  line: TurnLine
  from: number
  to?: number
  wait: number
  host: string
  turnStat?: Session['turnStat']
  changes: (turn: number) => void
}) {
  const [open, setOpen] = useState(false)
  const total = (
    <span className="turn-total">
      {t('turn.total')}{' '}
      <Elapsed
        from={from}
        to={to}
        whole
      />
    </span>
  )
  const todos = line.k === 'work' && line.todos
  const n = todos && todoCount(todos)
  return (
    <>
      {todos && open && <TodoList items={todos} />}
      <div
        className={`working tl-${line.k}`}
        role="status"
      >
        {line.k === 'ask' ? (
          <b className="mk-bang">!</b>
        ) : line.k === 'off' || line.k === 'retry' ? (
          <span className="dot" />
        ) : (
          <Spin />
        )}
        {line.k === 'work' || line.k === 'bg' ? (
          <span className="turn-time">
            <Elapsed
              from={from}
              whole
            />
            {line.k === 'work' && line.pool && ` · ${poolWaits(line.pool)}`}
          </span>
        ) : line.k === 'ask' ? (
          <>
            {t(line.plan ? 'turn.plan' : 'turn.ask')}
            <span className="turn-time">
              <Elapsed
                from={wait}
                whole
              />
            </span>
            {total}
          </>
        ) : (
          <>
            <span
              className="trunc"
              title={line.k === 'retry' ? line.text : undefined}
            >
              {line.k === 'retry'
                ? line.text
                : line.k === 'compact'
                  ? t('turn.compact')
                  : t('chat.hostOffline', { host })}
            </span>
            {total}
          </>
        )}
        {n && (
          <>
            {' · '}
            <button
              className="link"
              aria-expanded={open}
              title={t(open ? 'todos.hide' : 'todos.show')}
              onClick={() => setOpen(!open)}
            >
              <span className="wide">{t('turn.todos', { done: n.done, total: n.total })}</span>
              <span className="narrow">{`${n.done}/${n.total}`}</span>
            </button>
          </>
        )}
        {line.k === 'bg' && ` · ${tn('turn.bg', line.n)}`}
        {line.k === 'work' && turnStat && turnStat.stat.length > 0 && (
          <>
            {' · '}
            <TurnFiles
              f={statFoot(turnStat.stat)}
              open={() => changes(turnStat.turn)}
            />
          </>
        )}
      </div>
    </>
  )
}

// retry: the failed last turn's Retry, the primary verb first (y, as the decision cards'). prev: the latest earlier
// turn's model (its footer names the model only when it changes).
function TurnFooter({
  turn,
  prev,
  live,
  changes,
  fork,
  busy,
  last,
  since = 0,
  retry,
}: {
  turn: Turn
  prev?: string
  live: boolean
  changes: (turn: number) => void
  fork?: ForkAt
  busy: boolean
  last: number
  since?: number // a subchat's fork point: an answer before it is its parent's, not its own to return
  retry?: () => void
}) {
  const end = turn.end,
    open = useContext(OpenEvent),
    off = useContext(HostDown)
  if (!end) {
    const failed = turn.items.some((i) => i.k === 'error') // an error ended it (the agent did not start): not a cut
    return !live && (turn.cut || failed) ? (
      <div className={`meta hstack flex-wrap${failed ? ' err' : ''}`}>
        {failed && retry && (
          <button
            className="btn solid sm"
            disabled={off}
            onClick={retry}
          >
            {t('chat.retry')}
            <kbd>y</kbd>
          </button>
        )}
        {failed && (
          <Icon
            name="x"
            size={12}
          />
        )}
        {t(failed ? 'chat.turnFailed' : 'chat.interrupted')} · {timer(duration(turn))}
      </div>
    ) : null
  }
  const f = turnFoot(end, duration(turn), prev)
  const final = turn.items.findLast((i) => i.k === 'text')
  return (
    <div
      className="spread"
      title={t('chat.turnTip', { n: end.turn, start: fullTime(turn.start), end: fullTime(end.ts) })}
    >
      <span className="meta dots">
        <span>{f.took}</span>
        {f.files > 0 && (
          <span>
            <TurnFiles
              f={f}
              open={() => changes(end.turn)}
            />
          </span>
        )}
        {final?.k === 'text' && fork?.back && final.seq > since && (
          <span>
            <button
              className="link"
              disabled={off}
              onClick={() => fork.back!(final.seq)}
            >
              {t('sub.back')}
            </button>
          </span>
        )}
        {omittedOf(end).length > 0 && (
          <span>
            <Omitted
              evs={omittedOf(end)}
              open={open}
            />
          </span>
        )}
      </span>
      <span className="meta dots reveal">
        <span>{f.at}</span>
        {f.model && <span>{f.model}</span>}
        {prefs().showCost && f.cost !== undefined && <span>{f.cost}</span>}
      </span>
      <span className="icon-row reveal ml-auto">
        {final?.k === 'text' && (
          <CopyBtn
            className=""
            text={final.e.text}
          />
        )}
        {fork && (
          <ForkBtn
            seq={end.seq}
            fork={fork}
          />
        )}
        {fork && (
          <MenuButton
            className="icon-btn"
            label={t('menu.more')}
            items={() => turnMenu({ seq: end.seq, busy, end: { turn: end.turn, last: end.seq >= last } }, fork)}
          >
            <Icon name="more" />
          </MenuButton>
        )}
      </span>
    </div>
  )
}

// The chats on screen by key, each opening a tool's card it holds (openTool): a subchat copies its parent's tool ids.
const openers = new Map<Key, (id: string) => boolean>()

// A subagent's card (its task: its Agent call's id, else its own) opened and scrolled to: the ⑂ list's Show in chat.
// The latest of them: a background one's report card, else its call's; the folds that hold it open with it. No card
// (a background command still running): its tool row, its folds opened. false: no call (opencode's task), or not in a
// loaded chat k.
export const openTool = (k: Key, a: Pick<BgTask, 'tool'>) => !!a.tool && !!openers.get(k)?.(a.tool)

// What opens a tool's latest card (its Agent row or its done row), outermost first, and where it is (at: its data-tool).
// No card: its latest tool row's folds, at its outermost row's anchor (a tool row has no data-tool).
function cardPath(shown: readonly (readonly (Item | Group | Thread)[])[], id: string) {
  let card: { path: OpenKey[]; at: () => string } | undefined, row: typeof card
  const walk = (xs: readonly (Item | Group | Thread)[], up: OpenKey[], top: number) => {
    for (const x of xs) {
      const at = [...up, openKey(x)],
        seq = up.length ? top : x.seq
      if (
        x.k === 'done' ? x.e.id === id : x.k === 'tool' && x.id === id && (!!x.sub || isAgentTool(x.call?.name ?? ''))
      )
        card = { path: at, at: () => `[data-tool="${CSS.escape(id)}"]` }
      else if (x.k === 'tool' && x.id === id) row = { path: up, at: () => `#ev-${seq}` }
      if (x.k === 'group' || x.k === 'thread') walk(x.items, at, seq)
      else if (x.k === 'tool' && x.sub) walk(x.sub, at, seq)
    }
  }
  for (const s of shown) walk(s, [], 0)
  return card ?? row
}

// Hide an edge as soon as the last pixel there is visible. Sticky scrolling has a larger threshold.
function chatEdges(el: HTMLElement) {
  el.toggleAttribute('data-more-top', el.scrollTop > 1)
  el.toggleAttribute('data-more-bottom', el.scrollTop + el.clientHeight < el.scrollHeight - 1)
}

export function Chat({
  k,
  events,
  loading,
  agent,
  status,
  ws,
  dir,
  hidden,
  beside,
  changes,
  from,
  link,
  image,
  file,
  fork,
  retry,
  asking,
  advised,
  answerAsk,
  lane,
  quote,
  turnStat,
  pendingSend,
  asides,
  host = '',
  session,
}: {
  host?: string // its host's name, for the offline line
  session?: Pick<Session, 'bg' | 'todos' | 'planSeq' | 'poolWait'> // its turn line's background commands, task list and plan
  asides?: ReactNode // its /btw cards (panes/aside.tsx), under the transcript, above its working row
  turnStat?: Session['turnStat'] // the running turn's files so far, beside its time
  pendingSend?: PendingSend | null // optimistic user message while upload / session.send is in flight
  quote?: QuoteActs // a selection in it: Add to chat, Reply (sel-pop.tsx)
  advised?: Foreman | null // the foreman's advice on it
  asking?: Session['asking'] // a factory builder's open question (its card takes the answer: answerAsk)
  answerAsk?: (text: string) => unknown
  k: Key
  events: SessionEvent[]
  loading?: boolean // the session has events, none read yet: a spinner, not the new chat's hero
  agent: AgentId
  status: SessionStatus
  ws: string
  dir: string
  hidden?: boolean // under a modal dialog: not on screen, so nothing is marked seen
  beside?: boolean // a child's (panes/sub.tsx), on screen beside the open chat: seen as that (seeBeside)
  changes: (turn: number) => void // open the Changes panel on that turn
  from?: SessionId // the chat this one continues (Session.handoffFrom)
  link: Link
  image: LoadImage // a user message's image by id (session.image)
  file?: LoadFile // a user message's file by id (session.file)
  fork?: ForkAt
  retry?: () => void // the last turn failed: send its message again
  // the ticket lane (lane.tsx): head first, each card before the first turn that started after it (ts Infinity: last);
  // brief: the seq of the user message a factory run opened with, shown folded instead
  lane?: {
    head?: ReactNode
    cards: { ts: number; key: string; node: ReactNode }[]
    brief?: { seq: number; node: ReactNode }
  }
}) {
  const el = useRef<HTMLDivElement>(null)
  // A search hit this chat opens at (store.ts reach): not at its end while its pages load, then at the hit.
  const target = state.target?.k === k ? state.target : null
  const [stuck, setStuck] = useState(!target)
  const follow = useRef(stuck) // stuck as of now: a scroll and a resize in one frame come before the next render
  const top = useRef(0) // scrollTop as last seen
  const seen = useRef(0) // events when the user scrolled away
  const [open, setOpen] = useState<Map<OpenKey, boolean>>(new Map()) // rows the human opened or closed, by openKey or ctxKey
  const reveal = useRef<(() => string) | null>(null) // where the card openTool opened is: scrolled to once it shows
  const talk = useContext(Talk),
    said = useMemo(() => (talk ? talkEvents(events) : events), [!!talk, events, events.length])
  const cleared = useCleared(said)
  // length: the store may append in place
  // A lane card goes where it happened (ts): before the first turn, or in the turn it came in, before the first item
  // after it; the needs-you card (ts Infinity) after them all.
  const cuts = (lane?.cards ?? []).map((c) => c.ts).filter(Number.isFinite),
    cutKey = cuts.join()
  const grouped = groupSteps()
  const turns = useMemo(() => {
    const ts = groupTurns(cleared.events),
      shown = foldThreads(
        ts.map((turn, n) => collapse(turn, cuts, n === ts.length - 1, grouped)),
        boardRuns(cleared.events),
      ),
      prev = prevModels(cleared.events)
    return ts.map((turn, n) => ({ turn, shown: shown[n]!, prev: turn.end && prev.get(turn.end.seq) }))
  }, [cleared.events, cleared.events.length, cutKey, grouped])
  const placed = (lane?.cards ?? []).map((c) => ({
    c,
    at: cardAt(
      c.ts,
      turns.map((x) => x.turn),
      turns.map((x) => x.shown),
    ),
  }))
  const busy = midTurn(status)
  const forkSeq = fork?.back ? forkSeqOf(events) : 0
  const older = useRef<{ h: number; first: number } | null>(null) // scrollHeight and first seq while older events load
  // Hide the optimistic bubble once hostd broadcasts its real user event; animate live user events from elsewhere
  // (never history, and never double-animate one that replaced the optimistic bubble).
  const showPending =
    !!pendingSend
    && !pendingSend.queued
    && !pendingMatched(events, {
      text: pendingSend.text,
      baseSeq: pendingSend.baseSeq,
      uploading: pendingSend.progress !== null,
      attsCount: pendingSend.atts.length,
    })
  const initSeq = useRef<number | null>(events.length ? events.at(-1)!.seq : null)
  if (initSeq.current === null && events.length && !pendingSend) initSeq.current = events.at(-1)!.seq
  const pendingBase = useRef<number | null>(null)
  if (pendingSend) pendingBase.current = pendingSend.baseSeq
  const isFresh = (seq: number) =>
    initSeq.current !== null && seq > initSeq.current && (pendingBase.current === null || seq <= pendingBase.current)

  const toEnd = () => {
    const c = el.current!
    c.scrollTop = c.scrollHeight
    top.current = c.scrollTop
  }
  const stick = (on: boolean) => {
    follow.current = on
    setStuck(on)
    if (on) toEnd()
  }
  // a send goes to the end from wherever the human had scrolled, a queued one too
  useLayoutEffect(() => void (pendingSend && stick(true)), [!!pendingSend])
  useLayoutEffect(() => {
    const c = el.current
    if (!c) return
    const o = older.current
    if (o && events[0]?.seq !== o.first) ((c.scrollTop += c.scrollHeight - o.h), (older.current = null)) // keep the view
    // rows that fold as others come can leave the height as it was, yet the browser has moved the view
    else if (follow.current) toEnd()
  })
  useLayoutEffect(() => void (target && stick(false)), [target])
  // The hit in the top third, lit 2 s: the last item at or before its seq (a folded group holding it opens). None at
  // its seq (rewound, cleared): it says so and stands at the one before.
  useLayoutEffect(() => {
    const c = el.current
    if (!c || !target?.ready) return
    // the narrowest anchor whose range holds it (a thread shows at its last member, its range from its first), else
    // the last before it
    const all = [...c.querySelectorAll<HTMLElement>('.ev-at')],
      span = (a: HTMLElement) => Number(a.dataset.last) - Number(a.dataset.seq),
      held = all.filter((a) => Number(a.dataset.seq) <= target.seq && Number(a.dataset.last) >= target.seq)
    const holds = held.reduce<HTMLElement | undefined>((m, a) => (!m || span(a) < span(m) ? a : m), undefined),
      at = holds ?? all.findLast((a) => Number(a.dataset.seq) <= target.seq)
    if (!holds) notify(t('toast.matchGone'), 'error')
    if (at) {
      const fold =
        holds
        && turns
          .flatMap((x) => x.shown)
          .find((x) => (x.k === 'group' || x.k === 'thread') && x.seq === Number(at.dataset.seq))
      if (fold) setOpen((s) => new Map(s).set(openKey(fold), true))
      c.scrollTop += at.getBoundingClientRect().top - c.getBoundingClientRect().top - Math.floor(c.clientHeight / 3)
      onScroll() // a hit in the last screen may move nothing: at the end it follows again
      const row = at.nextElementSibling
      row?.classList.add('hit-flash')
      setTimeout(() => row?.classList.remove('hit-flash'), 2000)
    }
    release(k)
  }, [target, turns])
  useEffect(() => {
    const f = (id: string) => {
      const c = cardPath(
        turns.map((x) => x.shown),
        id,
      )
      if (!c) return false
      reveal.current = c.at
      setOpen((s) => new Map([...s, ...c.path.map((p) => [p, true] as const)]))
      return true
    }
    openers.set(k, f)
    return () => void (openers.get(k) === f && openers.delete(k))
  }, [k, turns])
  useLayoutEffect(() => {
    const at = reveal.current
    reveal.current = null
    const c = el.current
    if (at && c) [...c.querySelectorAll(at())].at(-1)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }, [open])
  // Read while it is on screen: this chat is only mounted in view, not under a dialog, and the window visible.
  useEffect(() => {
    const mark = (on: boolean) => (beside ? seeBeside(k, on) : see(on ? k : null))
    const look = () => mark(document.visibilityState === 'visible' && !hidden)
    look()
    document.addEventListener('visibilitychange', look)
    return () => (document.removeEventListener('visibilitychange', look), mark(false))
  }, [k, hidden, beside])
  useEffect(() => (pinned(k, stuck), () => pinned(k, false)), [k, stuck])
  // The log reads out rows added live, never history: it is silent until the first render with events and while a
  // page of older ones comes in or shows.
  const [liveFor, setLiveFor] = useState<Key | null>(null)
  useEffect(() => void (liveFor !== k && events.length && !older.current && setLiveFor(k)))
  const hasOlder = olderOf(k)
  const loadOlder = () => {
    if (older.current || !events[0]) return
    const first = events[0].seq
    older.current = { h: el.current!.scrollHeight, first }
    setLiveFor(null)
    // nothing came (refused): done; else the render with them keeps the view (the store renders them later)
    void loadOlderOf(k).finally(
      () => void (state.events.get(k)?.[0]?.seq === first && ((older.current = null), setLiveFor(k))),
    )
  }
  // a long turn folds into a few lines: older pages come in until the view is full, as nothing there scrolls to them
  useEffect(() => {
    const c = el.current
    if (c?.clientHeight && c.scrollHeight <= c.clientHeight && hasOlder && !cleared.hidden && !target) loadOlder()
  }, [turns])
  // Any change of the view's or the content's height keeps the end in view while it follows; no scroll event says so.
  useLayoutEffect(() => {
    const c = el.current
    if (!c || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (follow.current) toEnd()
      c.parentElement?.style.setProperty('--chat-gutter', `${c.offsetWidth - c.clientWidth}px`)
      chatEdges(c)
    })
    ro.observe(c)
    if (c.firstElementChild) ro.observe(c.firstElementChild)
    return () => ro.disconnect()
  }, [])
  const onScroll = () => {
    const c = el.current!
    chatEdges(c)
    const end = c.scrollHeight - c.clientHeight,
      left = end - c.scrollTop,
      was = top.current
    top.current = c.scrollTop
    // The event comes after the content may have grown: only a move up ends the follow, never the distance alone. The
    // browser moves the view up too, when the content gets shorter than where it stood.
    const on = left <= 1 || (left < 40 && c.scrollTop > was) || (follow.current && (c.scrollTop > was - 1 || end < was))
    if (!on && follow.current) seen.current = events.length
    if (on !== follow.current) stick(on)
    if (c.scrollTop < 40 && hasOlder && !cleared.hidden) loadOlder()
  }
  const toggle = (key: OpenKey, shown: boolean) => setOpen((s) => new Map(s).set(key, !shown))
  const opens = { isOpen: (key: OpenKey, dflt: boolean) => open.get(key) ?? dflt, toggle }
  const groupOpen = (g: Group) => open.get(openKey(g)) ?? false
  // the running turn's rows on screen: their background commands leave the strip above the composer
  useEffect(() =>
    setInView(
      k,
      callsInView(turns.at(-1), groupOpen, (id) => taskRuns(k, id)),
    ),
  )
  useEffect(() => () => setInView(k, new Set()), [k])
  const start = events.findLast((e) => e.type === 'turn_start')
  const wait = !!loading && !events.length // nothing but the spinner: a card drawn now would move once the events come
  const src = from && !wait && !planMirror(events, from) ? link(from) : undefined // a plan's hand-off: its mirror block links it
  const lastStart = turnSince(k, start, turns.at(-1)?.turn.start)
  const hostDown = useContext(HostDown)
  const line = turnLine({ status, ...session }, !hostDown, cleared.events.at(-1))
  const last = lineCall(events)

  return (
    <ChatKey.Provider value={k}>
      <Opens.Provider value={opens}>
        <LineAsk.Provider value={{ asking, answer: answerAsk, last: last?.id, advised }}>
          <div className="chat-wrap">
            <div
              className="chat"
              ref={el}
              onScroll={onScroll}
            >
              {/* a log: new rows are read out, a streaming row's text changes are not */}
              <div
                className="chat-col"
                role="log"
                aria-live={liveFor === k ? 'polite' : 'off'}
                aria-busy={liveFor !== k || undefined}
                aria-relevant="additions"
              >
                {hasOlder && !cleared.hidden && (
                  <button
                    className="link older"
                    onClick={loadOlder}
                  >
                    {t('chat.loadOlder')}
                  </button>
                )}
                {cleared.hidden > 0 && (
                  <button
                    className="link older"
                    onClick={() => (setLiveFor(null), cleared.show())}
                  >
                    {tn('chat.earlier', cleared.hidden)}
                  </button>
                )}
                {cleared.rewound > 0 && (
                  <button
                    className="link older"
                    onClick={() => (setLiveFor(null), cleared.toggleRewound())}
                  >
                    {tn(cleared.rewoundShown ? 'fork.rewoundHide' : 'fork.rewound', cleared.rewound)}
                  </button>
                )}
                {src && (
                  <LinkRow
                    text={t('handoff.from', { title: src.title, agent: src.agent ? agentName(src.agent) : '?' })}
                    open={src.open}
                  />
                )}
                {!wait && lane?.head}
                {talk && !wait && !hasOlder && (isDraft(talk.row) || (!turns.length && !showPending)) && <Greeting />}
                {!talk && !events.length && !loading && !showPending && (
                  <div className="empty-chat">
                    <b>
                      {agentName(agent)}
                      {ws && (
                        <>
                          {' '}
                          · <span className="mono">{ws}</span>
                        </>
                      )}
                    </b>
                    <span className="xs muted">{t('chat.start', { agent: agentName(agent), dir })}</span>
                  </div>
                )}
                {turns.map(({ turn, shown, prev }, n) => {
                  const live = busy && n === turns.length - 1
                  const node = (c: { key: string; node: ReactNode }) => <Fragment key={c.key}>{c.node}</Fragment>
                  const mine = placed.filter((x) => x.at.n === n),
                    cardsAt = (j: number) => mine.filter((x) => x.at.j === j).map((x) => node(x.c))
                  const after = cardsAt(Infinity) // after its footer
                  const before = n === 0 ? placed.filter((x) => x.at.n < 0).map((x) => node(x.c)) : null
                  // A finished session.compact turn (only its "/compact" message): one line, no agent block.
                  const only = turn.items.length === 1 && turn.items[0]!
                  const compacted = only && only.k === 'user' ? compactOf(only.e.text) : null
                  if (turn.end && only && only.k === 'user' && compacted !== null)
                    return (
                      <Fragment key={turn.seq}>
                        {before}
                        <div
                          className="meta hstack"
                          title={fullTime(turn.end.ts)}
                        >
                          <Icon
                            name="refresh"
                            size={12}
                          />
                          {t('chat.compacted')} · {fmtTime(turn.end.ts)}
                          {compacted && <span className="trunc">· {compacted}</span>}
                        </div>
                        {mine.map((x) => node(x.c))}
                      </Fragment>
                    )
                  const seen = talk ? shown.filter((i) => i.k !== 'user' || !i.e.automation) : shown
                  if (talk && !seen.length && !live) return null // news that needed no words
                  const first = talk ? seen.find((i) => i.k !== 'user')?.seq : undefined,
                    was = talk && turns.slice(0, n).findLast((x) => x.shown.length)
                  return (
                    <Fragment key={turn.seq}>
                      {before}
                      {talk && (!was || !sameDay(was.turn.start, turn.start)) && <DayLine ts={turn.start} />}
                      <section className="turn">
                        {seen.map((i, j) => (
                          <Fragment key={i.seq}>
                            {cardsAt(j)}
                            {i.seq === first && (
                              <TurnTime
                                ts={turn.start}
                                items={turn.items}
                              />
                            )}
                            <span
                              className="ev-at"
                              id={`ev-${i.seq}`}
                              data-seq={i.seq}
                              data-last={i.k === 'group' || i.k === 'thread' ? i.items.at(-1)!.seq : i.seq}
                            />
                            {i.k === 'user' && i.seq === lane?.brief?.seq ? (
                              lane.brief.node
                            ) : i.k === 'thread' ? (
                              <ThreadRow
                                x={i}
                                open={open.get(openKey(i)) ?? false}
                                toggle={() => toggle(openKey(i), open.get(openKey(i)) ?? false)}
                                running={live}
                                link={link}
                              />
                            ) : i.k === 'group' ? (
                              <GroupRow
                                g={i}
                                open={groupOpen(i)}
                                toggle={() => toggle(openKey(i), groupOpen(i))}
                                running={live}
                                link={link}
                              />
                            ) : (
                              <ItemView
                                i={i}
                                running={live}
                                link={link}
                                k={k}
                                image={image}
                                file={file}
                                fork={fork}
                                fresh={i.k === 'user' && isFresh(i.seq)}
                              />
                            )}
                          </Fragment>
                        ))}
                        {cardsAt(shown.length)}
                        {live && (
                          // read out once done, as a new row, not while it streams
                          <div
                            className="live-off"
                            aria-live="off"
                          >
                            <LiveRows k={k} />
                          </div>
                        )}
                        {!(talk && turn.end && !(retry && n === turns.length - 1)) && (
                          <TurnFooter
                            turn={turn}
                            prev={prev}
                            live={live}
                            changes={changes}
                            fork={fork}
                            busy={busy}
                            last={events.at(-1)?.seq ?? 0}
                            since={forkSeq}
                            retry={n === turns.length - 1 ? retry : undefined}
                          />
                        )}
                      </section>
                      {after}
                    </Fragment>
                  )
                })}
                {!wait
                  && placed
                    .filter((x) => x.at.n === turns.length)
                    .map((x) => <Fragment key={x.c.key}>{x.c.node}</Fragment>)}
                {showPending && pendingSend && <PendingBubble p={pendingSend} />}
                {!wait && (talk?.cards ?? asides)}
                {line && !wait && (
                  // its own status, not a row of the log; it reads out each change, so its clocks and files do not
                  <div
                    className="live-off"
                    aria-live="off"
                  >
                    <TurnStatus
                      line={line}
                      from={lastStart}
                      to={line.k === 'off' ? events.at(-1)?.ts : undefined}
                      wait={since(pendingApproval(k)?.ts ?? lastStart)}
                      host={host}
                      turnStat={turnStat}
                      changes={changes}
                    />
                  </div>
                )}
                {status === 'released' && (
                  <div className="working">
                    <span className="dot" />
                    {t('chat.released')}
                  </div>
                )}
              </div>
            </div>
            {wait && (
              <div
                className="chat-loading"
                role="status"
                aria-label={t('chat.loading')}
              >
                <span className="spin" />
              </div>
            )}
            {target && !target.ready && (
              <div
                className="finding"
                role="status"
              >
                <span className="spin" />
                {t('chat.findingMatch')}{' '}
                <button
                  className="link"
                  onClick={() => release(k)}
                >
                  {t('chat.findingMatchStop')}
                </button>
              </div>
            )}
            {!stuck && (
              <button
                className="btn jump sm"
                onClick={() => stick(true)}
              >
                {t('chat.jump')}
                {events.length > seen.current ? ` · ${events.length - seen.current}` : ''}
              </button>
            )}
            {quote && (
              <SelPop
                root={el}
                acts={quote}
              />
            )}
          </div>
        </LineAsk.Provider>
      </Opens.Provider>
    </ChatKey.Provider>
  )
}
