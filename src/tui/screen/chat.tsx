import { type SyntaxStyle } from '@opentui/core'
import { type ReactNode, Fragment } from 'react'

import { steersNow } from '../../agents.ts'
import { awayNote } from '../../client/away.ts'
import { askTitle, botStatus, talkPlaceholder } from '../../client/bots/helpers.ts'
import { boxDown, boxPickName, pickOf } from '../../client/box/box.ts'
import { chipTag } from '../../client/chat/quotes.ts'
import { omittedOf, openTodos } from '../../client/chat/steps.ts'
import { tag } from '../../client/chat/tags.ts'
import { answersOf, lineCall as lineCallOf, planMirror } from '../../client/chat/tools.ts'
import {
  callsInView,
  cardAt,
  ctxKey,
  planKey,
  TASK_KEY,
  duration,
  omittedIn,
  openKey,
  pendingMatched,
  type OpenKey,
  turnLine,
} from '../../client/chat/transcript.ts'
import { spinFrame, useElapsed, useTick } from '../../client/clock.ts'
import { type PendingSend, sendPct } from '../../client/domains/composer.ts'
import { kindLine } from '../../client/factory/kind-line.ts'
import { needText } from '../../client/factory/lane.ts'
import { imgExt, kb } from '../../client/format.ts'
import { childChip, mcpName, shortModel, subMarks, usageLimitText, agentName } from '../../client/look.ts'
import { type StatusField } from '../../client/prefs.ts'
import { prOf } from '../../client/prs/prs.ts'
import { summary } from '../../client/running.ts'
import { peekPrs, prefsRead } from '../../client/scope.ts'
import { reviewText } from '../../client/settings/rules-edit.ts'
import {
  canResume,
  state,
  outputOf,
  turnSince,
  asksHuman,
  key,
  liveBlocks,
  setInView,
  taskRuns,
  pendingApproval,
} from '../../client/store.ts'
import { hasChanges } from '../../client/task-folder.ts'
import { TicketsSeen } from '../../client/tickets/links.ts'
import { spentOf } from '../../client/usage.ts'
import { locale, t, tn } from '../../i18n/index.ts'
import { midTurn, queueHolds, ranModel, SILENT, type UsageWindow } from '../../protocol.ts'
import { type ChatActs } from '../acts/chat.ts'
import { QChip } from '../cards.tsx'
import { type Chat } from '../hooks/use-chat.ts'
import { type Composer } from '../hooks/use-composer.ts'
import { type HostInfo } from '../hooks/use-host-info.ts'
import { type Links } from '../hooks/use-links.ts'
import { type Nav } from '../hooks/use-nav.ts'
import { type Prompts } from '../hooks/use-prompts.ts'
import { type Running } from '../hooks/use-running.ts'
import { type Scroll } from '../hooks/use-scroll.ts'
import { type Slash } from '../hooks/use-slash.ts'
import { type Cur } from '../items/pop.ts'
import { kidsOf, subsOn } from '../items/subs.ts'
import { ASK_WORD, cut, type Seg, statusSegs, asks } from '../keys.ts'
import { TaskBox, CardLine, cardKey, KindRow, PinLine, PlanLine } from '../lane.tsx'
import { SLASH_MAX, unbang, COMPOSER_KEYS, chatId, place } from '../nav.ts'
import { Greeting, TaskLine, TurnTime } from '../talk.tsx'
import { chatNear, LiveBlocks, namedNear } from '../transcript/parts.tsx'
import {
  ArtifactsLab,
  LineItem,
  Duck,
  RemoteLine,
  Entry,
  Omitted,
  seqAt,
  type Shown,
  type StepLive,
  StepsLive,
  TurnFoot,
} from '../transcript/transcript.tsx'
import { C, Click, TextLine } from '../views.tsx'
import { Working } from '../working.tsx'
import { asideLines, asideRows } from './aside.tsx'

// The line above the composer: what runs counted (client/running.ts summary), the oldest one's time, ↓'s hint.
function RunSum({ sum, room }: { sum: ReturnType<typeof summary>; room: number }) {
  const age = useElapsed(sum.since),
    hint = `  ${t('run.openKey')}`
  return (
    <TextLine>
      <span fg={sum.scripts ? C.ok : C.accent}>{sum.scripts ? '▶ ' : `${spinFrame()} `}</span>
      <span fg={sum.scripts ? C.ok : C.dim}>
        {cut(age ? `${sum.text} · ${age}` : sum.text, room - 2 - hint.length)}
      </span>
      <span fg={C.dim}>{hint}</span>
    </TextLine>
  )
}

function PendingSendRow({ p }: { p: PendingSend }) {
  useTick(true)
  const pct = sendPct(p),
    status = pct !== null ? `${t('chat.uploading')} ${pct}%` : t('chat.sending')
  return (
    <text
      fg={C.dim}
      marginTop={1}
      flexShrink={0}
    >
      {`❯ ${p.text}  `}
      <span fg={C.accent}>{spinFrame()}</span>
      {` ${status}`}
    </text>
  )
}

