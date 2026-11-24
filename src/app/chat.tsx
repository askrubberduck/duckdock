/** @jsxImportSource react */
// The chat feed: events grouped into turns (user bubble, tool rows, footer; no agent head: the tab names it), runs of
// ≥3 tool calls folded, a live timer under the running turn, and a jump-to-latest button.
import { Fragment, type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { boardRuns } from '../client/board.ts'
import { useCleared } from '../client/cleared.ts'
import { type copyHosts, fmtTime, fullTime, prevModels, tipsOn, turnFoot } from '../client/look.ts'
import { nowStep, omittedOf } from '../client/steps.ts'
import {
  fmtDuration,
  hasOlder as olderOf,
  loadOlder as loadOlderOf,
  pendingApproval,
  notify,
  pinned,
  received,
  release,
  see,
  seeBeside,
  state,
  type Key,
} from '../client/store.ts'
import { lineCall, planMirror } from '../client/tools.ts'
import { t, tn } from '../i18n/index.ts'
import {
  midTurn,
  type AgentKind,
  type ProjectId,
  type Session,
  type SessionEvent,
  type SessionId,
  type SessionStatus,
} from '../protocol.ts'
import type { LoadFile, LoadImage } from './attach.tsx'
import { HostDown } from './chat-cards.tsx'
import type { Approve } from './chat-composer.tsx'
import {
  LiveRows,
  OpenEvent,
  CopyBtn,
  Omitted,
  type Link,
  ChatKey,
  LineAsk,
  LinkRow,
  GroupRow,
  ThreadRow,
  ItemView,
  Elapsed,
  since,
} from './chat-rows.tsx'
import { type Turn, duration, groupTurns, collapse, foldThreads, runningTool, fromOf, tsOf } from './chat-turns.ts'
import { turnMenu } from './items/turn.tsx'
import { prefs } from './prefs.ts'
import { type QuoteActs, SelPop } from './sel-pop.tsx'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'
import { Stat } from './ui/ui.tsx'

// How a turn's ⋯ acts (session.fork, session.rewind) at its end's seq; review (workspace.review) at its turn number.
// hosts: where a copy can go (copyHosts); copy: the chat up to seq to host's project (copyChat). sub: a subchat from
// there (session.fork sub), offered where canSub (the human's chat, not a subchat). back: a subchat's, its answer at seq
// returned to its parent (session.return).
export type ForkAt = {
  at: (how: 'tab' | 'workspace' | 'sub' | 'reset' | 'review', seq: number) => void
  canSub?: boolean
  back?: (seq: number) => void
  hosts: () => ReturnType<typeof copyHosts>
  copy: (seq: number, host: string, project: ProjectId) => void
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
      <div className={`foot${failed ? ' err' : ' muted'}`}>
        {failed && retry && (
          <button
            className="primary sm"
            disabled={off}
            onClick={retry}
          >
            {t('chat.retry')}
            <kbd>y</kbd>
          </button>
        )}
        {failed && (
          <Icon
            name="circleX"
            size={12}
          />
        )}
        {t(failed ? 'chat.turnFailed' : 'chat.interrupted')} · {fmtDuration(duration(turn))}
      </div>
    ) : null
  }
  const f = turnFoot(end, duration(turn), prev)
  const final = turn.items.findLast((i) => i.k === 'text')
  return (
    <div
      className="foot"
      title={t('chat.turnTip', { n: end.turn, start: fullTime(turn.start), end: fullTime(end.ts) })}
    >
      {f.took} · {f.at}
      {f.model && ` · ${f.model}`}
      {prefs().showCost && f.cost !== undefined && ` · ${f.cost}`}
      {f.files > 0 && (
        <>
          {' '}
          ·{' '}
          <button
            className="link"
            title={f.paths.join('\n')}
            onClick={() => changes(end.turn)}
          >
            {tn('count.files', f.files)}{' '}
            <Stat
              add={f.add}
              del={f.del}
            />
          </button>
        </>
      )}
      {final?.k === 'text' && fork?.back && final.seq > since && (
        <>
          {' '}
          ·{' '}
          <button
            className="link"
            disabled={off}
            onClick={() => fork.back!(final.seq)}
          >
            {t('sub.back')}
          </button>
        </>
      )}
      {final?.k === 'text' && <CopyBtn text={final.e.text} />}
      {fork && (
        <MenuButton
          className="x copy reveal"
          label={t('menu.more')}
          items={() => turnMenu({ seq: end.seq, busy, end: { turn: end.turn, last: end.seq >= last } }, fork)}
        >
          <Icon name="more" />
        </MenuButton>
      )}
      <Omitted
        evs={omittedOf(end)}
        open={open}
      />
    </div>
  )
}

