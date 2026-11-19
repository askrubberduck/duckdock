/** @jsxImportSource react */
// The chat feed: events grouped into turns (user bubble, one agent head, tool rows, footer), runs of
// ≥3 tool calls folded, a live timer under the running turn, and a jump-to-latest button.
import { Fragment, type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { useCleared } from '../client/cleared.ts'
import { fmtTime, fullTime, turnFoot } from '../client/look.ts'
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
  state,
  type Key,
} from '../client/store.ts'
import { lineCall, planMirror } from '../client/tools.ts'
import { t, tn, usd } from '../i18n/index.ts'
import {
  midTurn,
  type AgentKind,
  type Session,
  type SessionEvent,
  type SessionId,
  type SessionStatus,
} from '../protocol.ts'
import type { LoadFile, LoadImage } from './attach.tsx'
import { HostDown } from './chat-cards.tsx'
import type { Approve } from './chat-composer.tsx'
import {
  OpenEvent,
  CopyBtn,
  Omitted,
  type Link,
  ChatKey,
  LineAsk,
  LinkRow,
  GroupRow,
  ItemView,
  Elapsed,
  since,
} from './chat-rows.tsx'
import { type Turn, duration, groupTurns, collapse, runningTool, fromOf, tsOf } from './chat-turns.ts'
import { prefs } from './prefs.ts'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'
import { Stat } from './ui/ui.tsx'

// How a turn's ⋯ acts (session.fork, session.rewind) at its end's seq; review (workspace.review) at its turn number.
export type ForkAt = (how: 'tab' | 'workspace' | 'reset' | 'review', seq: number) => void

// retry: the failed last turn's Retry, the primary verb first (y, as the decision cards').
function TurnFooter({
  turn,
  live,
  changes,
  fork,
  busy,
  last,
  retry,
}: {
  turn: Turn
  live: boolean
  changes: () => void
  fork?: ForkAt
  busy: boolean
  last: number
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
  const f = turnFoot(end, duration(turn))
  const final = turn.items.findLast((i) => i.k === 'text')
  return (
    <div
      className="foot"
      title={t('chat.turnTip', { n: end.turn, start: fullTime(turn.start), end: fullTime(end.ts) })}
    >
      {f.took} · {f.at}
      {f.model && ` · ${f.model}`}
      {prefs().showCost && f.cost !== undefined && ` · ${usd(f.cost)}`}
      {f.files > 0 && (
        <>
          {' '}
          ·{' '}
          <button
            className="link"
            title={f.paths.join('\n')}
            onClick={changes}
          >
            {tn('count.files', f.files)}{' '}
            <Stat
              add={f.add}
              del={f.del}
            />
          </button>
        </>
      )}
      {final?.k === 'text' && <CopyBtn text={final.e.text} />}
      {fork && (
        <MenuButton
          className="x copy reveal"
          label={t('menu.more')}
          items={() => {
            const off = { disabled: busy, hint: busy ? t('handoff.busy') : undefined }
            return [
              { label: t('fork.tab'), ...off, act: () => fork('tab', end.seq) },
              { label: t('fork.workspace'), ...off, act: () => fork('workspace', end.seq) },
              {
                label: t('fork.reset'),
                ...off,
                ...(end.seq >= last && { disabled: true }),
                act: () => fork('reset', end.seq),
              }, // the last turn: nothing to reset
              { label: t('review.turn'), title: t('review.tip'), ...off, act: () => fork('review', end.turn) },
            ]
          }}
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
  changes,
  from,
  checks,
  link,
  image,
  file,
  fork,
  retry,
  asking,
  answerAsk,
  lane,
}: {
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
  changes: () => void // open the Changes panel
  from?: SessionId // the chat this one continues (Session.handoffFrom)
  // of: the chat this one checks (Session.reviewOf, itemReviewOf); by: the chats that check this one, as their tabs name them
  checks?: { of?: { id: string; how: 'reviews' | 'factoryReviews' }; by: { title: string; open: () => void }[] }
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
  const turns = useMemo(
    () => groupTurns(cleared.events).map((turn) => ({ turn, shown: collapse(turn, cuts) })),
    [cleared.events, cleared.events.length, cutKey],
  )
  const busy = midTurn(status)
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
    const at = [...c.querySelectorAll<HTMLElement>('.ev-at')].findLast((a) => Number(a.dataset.seq) <= target.seq)
    const holds = at && Number(at.dataset.last) >= target.seq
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
    const look = () => see(document.visibilityState === 'visible' && !hidden ? k : null)
    look()
    document.addEventListener('visibilitychange', look)
    return () => (document.removeEventListener('visibilitychange', look), see(null))
  }, [k, hidden])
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
              {checks?.of
                && (() => {
                  const l = link(checks.of.id)
                  return (
                    <LinkRow
                      text={t(`check.${checks.of.how}`, { title: l.title })}
                      open={l.open}
                    />
                  )
                })()}
              {!!checks?.by.length && (
                <div className="handoff-row dim small">
                  <Icon
                    name="eye"
                    size={12}
                  />
                  {t('check.by')}{' '}
                  {checks.by.map((x, n) => (
                    <Fragment key={n}>
                      {n > 0 && ' · '}
                      <button
                        className="link"
                        onClick={x.open}
                      >
                        {x.title}
                      </button>
                    </Fragment>
                  ))}
                </div>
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
              {turns.map(({ turn, shown }, n) => {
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
                const head = shown.findIndex(
                  (i) => i.k !== 'user' && i.k !== 'handoff' && i.k !== 'switch' && i.k !== 'shell' && i.k !== 'msg',
                )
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
                          {j === head && (
                            <div className="agent">
                              <AgentMark agent={agent} />
                              {agent}
                              {!turn.end && turn.started && <span>· {fmtTime(turn.start)}</span>}
                            </div>
                          )}
                          <span
                            className="ev-at"
                            id={`ev-${i.seq}`}
                            data-seq={i.seq}
                            data-last={i.k === 'group' ? i.items.at(-1)!.seq : i.seq}
                            data-group={i.k === 'group' ? 1 : undefined}
                          />
                          {i.k === 'user' && i.seq === lane?.brief?.seq ? (
                            lane.brief.node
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
                            />
                          )}
                        </Fragment>
                      ))}
                      {cardsAt(-1)}
                      <TurnFooter
                        turn={turn}
                        live={live}
                        changes={changes}
                        fork={fork}
                        busy={busy}
                        last={events.at(-1)?.seq ?? 0}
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
                        className="cursor step"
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
                  {status === 'working' && (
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
        </div>
      </LineAsk.Provider>
    </ChatKey.Provider>
  )
}