function PromptGlyph({
  sending,
  bang,
  asks,
  plan,
  typing,
}: {
  sending: boolean
  bang: boolean
  asks: boolean
  plan: boolean
  typing: boolean
}) {
  useTick(sending)
  return (
    <text
      fg={sending ? C.accent : bang ? C.shell : plan ? C.plan : typing ? C.accent : C.dim}
      flexShrink={0}
    >
      {sending ? `${spinFrame()} ` : bang ? '! ' : asks ? '? ' : plan ? '◇ ' : '› '}
    </text>
  )
}

function QueuePendingLine({ p, aw }: { p: PendingSend; aw: number }) {
  useTick(true)
  const pct = sendPct(p),
    status = pct !== null ? `${t('chat.uploading')} ${pct}%` : t('chat.sending')
  const first =
    p.text
      .split('\n')
      .find((l) => l.trim())
      ?.trim() || (p.atts.length > 0 ? tn('queue.attCount', p.atts.length) : '')
  return (
    <TextLine fg={C.dim}>
      {'  '}
      <span fg={C.accent}>{spinFrame()}</span>
      {`  ${cut(first, Math.max(8, aw - status.length - 8))}  ${status}`}
    </TextLine>
  )
}

function QueueSpinRow({ text, room, suffix }: { text: string; room: number; suffix: string }) {
  useTick(true)
  return (
    <TextLine fg={C.dim}>
      {'  '}
      <span fg={C.accent}>{spinFrame()}</span>
      {`  ${cut(text, Math.max(8, room))}`}
      {suffix && <span fg={C.dim}>{suffix}</span>}
    </TextLine>
  )
}

const NO_SEQS: ReadonlyMap<OpenKey, boolean> = new Map()
type TranscriptViewModel = Pick<Nav, 'at' | 'cur' | 'tabTo'>
  & Pick<
    Chat,
    | 'asker'
    | 'bot'
    | 'offers'
    | 'briefSeq'
    | 'cleared'
    | 'evs'
    | 'lane'
    | 'turns'
    | 'open'
    | 'opened'
    | 'pending'
    | 'quest'
    | 'started'
    | 'toggleStep'
    | 'unsent'
  >
  & Pick<Composer, 'pendingSend'>
  & Pick<Scroll, 'scrolled' | 'transcriptRef'>
  & Pick<Links, 'links' | 'openLink'>
  & Pick<ChatActs, 'dump'> & { mainW: number; port: string; syntax: SyntaxStyle; artsLab: boolean }