// One line of a list, by turn: the working line's verb and tip change per turn, not per render.
const pick = (k: 'work.verbs' | 'work.tipsApp', turn = 0) => {
  const xs = t(k).split('\n')
  return xs[turn % xs.length]!
}

export const AgentMark = ({ agent }: { agent: AgentKind }) => <i className={`agent-mark a-${agent}`} />

export function Chat({
  k,
  events,
  loading,
  agent,
  status,
  ws,
  dir,
  approve,
  strip,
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
  answerAsk,
  lane,
  quote,
}: {
  quote?: QuoteActs // a selection in it: Add to chat, Reply (sel-pop.tsx)
  asking?: Session['asking'] // a factory builder's open question (its card takes the answer: answerAsk)
  answerAsk?: (text: string) => unknown
  k: Key
  events: SessionEvent[]
  loading?: boolean // the session has events, none read yet: a spinner, not the new chat's hero
  agent: AgentKind
  status: SessionStatus
  ws: string
  dir: string
  approve: Approve
  strip?: string // the approval shown in the strip above the composer: no card of its own here
  hidden?: boolean // under a modal dialog: not on screen, so nothing is marked seen
  beside?: boolean // in the subchat panel, beside the open chat: seen as that (seeBeside)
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
  const seen = useRef(0) // events when the user scrolled away
  const [open, setOpen] = useState<Set<number>>(new Set())
  const cleared = useCleared(events)
  // length: the store may append in place
  // A lane card goes where it happened (ts): before the first turn, or in the turn it came in, before the first item
  // after it; the needs-you card (ts Infinity) after them all.
  const cuts = (lane?.cards ?? []).map((c) => c.ts).filter(Number.isFinite),
    cutKey = cuts.join()
  const turns = useMemo(() => {
    const ts = groupTurns(cleared.events),
      shown = foldThreads(
        ts.map((turn) => collapse(turn, cuts)),
        boardRuns(cleared.events),
      ),
      prev = prevModels(cleared.events)
    return ts.map((turn, n) => ({ turn, shown: shown[n]!, prev: turn.end && prev.get(turn.end.seq) }))
  }, [cleared.events, cleared.events.length, cutKey])
  const busy = midTurn(status)
  const forkSeq = fork?.back ? (events.findLast((e) => e.type === 'forked')?.seq ?? 0) : 0
  // One spinner at a time: while a tool of the live turn runs, its row spins and the working line only counts.
  const toolRuns = busy && runningTool(turns.at(-1)?.turn)
  const older = useRef<{ h: number; first: number } | null>(null) // scrollHeight and first seq while older events load

  useLayoutEffect(() => {
    const c = el.current
    if (!c) return
    const o = older.current
    if (o && events[0]?.seq !== o.first) ((c.scrollTop += c.scrollHeight - o.h), (older.current = null)) // keep the view
    else if (!o && stuck) c.scrollTop = c.scrollHeight
  }, [turns, stuck, busy])
  useEffect(() => void (target && !target.ready && setStuck(false)), [target])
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
    const at =
      held.reduce<HTMLElement | undefined>((m, a) => (!m || span(a) < span(m) ? a : m), undefined)
      ?? all.findLast((a) => Number(a.dataset.seq) <= target.seq)
    const holds = at && Number(at.dataset.seq) <= target.seq && Number(at.dataset.last) >= target.seq
    if (!holds) notify(t('toast.matchGone'), 'error')
    if (at) {
      if (holds && at.dataset.group) setOpen((s) => new Set(s).add(Number(at.dataset.seq)))
      c.scrollTop += at.getBoundingClientRect().top - c.getBoundingClientRect().top - Math.floor(c.clientHeight / 3)
      const row = at.nextElementSibling
      row?.classList.add('hit-flash')
      setTimeout(() => row?.classList.remove('hit-flash'), 2000)
    }
    release(k)
  }, [target, turns])
  // the view shrinking (a phone's keyboard up, the composer growing) keeps the end in view; no scroll event says so
  useEffect(() => {
    const c = el.current
    if (!c || !stuck || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => void (c.scrollTop = c.scrollHeight))
    ro.observe(c)
    return () => ro.disconnect()
  }, [stuck])
  // Read while it is on screen: this chat is only mounted in view, not under a dialog, and the window visible.
  useEffect(() => {
    const mark = beside ? seeBeside : see
    const look = () => mark(document.visibilityState === 'visible' && !hidden ? k : null)
    look()
    document.addEventListener('visibilitychange', look)
    return () => (document.removeEventListener('visibilitychange', look), mark(null))
  }, [k, hidden, beside])
  useEffect(() => (pinned(k, stuck), () => pinned(k, false)), [k, stuck])
  const hasOlder = olderOf(k)
  const loadOlder = () => {
    if (older.current || !events[0]) return
    const first = events[0].seq
    older.current = { h: el.current!.scrollHeight, first }
    // nothing came (refused): done; else the render with them keeps the view (the store renders them later)
    void loadOlderOf(k).finally(() => void (state.events.get(k)?.[0]?.seq === first && (older.current = null)))
  }
  const onScroll = () => {
    const c = el.current!
    const atEnd = c.scrollHeight - c.scrollTop - c.clientHeight < 40
    if (!atEnd && stuck) seen.current = events.length
    if (atEnd !== stuck) setStuck(atEnd)
    if (c.scrollTop < 40 && hasOlder && !cleared.hidden) loadOlder()
  }
  const toggle = (seq: number) =>
    setOpen((s) => {
      const n = new Set(s)
      n.has(seq) ? n.delete(seq) : n.add(seq)
      return n
    })
  // hostd's clock may differ from ours: count from when this UI got the turn_start, else from its ts (capped at now)
  const start = events.findLast((e) => e.type === 'turn_start')
  const src = from && !planMirror(events, from) ? link(from) : undefined // a plan's hand-off: its mirror block links it
  const lastStart =
    (start && received.get(`${k}#${start.seq}`))
    ?? Math.min(Date.now(), start?.ts ?? turns.at(-1)?.turn.start ?? Date.now())
  const step = status === 'working' ? nowStep(cleared.events, state.pending.get(k)) : undefined
  const last = lineCall(events)

  return (
    <ChatKey.Provider value={k}>
      <LineAsk.Provider value={{ asking, answer: answerAsk, last: last?.id }}>
        <div className="chat-wrap">
          <div
            className="chat"
            ref={el}
            onScroll={onScroll}
          >
            <div className="chat-col">
              {hasOlder && !cleared.hidden && (
                <button
                  className="link small older"
                  onClick={loadOlder}
                >
                  {t('chat.loadOlder')}
                </button>
              )}
              {cleared.hidden > 0 && (
                <button
                  className="link small older"
                  onClick={cleared.show}
                >
                  {tn('chat.earlier', cleared.hidden)}
                </button>
              )}
              {cleared.rewound > 0 && (
                <button
                  className="link small older"
                  onClick={cleared.toggleRewound}
                >
                  {tn(cleared.rewoundShown ? 'fork.rewoundHide' : 'fork.rewound', cleared.rewound)}
                </button>
              )}
              {src && (
                <LinkRow
                  text={t('handoff.from', { title: src.title, agent: src.agent ?? '?' })}
                  open={src.open}
                />
              )}
              {!events.length && loading && (
                <div
                  className="chat-loading"
                  role="status"
                  aria-label={t('chat.loading')}
                >
                  <span className="spin" />
                </div>
              )}
              {!events.length && !loading && (
                <div className="empty-chat">
                  <span
                    className="logo"
                    role="img"
                    aria-label="duckdock"
                  />
                  <h2>
                    {agent} · {ws}
                  </h2>
                  <p className="dim">{t('chat.start', { agent, dir })}</p>
                </div>
              )}
              {lane?.head}
              {turns.map(({ turn, shown, prev }, n) => {
                const live = busy && n === turns.length - 1
                const from = fromOf(turn),
                  until = n === turns.length - 1 ? Infinity : fromOf(turns[n + 1]!.turn)
                const node = (c: { key: string; node: ReactNode }) => <Fragment key={c.key}>{c.node}</Fragment>
                const mine = (lane?.cards ?? []).filter((c) => Number.isFinite(c.ts) && c.ts >= from && c.ts < until)
                const ended = turn.end?.ts ?? Infinity,
                  after = mine.filter((c) => c.ts >= ended).map(node) // after its footer
                const at = shown.map(tsOf),
                  cardsAt = (j: number) =>
                    mine.filter((c) => c.ts < ended && at.findIndex((x) => x > c.ts) === j).map(node) // -1: after the items
                const before = n === 0 ? lane?.cards.filter((c) => c.ts < from).map(node) : null
                // A finished session.compact turn (only its "/compact" message): one line, no agent block.
                const only = turn.items.length === 1 && turn.items[0]!
                if (turn.end && only && only.k === 'user' && only.e.text === '/compact')
                  return (
                    <Fragment key={turn.seq}>
                      {before}
                      <div
                        className="foot"
                        title={fullTime(turn.end.ts)}
                      >
                        <Icon
                          name="refresh"
                          size={12}
                        />
                        {t('chat.compacted')} · {fmtTime(turn.end.ts)}
                      </div>
                      {mine.map(node)}
                    </Fragment>
                  )
                return (
                  <Fragment key={turn.seq}>
                    {before}
                    <section className="turn">
                      {shown.map((i, j) => (
                        <Fragment key={i.seq}>
                          {cardsAt(j)}
                          <span
                            className="ev-at"
                            id={`ev-${i.seq}`}
                            data-seq={i.seq}
                            data-last={i.k === 'group' || i.k === 'thread' ? i.items.at(-1)!.seq : i.seq}
                            data-group={i.k === 'group' || i.k === 'thread' ? 1 : undefined}
                          />
                          {i.k === 'user' && i.seq === lane?.brief?.seq ? (
                            lane.brief.node
                          ) : i.k === 'thread' ? (
                            <ThreadRow
                              x={i}
                              open={open.has(i.seq)}
                              toggle={() => toggle(i.seq)}
                              running={live}
                              link={link}
                            />
                          ) : i.k === 'group' ? (
                            <GroupRow
                              g={i}
                              open={open.has(i.seq)}
                              toggle={() => toggle(i.seq)}
                              running={live}
                            />
                          ) : (
                            <ItemView
                              i={i}
                              running={live}
                              pending={live && !turn.end}
                              strip={strip}
                              approve={approve}
                              link={link}
                              k={k}
                              image={image}
                              file={file}
                              fork={fork}
                            />
                          )}
                        </Fragment>
                      ))}
                      {cardsAt(-1)}
                      {live && <LiveRows k={k} />}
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
                    </section>
                    {after}
                  </Fragment>
                )
              })}
              {lane?.cards
                .filter((c) => !turns.length || !Number.isFinite(c.ts))
                .map((c) => (
                  <Fragment key={c.key}>{c.node}</Fragment>
                ))}
              {busy && !loading && (
                <div className="working">
                  {status !== 'working' ? <b className="mk-bang">!</b> : !toolRuns && <span className="spin" />}
                  {step ? (
                    <>
                      <span
                        className="cursor working-step"
                        title={step.text}
                      >{`${step.text}…`}</span>{' '}
                      <Elapsed
                        key={step.at}
                        from={since(step.at)}
                        fmt={fmtDuration}
                      />
                    </>
                  ) : (
                    <>
                      {status === 'working' ? (
                        <span className="cursor">
                          {t('work.duck', { verb: pick('work.verbs', start?.turn).toLowerCase() })}
                        </span>
                      ) : (
                        t('chat.waiting')
                      )}{' '}
                      {/* waiting: since the request it waits on, not since the turn began */}
                      <Elapsed from={status === 'working' ? lastStart : since(pendingApproval(k)?.ts ?? lastStart)} />
                    </>
                  )}
                  {status === 'working' && tipsOn(prefs().tips) && (
                    <div className="working-tip">
                      ⎿ {t('work.tip')}: {pick('work.tipsApp', start?.turn)}
                    </div>
                  )}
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
          {target && !target.ready && (
            <div
              className="finding small"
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
              className="jump sm"
              onClick={() => ((el.current!.scrollTop = el.current!.scrollHeight), setStuck(true))}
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
    </ChatKey.Provider>
  )
}