// The chat view: the transcript with its lane; under it the composer (or the open prompt) and its status line.
export function transcriptView(m: TranscriptViewModel) {
  const {
    tabTo,
    at,
    artsLab,
    asker,
    bot,
    offers,
    briefSeq,
    cleared,
    cur,
    dump,
    evs,
    lane,
    links,
    mainW,
    turns,
    open,
    openLink,
    opened,
    pending,
    pendingSend,
    port,
    quest,
    scrolled,
    started,
    syntax,
    toggleStep,
    transcriptRef,
    unsent,
  } = m
  const w = at?.w
  let title = '',
    body: ReactNode,
    tabbed = false
  const ws = cur?.session.workspace
  const id = cur && ranModel(state.events.get(cur.key) ?? [], cur.session),
    model = id && shortModel(id)
  const handoffFrom = cur?.session.handoffFrom, // this chat continues that one (a fork, a plan's hand-off)
    from = handoffFrom && !planMirror(evs ?? [], handoffFrom) ? handoffFrom : undefined // a plan's: its mirror block links it
  const src = from ? namedNear(cur!.session.id, from) : undefined
  const line = cur && kindLine(cur.session, cur.host.sessions, lane, cur.host.outdated)
  const effort = [cur?.session.effort, cur?.session.fast && t('models.fast')].filter(Boolean).join(' · ')
  const lineCall = cur?.session.asking && evs && lineCallOf(evs) // its open factory_ask
  const turnLn = cur && turnLine(cur.session, cur.host.connected, evs?.at(-1))
  const turnRuns = !!cur && midTurn(cur.session.status),
    liveFrom = turnRuns && started ? started.seq : Infinity // the live turn's entries: past its turn_start
  const liveRows = cur && turnRuns && (
    <LiveBlocks
      blocks={liveBlocks(cur.key).filter(
        (x) => !bot || x.kind === 'thinking' || !SILENT.startsWith(x.text.trim()), // a bot's: as talkEvents
      )}
      width={mainW - 4}
    />
  )
  // an Agent call's sub-agent blocks still being written; none: undefined, so its memo'd row stays as it is
  const subLive = (i: Shown) => {
    const b = cur && turnRuns && i.k === 'tool' && i.call && !i.result ? liveBlocks(cur.key, i.id) : []
    return b.length ? b : undefined
  }
  // a fold's steps: each its own as a shown entry's
  const stepsLive: StepLive = {
    live: (id) => (cur ? outputOf(cur.key, id) : undefined),
    bg: (id) => !!cur && taskRuns(cur.key, id),
    sub: subLive,
    dump,
  }
  // each lane card's place among the turns (cardAt)
  const placed = (lane?.cards ?? []).map((c) => ({
    c,
    at: cardAt(
      c.ts,
      turns.map((x) => x.turn),
      turns.map((x) => x.shown),
    ),
  }))
  const cards = (n: number, j: number) =>
    placed
      .filter((x) => x.at.n === n && x.at.j === j)
      .map(({ c }) => (
        <CardLine
          key={cardKey(c)} // its unfold state stays with it as cards come
          c={c}
          width={mainW - 5}
          open={(u) => openLink(u, 'host')}
        />
      ))
  // What the human opened in this chat.
  const seqs = opened.k === cur?.key ? opened.seqs : NO_SEQS,
    mine = (i: Shown) => seqs.get(openKey(i)) ?? false
  // the running turn's rows on screen: their background commands leave the strip above the composer (a bump: no loop)
  if (cur)
    setInView(
      cur.key,
      callsInView(
        turns.at(-1),
        (g) => open || mine(g),
        (id) => taskRuns(cur.key, id),
      ),
    )
  // no chat title: the open tab shows it; model, limits, cost and age are on the status line
  const rv = ws?.review,
    verdict = rv ? `${t('review.chip', { mark: rv.pass === null ? '…' : rv.pass ? '✓' : '✕', n: rv.round })} · ` : '' // first: the title is cut at its end
  title = cur
    ? `${verdict}${cur.session.id} · ${cur.host.name} · ${ws?.branch ?? ws?.dir}${port}`
    : w
      ? `${w.name} · ${t('tui.noChats')}`
      : t('tui.noSession')
  const showPending =
    !!pendingSend
    && !pendingSend.queued
    && !pendingMatched(evs ?? [], {
      text: pendingSend.text,
      baseSeq: pendingSend.baseSeq,
      uploading: sendPct(pendingSend) !== null,
      attsCount: pendingSend.atts.length,
    })
  body =
    !cur
    || (!bot
      && !turns.length
      && !cleared.hidden
      && cur.session.status !== 'working'
      && !from
      && !cur.session.remote
      && !showPending) ? (
      <Duck line={t(cur ? 'chat.listening' : 'tui.noChatHere')} />
    ) : (
      <scrollbox
        ref={transcriptRef}
        key={cur?.key ?? ''}
        stickyScroll
        stickyStart="bottom"
        flexGrow={1}
        verticalScrollbarOptions={{ visible: false }}
        onMouseScroll={scrolled}
        {...links}
      >
        {from && (
          <text fg={C.dim}>
            ↩ {t('handoff.from', { title: src?.title || from, agent: src?.agent ? agentName(src.agent) : '?' })}
          </text>
        )}
        {cur?.session.remote && <RemoteLine url={cur.session.remote} />}
        {cleared.hidden > 0 && (
          <Click
            flexShrink={0}
            click={cleared.show}
          >
            <text
              fg={C.dim}
              wrapMode="none"
            >
              ▸ {tn('chat.earlier', cleared.hidden)}
            </text>
          </Click>
        )}
        {bot && !turns.length && !showPending && (
          <Greeting
            row={bot}
            offers={offers}
          />
        )}
        {cleared.rewound > 0 && (
          <Click
            flexShrink={0}
            click={cleared.toggleRewound}
          >
            <text
              fg={C.dim}
              wrapMode="none"
            >
              {cleared.rewoundShown ? '▾' : '▸'}{' '}
              {tn(cleared.rewoundShown ? 'fork.rewoundHide' : 'fork.rewound', cleared.rewound)}
            </text>
          </Click>
        )}
        {lane?.task && (
          <TaskBox
            lane={lane}
            width={mainW - 5}
            open={open || !!seqs.get(TASK_KEY)}
            toggle={() => toggleStep(TASK_KEY)}
          />
        )}
        <TicketsSeen>
          <LineItem.Provider value={lane?.item}>
            <ArtifactsLab.Provider value={artsLab}>
              <StepsLive.Provider value={stepsLive}>
                {turns.map(({ turn, shown, prev }, n) => {
                  // a bot's: news that needed no words has no row
                  const seen = bot ? shown.filter((i) => i.k !== 'user' || !i.e.automation) : shown,
                    was = bot && turns.slice(0, n).findLast((x) => x.shown.length)
                  if (bot && !seen.length && !(turnRuns && n === turns.length - 1)) return null
                  return (
                    <Fragment key={turn.seq}>
                      {n === 0 && cards(-1, 0)}
                      {bot && (
                        <TurnTime
                          ts={turn.start}
                          was={was?.turn.start}
                          items={shown}
                          row={bot}
                        />
                      )}
                      {seen.map((i, j) => {
                        const ev = i.k === 'tool' ? i.ask : i.k === 'thread' || i.k === 'group' ? undefined : i.e, // what may wait for the human
                          id = i.k === 'tool' ? i.id : i.k === 'shell' ? i.e.id : undefined
                        return (
                          <Fragment key={openKey(i)}>
                            {cards(n, j)}
                            <box
                              id={`ev-${seqAt(i)}`}
                              flexShrink={0}
                            >
                              {bot && i.k === 'msg' && i.e.type === 'message_sent' ? (
                                <TaskLine
                                  e={i.e}
                                  host={bot.host}
                                  width={mainW - 5}
                                  go={(id) => tabTo(key(bot.host, id))}
                                />
                              ) : i.seq === briefSeq && i.k === 'user' && !open && !mine(i) ? (
                                <Click click={() => toggleStep(openKey(i))}>
                                  <text
                                    height={1}
                                    wrapMode="none"
                                    fg={C.dim}
                                  >
                                    ▸ {t('lane.brief')}
                                  </text>
                                </Click>
                              ) : (
                                <Entry
                                  lang={locale()}
                                  i={i}
                                  pending={
                                    !!ev
                                    && ((asker === cur && (ev.seq === pending?.seq || ev.seq === quest?.seq))
                                      || unsent.some((m) => m === ev))
                                  } // by seq: the row's copy is not the event's
                                  open={open || mine(i)}
                                  opens={i.k === 'thread' || (i.k === 'group' && !open) ? seqs : undefined} // /expand: a group's steps open
                                  ctxOpen={i.k === 'user' && !!i.e.context && (open || !!seqs.get(ctxKey(i)))}
                                  planOpen={i.k === 'user' && !!i.e.planFrom && (open || !!seqs.get(planKey(i)))}
                                  syntax={syntax}
                                  width={mainW - 5}
                                  toggle={toggleStep}
                                  live={cur && id ? outputOf(cur.key, id) : undefined}
                                  turn={(i.k === 'group' ? i.items.at(-1)!.seq : i.seq) > liveFrom} // a background end before turn_start may open a group
                                  bg={!!cur && i.k === 'tool' && !!i.call && taskRuns(cur.key, i.id)}
                                  sub={subLive(i)}
                                  ask={
                                    i.k === 'tool' && i.call && i.call === lineCall ? cur?.session.asking : undefined
                                  }
                                  go={(id) => cur && chatNear(cur.session.id, id) && tabTo(key(cur.host.name, id))}
                                />
                              )}
                              <Omitted
                                evs={i.k === 'thread' || i.k === 'group' ? [] : omittedIn(i)}
                                dump={dump}
                              />
                            </box>
                          </Fragment>
                        )
                      })}
                      {cards(n, shown.length)}
                      {n === turns.length - 1 && liveRows}
                      {turn.end && (
                        <box
                          id={`ev-${turn.end.seq}`}
                          flexShrink={0}
                        >
                          <TurnFoot
                            e={turn.end}
                            ms={duration(turn)}
                            prev={prev}
                          />
                          <Omitted
                            evs={omittedOf(turn.end)}
                            dump={dump}
                          />
                        </box>
                      )}
                      {cards(n, Infinity)}
                    </Fragment>
                  )
                })}
              </StepsLive.Provider>
            </ArtifactsLab.Provider>
          </LineItem.Provider>
        </TicketsSeen>
        {cards(turns.length, 0)}
        {lane?.pin.need && lane.pin.need.kind !== 'approval' && (
          <TextLine fg={C.accentText}>
            {cut(`▌${needText(lane.pin.need)}`, mainW - 14)}
            <span fg={C.dim}>
              {lane.pin.need.kind === 'watch' || lane.pin.need.kind === 'push' ? '' : `  ^a ${t('lane.answer')}`}
            </span>
          </TextLine>
        )}
        {!turns.length && liveRows}
        {showPending && pendingSend && <PendingSendRow p={pendingSend} />}
        {turnLn && started && (
          <Working
            line={turnLn}
            from={turnSince(cur!.key, started)}
            to={turnLn.k === 'off' ? evs?.at(-1)?.ts : undefined}
            wait={turnLn.k === 'ask' ? (pendingApproval(cur!.key)?.ts ?? started.ts) : undefined}
            host={cur!.host.name}
            width={mainW - 5}
            stat={cur!.session.turnStat?.stat}
            diffKey={!!at && hasChanges(at.p, at.w)}
          />
        )}
      </scrollbox>
    )
  if (lane || line)
    body = (
      <box
        flexDirection="column"
        flexGrow={1}
      >
        {line && (
          <box
            flexShrink={0}
            {...links}
          >
            <KindRow
              line={line}
              open={(id) => tabTo(key(cur!.host.name, id))}
            />
          </box>
        )}
        {lane && !line?.glyph && (
          <PinLine
            lane={lane}
            width={mainW - 4}
          />
        )}
        {body}
      </box>
    )
  if (at) tabbed = true
  return { title, body, tabbed, model, effort }
}

// A subchat's line over its composer: its parent, whether it writes, its commands, and its marks last (a narrow
// terminal cuts them first).
// A bot's task has its own words.
const subLine = (cur: NonNullable<Nav['cur']>) => {
  const of = cur.host.sessions.find((s) => s.id === cur.session.parent)
  if (of?.talk) return t('helper.taskOf', { name: of.title })
  return [
    t('tui.subLine', {
      title: of?.title.trim() || cur.session.parent!,
      mode: t(cur.session.readOnly ? 'sub.readOnly' : 'sub.write'),
    }),
    subMarks(cur.session),
  ]
    .filter(Boolean)
    .join(' · ')
}

type ComposerViewModel = Pick<Nav, 'cur' | 'focus' | 'pop'>
  & Pick<Prompts, 'asking' | 'otherAnswer' | 'pick' | 'qRef' | 'questing' | 'setQ'>
  & Pick<Chat, 'asker' | 'bot' | 'pending' | 'quest' | 'thePlan'>
  & Pick<Running, 'openRun' | 'runLines'>
  & Pick<
    Composer,
    | 'atts'
    | 'bang'
    | 'drafts'
    | 'dropTag'
    | 'inRows'
    | 'inputRef'
    | 'onText'
    | 'plan'
    | 'pendingSend'
    | 'asideTo'
    | 'quotes'
    | 'sending'
    | 'slashErr'
    | 'submit'
  >
  & Pick<ChatActs, 'lostHere' | 'openQueue' | 'openSubs' | 'usageLimit' | 'resumeLimit'>
  & Pick<HostInfo, 'uKey' | 'usage'>
  & Pick<Slash, 'reslash' | 'slashList' | 'mentionList'> & {
    effort: string
    lines: number
    mainW: number
    statusFields: StatusField[] // the status line's (prefs.ts readStatusLine)
    model: string | undefined
    slashRows: (max: number, w: number) => ReactNode
    quoteSel: string | null // a transcript selection: ^l, ^r take it
    syntax: SyntaxStyle // its tag highlights' style (use-slash.ts)
  }
// The composer's attachments or quotes, one line: each a ✕ that removes it (drop its tag), then its label.
const chipRow = (xs: [tag: string, label: string][], drop: (tag: string) => void, hint?: string) => (
  <box
    height={1}
    flexShrink={0}
    flexDirection="row"
    overflow="hidden"
  >
    {xs.map(([tg, label]) => (
      <Fragment key={tg}>
        <Click click={() => drop(tg)}>
          <text fg={C.dim}>{'✕ '}</text>
        </Click>
        <text
          flexShrink={0}
          wrapMode="none"
          fg={C.text}
        >
          {`${label}  `}
        </text>
      </Fragment>
    ))}
    {hint && (
      <text
        flexShrink={0}
        wrapMode="none"
        fg={C.dim}
      >
        {hint}
      </text>
    )}
  </box>
)
// model, effort: what the chat runs, for its status line (transcriptView's).
export function composerView(m: ComposerViewModel) {
  const {
    asideTo,
    asker,
    asking,
    atts,
    bang,
    bot,
    cur,
    drafts,
    dropTag,
    effort,
    focus,
    inRows,
    inputRef,
    lines,
    lostHere,
    mainW,
    quotes,
    quoteSel,
    model,
    onText,
    openQueue,
    openSubs,
    openRun,
    otherAnswer,
    pending,
    pendingSend,
    pick,
    plan,
    pop,
    qRef,
    quest,
    questing,
    reslash,
    runLines,
    sending,
    setQ,
    slashErr,
    slashList,
    mentionList,
    syntax,
    slashRows,
    submit,
    thePlan,
    statusFields,
    uKey,
    usage,
  } = m
  let composer: ReactNode,
    slash: ReactNode,
    typed = false,
    segs: Seg[] = [] // the chat's, under the transcript's frame
  // Under the transcript, as in agent CLIs: the composer between the frame's line (keys.ts footBorder) and its
  // bottom border, which carries the chat's model · effort │ context │ limits │ cost │ age (both light up while
  // typing). Slash commands overlay the transcript's bottom, so it does not jump.
  if (cur) {
    const typing = !pop && focus === 'composer'
    const qq = questing && quest ? quest.questions[qRef.current.i] : undefined,
      q = qRef.current
    // a question's head: its header chip, its text, then where it stands among them (✓ answered, ● this one, ○ to come)
    const steps =
      quest && quest.questions.length > 1 ? quest.questions.map((_, j) => (j < q.i ? '✓' : j === q.i ? '●' : '○')) : []
    const qHead = qq && (
      <TextLine fg={C.bright}>
        <QChip q={qq} />
        <b>{cut(qq.text, mainW - 6 - (qq.header ? qq.header.length + 3 : 0) - steps.length * 2 - 2)}</b>
        {qq.secret && q.other && <span fg={C.dim}>{`  ${t('q.secret')}`}</span>}
        {steps.length > 0 && '  '}
        {steps.map((x, j) => (
          <span
            key={j}
            fg={x === '✓' ? C.ok : x === '●' ? C.accent : C.dim}
          >{` ${x}`}</span>
        ))}
      </TextLine>
    )
    const run = asking || questing || !runLines.length ? undefined : summary(runLines),
      kids = asking || questing ? undefined : kidsOf(cur), // the children chip's text (/subs lists them)
      aw = mainW - 4
    // the children line: a click opens /subs where the chat has it
    const kidsLine = kids && <TextLine fg={C.dim}>{cut(`⑂ ${childChip(kids)}`, aw)}</TextLine>
    const todos = openTodos(cur.session) // the plan line above the prompt
    const queued = asking || questing ? [] : (cur.session.queue ?? [])
    const rawPending = asking || questing ? undefined : pendingSend
    const qPending = rawPending?.queued && !queued.some((x) => x.rid === rawPending.rid) ? rawPending : undefined
    const qShown = queued.slice(0, 3),
      qMore = Math.max(0, queued.length - qShown.length),
      qRows = queued.length || qPending ? 1 + qShown.length + (qMore ? 1 : 0) + (qPending ? 1 : 0) : 0
    const card = asking || questing ? [] : asideLines(cur.host, cur.session.id, mainW - 6, asideTo)
    const quoted = quotes.get(cur.key),
      first = (s: string) => s.split('\n').find((l) => l.trim()) ?? s,
      picRows =
        (quoteSel ? 1 : 0)
        + (quoted?.reply ? 1 : 0)
        + (quoted?.chips.some((c) => c.kind === 'quote') ? 1 : 0)
        + (atts.length ? 1 : 0)
        + (lostHere.length ? 1 : 0)
        + (cur.session.parent && !(asking || questing) ? 1 : 0)
        + (cur.session.away && !(asking || questing) ? 1 : 0)
        + (bot?.state?.ask && !(asking || questing) ? 1 : 0)
        + card.length
        + (todos ? 1 : 0)
        + qRows
        + (run ? 1 : 0)
        + (kids?.groups.length ? 1 : 0) // and the running and children lines', the lost, queue and plan lines
    // rows left above the composer (its bottom border) less the notes under the list
    const slashMax = Math.max(0, Math.min(SLASH_MAX, lines - 5 - (inRows + 1 + picRows) - (slashErr ? 1 : 0)))
    segs = statusSegs(
      { ...statusInput(cur, model, effort, usage[uKey!]?.windows ?? []), fields: statusFields, plan },
      mainW - 6,
    )
    // shell mode: its note in their place// `└─… ─┘`, right-aligned
    if (bang) segs = [{ text: cut(t('shell.mode'), mainW - 6), level: 'shell' }]
    typed = typing
    // in a bot's conversation: the task that asks
    const from = asker && asker !== cur && (
      <TextLine fg={C.warn}>{cut(`! ${asker.session.title.trim() || asker.session.id}`, aw)}</TextLine>
    )
    // The approval prompt in its place: the question, then the answers (the draft waits).
    composer =
      asking && pending ? (
        <>
          {from}
          <TextLine fg={C.accentText}>
            {cut(
              thePlan === undefined
                ? asks({ agent: asker!.session.agent, tool: pending.tool, input: pending.input })
                : t('ap.plan'),
              mainW - 4,
            )}
          </TextLine>
          {(asker!.session.autoStop || pending.review) && (
            <TextLine fg={asker!.session.autoStop ? C.warn : C.dim}>
              {cut(
                asker!.session.autoStop ? t(`perm.stopped.${asker!.session.autoStop}`) : reviewText(pending.review!),
                mainW - 4,
              )}
            </TextLine>
          )}
          <TextLine>
            <span fg={C.accent}>› </span>
            {(thePlan === undefined
              ? answersOf(pending).map((a) =>
                  a === 'always' ? t(pending.always ? 'tui.ask.alwaysMenu' : 'tui.ask.rule') : t(ASK_WORD[a]),
                )
              : [t('ap.approve'), t('ap.deny'), t('ap.handoff')]
            ).map((x, i) => (
              <span
                key={i}
                fg={i === pick ? C.text : C.dim}
                bg={i === pick ? C.selBg : undefined}
              >{` ${i + 1} ${x} `}</span>
            ))}
          </TextLine>
        </>
      ) : qq && q.other ? (
        <>
          {from}
          {qHead}
          <box
            flexDirection="row"
            height={1}
            flexShrink={0}
          >
            <text
              fg={C.accent}
              flexShrink={0}
            >
              {'› '}
            </text>
            <input
              focused={!pop}
              value={q.typed}
              onInput={(v: string) => q.other && !q.done && setQ({ typed: v })}
              onSubmit={otherAnswer}
              placeholder={t('q.otherPlaceholder')}
              flexGrow={1}
            />
          </box>
        </>
      ) : qq ? (
        <>
          {from}
          {qHead}
          {[...qq.options, ...(qq.custom ? [{ label: t('q.other'), description: t('q.otherHint') }] : [])].map(
            (o, j) => {
              const on = j === q.pick,
                mark = qq.multi && j < qq.options.length ? (q.sel.includes(j) ? '☑' : '☐') : `${j + 1}`,
                room = mainW - 8 - o.label.length
              return (
                <TextLine key={j}>
                  <span fg={C.accent}>{on ? '› ' : '  '}</span>
                  <span fg={mark === '☑' ? C.accent : C.dim}>{mark} </span>
                  <span
                    fg={on ? C.bright : C.text}
                    bg={on ? C.selBg : undefined}
                  >
                    {on ? <b>{` ${o.label} `}</b> : o.label}
                  </span>
                  {o.description && room > 3 && <span fg={C.dim}>{cut(`  ${o.description}`, room)}</span>}
                </TextLine>
              )
            },
          )}
        </>
      ) : (
        <>
          {kids && kids.groups.length > 0 && (subsOn(cur) ? <Click click={openSubs}>{kidsLine}</Click> : kidsLine)}
          {run && (
            <Click click={openRun}>
              <RunSum
                sum={run}
                room={aw}
              />
            </Click>
          )}
          {asideRows(card)}
          {bot?.state?.ask && (
            <TextLine fg={C.accentText}>
              {cut(`! ${askTitle(bot.state.ask)}`, aw - 12)}
              <span fg={C.dim}>{'  ^o'}</span>
            </TextLine>
          )}
          {cur.session.parent && <TextLine fg={C.dim}>{cut(subLine(cur), aw)}</TextLine>}
          {cur.session.away && <TextLine fg={C.dim}>{cut(`${awayNote(cur.session.away)} /back`, aw)}</TextLine>}
          {lostHere.length > 0 && (
            <TextLine fg={C.warn}>
              {cut(`⚠ ${t('lost.notice')}`, aw - 30)}
              <span fg={C.dim}>{`  M-c ${t('lost.copy')} · M-x ${t('lost.dismiss')}`}</span>
            </TextLine>
          )}
          {atts.length > 0
            && chipRow(
              atts.map((x) => [
                tag(x),
                x.mime
                  ? t('attach.chip', { tag: tag(x), name: x.name || imgExt(x.mime), size: kb(x.bytes) })
                  : t('attach.fileChip', { tag: tag(x), name: x.name, size: kb(x.bytes) }),
              ]),
              dropTag,
              t('attach.tuiHint'),
            )}
          {quoteSel && (
            <TextLine fg={C.dim}>{cut(`^l ${t('chat.addToChat')} · ^r ${t('chat.reply')} · esc`, aw)}</TextLine>
          )}
          {quoted?.chips.some((c) => c.kind === 'quote')
            && chipRow(
              quoted.chips.filter((c) => c.kind === 'quote').map((c) => [chipTag(c), `${chipTag(c)} ${first(c.text)}`]),
              dropTag,
            )}
          {quoted?.reply && <TextLine fg={C.dim}>{cut(`│ ${first(quoted.reply)}`, aw)}</TextLine>}
          {todos && (
            <PlanLine
              items={todos}
              width={aw}
            />
          )}
          {(queued.length > 0 || qPending) && (
            <Click click={openQueue}>
              <TextLine fg={C.dim}>
                {cut(
                  `◷ ${t('queue.title')} (${queued.length + (qPending ? 1 : 0)}) · ${t(
                    qPending || queued.some((x) => x.sending)
                      ? 'queue.sendingHead'
                      : cur.session.queuePaused
                        ? 'queue.paused'
                        : cur.session.limit
                          ? 'queue.limited'
                          : 'queue.afterTurn',
                  )}`,
                  Math.max(12, aw - t('queue.tuiHint').length - 2),
                )}
                <span fg={C.dim}>{`  ${t('queue.tuiHint')}`}</span>
              </TextLine>
            </Click>
          )}
          {qShown.map((x, idx) => {
            const atts = x.attachments?.length ? `  [${tn('queue.attCount', x.attachments.length)}]` : ''
            const state = x.sending ? `  ${t('queue.sending')}` : ''
            const label =
              first(x.text).trim() || (x.attachments?.length ? tn('queue.attCount', x.attachments.length) : '')
            const suffix = `${first(x.text).trim() ? atts : ''}${state}`
            const room = aw - 5 - suffix.length
            return (
              <Click
                key={x.id}
                click={openQueue}
              >
                {x.sending ? (
                  <QueueSpinRow
                    text={label}
                    room={room}
                    suffix={suffix}
                  />
                ) : (
                  <TextLine fg={C.text}>
                    <span fg={C.dim}>{`  ${idx + 1}  `}</span>
                    {cut(label, Math.max(8, room))}
                    {suffix && <span fg={C.dim}>{suffix}</span>}
                  </TextLine>
                )}
              </Click>
            )
          })}
          {qMore > 0 && (
            <Click click={openQueue}>
              <TextLine fg={C.dim}>
                {'  '}
                {t('run.more', { n: qMore })}
              </TextLine>
            </Click>
          )}
          {qPending && (
            <QueuePendingLine
              p={qPending}
              aw={aw}
            />
          )}
          <box
            flexDirection="row"
            height={inRows}
            flexShrink={0}
          >
            <PromptGlyph
              sending={sending}
              bang={bang}
              asks={asksHuman(cur.session)}
              plan={plan}
              typing={typing}
            />
            <textarea
              key={cur.key}
              ref={inputRef}
              focused={typing}
              initialValue={unbang(drafts.current.get(cur.key) ?? '')}
              onContentChange={onText}
              onCursorChange={reslash}
              onSubmit={submit}
              syntaxStyle={syntax}
              flexGrow={1}
              wrapMode="char"
              keyBindings={COMPOSER_KEYS}
              placeholder={
                bang
                  ? t('tui.shellPlaceholder')
                  : asksHuman(cur.session)
                    ? t('factory.answerPrompt')
                    : bot
                      ? talkPlaceholder(bot)
                      : typing
                        ? queueHolds({ status: cur.session.status, queued: queued.length })
                          ? t(
                              steersNow(prefsRead().steer, cur.session, queued.filter((x) => !x.sending).length)
                                ? 'queue.placeholderNow'
                                : 'queue.placeholder',
                            )
                          : cur.session.suggestion
                            ? t('chat.suggestion', { text: cur.session.suggestion })
                            : t(plan ? 'tui.planPlaceholder' : 'tui.messagePlaceholder', {
                                agent: agentName(cur.session.agent),
                              })
                        : t('tui.composeHint')
              }
              placeholderColor={C.dim}
              textColor={C.text}
              focusedTextColor={C.text}
            />
          </box>
        </>
      )
    slash = (slashList.length > 0 || mentionList.length > 0) && (
      <box
        position="absolute"
        left={2}
        right={2}
        bottom={inRows + 2 + picRows}
        zIndex={5}
        backgroundColor={C.bg}
        flexDirection="column"
      >
        {slashRows(slashMax, mainW - 4)}
      </box>
    )
  }
  const l = cur?.session.limit
  if (l)
    composer = (
      <>
        <box
          flexDirection="column"
          backgroundColor={C.bg}
          paddingLeft={2}
          flexShrink={0}
        >
          <text fg={C.warn}>{`◷ ${usageLimitText(l)}`}</text>
          <box
            flexDirection="row"
            gap={2}
          >
            {canResume(cur.host, cur.session) && (
              <Click click={m.resumeLimit}>
                <text fg={C.text}>{t('usageLimit.resume')}</text>
              </Click>
            )}
            <Click click={m.usageLimit}>
              <text fg={C.dim}>{t('menu.more')}</text>
            </Click>
          </box>
        </box>
        {composer}
      </>
    )
  return { composer, slash, typed, segs }
}

// The main view's head in the chats layout (the app's bar): no chat tabs, on a chat's row "project › title" in their
// place; for a git project the branch, PR and diff of the chat's workspace at the right.
// A bot's conversation: its name and what it does now.
export function chatsHead({ at, bot, cur }: Pick<Nav, 'at' | 'cur'> & Pick<Chat, 'bot'>) {
  if (bot) return { head: [bot.x.name, botStatus(bot)].filter(Boolean).join('  ') + ' ', info: '' }
  if (at?.p.layout !== 'chats') return
  const title = cur && (cur.session.title.replace(/\s+/g, ' ').trim() || cur.session.id)
  return {
    head: at.s && title ? `${at.p.name} › ${title} ` : `${at.p.name} `, // a project's row: its name
    info: wsInfo(at),
  }
}
// A git workspace's branch, its PR and its diff ("main #12 +3 −1"), for the chats layout's head and the status line.
function wsInfo(at: NonNullable<Nav['at']>) {
  const w = at.w
  if (!at.p.git || !w) return ''
  const pr = prOf(peekPrs(at.h.name, at.p.id)?.prs ?? [], w.branch, w.createdAt),
    d = w.diff
  return [w.branch, pr && `#${pr.number}`, d && (d.added || d.removed) && `+${d.added} −${d.removed}`]
    .filter(Boolean)
    .join(' ')
}
// The open chat's status line values (keys.ts statusSegs) less the fields and plan mode: the line's and /statusline's
// samples. model, effort: transcriptView's.
export function statusInput(cur: Cur, model: string | undefined, effort: string, windows: UsageWindow[]) {
  const s = cur.session,
    at = place(chatId(cur.host.name, s.id)),
    spent = spentOf(state.events.get(cur.key) ?? [])
  return {
    model: model ?? agentName(s.agent),
    effort: effort || undefined,
    windows,
    createdAt: s.createdAt,
    context: s.context,
    cost: spent.cost,
    tokens: spent.used,
    agent: agentName(s.agent),
    host: cur.host.name,
    permission: s.permission,
    branch: at && wsInfo(at),
    now: Date.now(),
    bg: s.bg ?? 0,
    ...(s.box && {
      box: `${t('box.on')} ${boxPickName(pickOf(s.box), cur.host.name)}`,
    }),
    boxDown: boxDown({ to: s.box?.host }, state.hosts, {}),
    newSettings: !!s.newSettings,
    mcp: s.mcp?.map(mcpName),
    todos: openTodos(s),
  }
}
