/** @jsxImportSource react */
// A turn's rows in the chat feed: tool, agent, shell, thinking, message and review rows, folded groups, the omitted
// marker, and the contexts the feed's provider sets (delivery, review acts, open event).
import { createContext, type CSSProperties, type ReactNode, useContext, useMemo, useState } from 'react'

import { artName } from '../client/artifacts.ts'
import { type BoardSay, fromOf, quoteOf, who } from '../client/board.ts'
import { sentRefs } from '../client/complete.ts'
import {
  AGENT_NAME,
  ctxSize,
  FINDING_GLYPH,
  FROM_LOOK,
  findingNote,
  fmtTime,
  fullTime,
  msgHead,
  msgState,
  reviewMeta as meta,
  reviewVerdict as verdictOf,
  stepLook,
} from '../client/look.ts'
import { answeredBy } from '../client/rules-edit.ts'
import {
  agentNow,
  callRuns,
  agentUses,
  saidBySub,
  agentWho,
  bgEnd,
  denied,
  doneStep,
  doneTitle,
  exitCode,
  failReason,
  liveLines,
  quietOut,
  readNote,
  runEnd,
  type StepKind,
  stepOf,
  thinkStep,
  todoCount,
} from '../client/steps.ts'
import {
  isAgentTool,
  liveBlocks,
  noticeLine,
  outputOf,
  key,
  report,
  sessionOf,
  summary,
  taskRuns,
  type Key,
  timer,
} from '../client/store.ts'
import { disputeState, type FactorySay, planHead } from '../client/tools.ts'
import {
  type Item,
  type Ev,
  type Thread,
  type Tool,
  lineAsk,
  callOf,
  verdictCall,
  planItem,
  omittedIn,
  openKey,
  ctxKey,
  ctxParts,
  refsKey,
  rowKey,
  type OpenKey,
} from '../client/transcript.ts'
import { t, tn } from '../i18n/index.ts'
import {
  type AgentKind,
  type FactoryItem,
  type Review,
  type Session,
  type SessionEvent,
  type SessionId,
  type SessionStatus,
} from '../protocol.ts'
import { AttChip, type LoadFile, type LoadImage, MsgText, remember } from './attach.tsx'
import { AskCard, LineQuestion, FileDiffs, Verdict, HostDown } from './chat-cards.tsx'
import { str, type Approve, TodoList, Approval } from './chat-composer.tsx'
import type { ForkAt } from './chat.tsx'
import type { PendingSend } from './hooks/use-composer.ts'
import { useSlice } from './hooks/use-slice.ts'
import { turnMenu } from './items/turn.tsx'
import { ActLink, Link, LiveMarkdown, Markdown, OpenFile, OriginalLink, TicketText } from './markdown.tsx'
import { lab } from './models.tsx'
import { copy } from './tauri.ts'
import { Elapsed } from './ui/elapsed.tsx'
import { Chev, Icon, type IconName } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'
import { Fold, IconButton, Stat } from './ui/ui.tsx'

// hostd's clock may be ahead of ours: a start never counts as later than now
export const since = (ts: number) => Math.min(Date.now(), ts)

// The open chat (its live command output, store.ts outputOf).
export const ChatKey = createContext<Key | undefined>(undefined)

const LIVE = 10 // a running command's last output lines shown under its row

// A running command's row's right side and the lines under it: its age, then as its output comes, its last lines.
function liveOf(k: Key | undefined, id: string, from: number | undefined, on: boolean) {
  const tail = on && k ? outputOf(k, id) : undefined
  return {
    age:
      on && from !== undefined ? (
        <span className="hint run-age trunc">
          <Elapsed from={since(from)} />
        </span>
      ) : null,
    lines: tail ? <pre className="log live">{liveLines(tail, LIVE).join('\n')}</pre> : null,
  }
}

const RunEnd = ({ ms, ok, code }: { ms?: number; ok: boolean; code?: number | null }) =>
  ms === undefined ? null : <span className={`run-end${ok ? '' : ' err'}`}>{runEnd(ms, ok, code)}</span>

// also: runs on the click too (a user message remembers its files).
export const CopyBtn = ({ text, also }: { text: string; also?: () => void }) => (
  <IconButton
    icon="copy"
    className="copy reveal"
    label={t('chat.copy')}
    onClick={() => (copy(text), also?.())}
  />
)

export const STEP_ICON: Record<StepKind, IconName> = {
  think: 'brain',
  shell: 'terminal',
  read: 'file',
  edit: 'pencil',
  search: 'search',
  web: 'globe',
  skill: 'zap',
  agent: 'sparkles',
  mcp: 'plug',
  todo: 'listChecks',
  tool: 'wrench',
}

// A step's mark in its row's icon slot (look.ts stepLook): its kind's icon pulsing while it runs (a spinner's other
// size would shift the row), the approval's !, a duckdock act's glyph, or its kind's icon (x failed).
function Mark({ l }: { l: ReturnType<typeof stepLook> }) {
  return l.state === 'run' ? (
    <span
      className="mk-run"
      title={t('chat.running')}
    >
      <Icon name={STEP_ICON[l.kind]} />
    </span>
  ) : l.state === 'ask' ? (
    <b className="mk-bang trunc">!</b>
  ) : l.glyph ? (
    <span className="glyph">{l.glyph}</span>
  ) : (
    <Icon name={l.state === 'err' ? 'x' : STEP_ICON[l.kind]} />
  )
}

// A meta line's own icon; chevronRight is only the disclosure.
const SWITCH_ICON: Record<Extract<Item, { k: 'switch' }>['e']['type'], IconName> = {
  cleared: 'refresh',
  rewound: 'undo',
  agent_stopped: 'stop',
  moved: 'server',
  branch_switch: 'refresh',
}

// The agent's questions in the feed: each under its header chip and, once answered, its answer (a rule at the left, as
// a plan's; accent while it waits).
function QuestionBlock({ e, end }: { e: Ev<'question'>; end?: Ev<'answered'> }) {
  const ans = end?.answers
  return (
    <div className={`qa${end ? ' done' : ''}`}>
      <div className="qa-h">
        {!end ? (
          <>
            {tn('q.asked', e.questions.length)}
            <span className="dim small">{t('q.below')}</span>
          </>
        ) : (
          <>
            <Icon
              name={ans ? 'check' : 'x'}
              size={12}
            />
            {t(ans ? 'q.answered' : end.by === 'agent' ? 'perm.withdrawn' : 'q.declined')}
          </>
        )}
      </div>
      <dl>
        {e.questions.map((x, j) => (
          <div key={j}>
            <dt>
              {x.header && <span className="q-chip">{x.header}</span>}
              <span>{x.text}</span>
            </dt>
            {ans && <dd>{x.secret ? '••••••' : ans[j]?.join(', ')}</dd>}
          </div>
        ))}
      </dl>
    </div>
  )
}

// The chat's open factory_ask (Session.asking) and how the human answers it (factory.answer); last: the chat's latest
// factory_ask call, the one it is.
export const LineAsk = createContext<{ asking?: Session['asking']; answer?: (text: string) => unknown; last?: string }>(
  {},
)

function LineAskRow({ x, q }: { x: Tool; q: NonNullable<ReturnType<typeof lineAsk>> }) {
  const { asking, answer, last } = useContext(LineAsk)
  const open = !x.reply && x.id === last ? asking : undefined
  const human = open?.to === 'human' && !open.product
  // answered by the product: it was the human's question (the product answers no other), the product on the answer
  return (
    <LineQuestion
      to={open?.to ?? (x.reply ? (x.reply.product ? 'human' : x.reply.by) : q.to)}
      question={q.question}
      options={q.options}
      unanswered={open?.unanswered}
      product={open?.product}
      live={!!open && !open.answered}
      answer={human && !open.answered ? answer : undefined}
      sent={human && open.answered}
      reply={x.reply}
    />
  )
}

// The chat's open rows (chat.tsx, one state by openKey and ctxKey): how a row shows, dflt while the human has not
// touched it; toggle flips it (shown: how it shows now).
export const Opens = createContext<{
  isOpen: (key: OpenKey, dflt: boolean) => boolean
  toggle: (key: OpenKey, shown: boolean) => void
}>({ isOpen: (_, dflt) => dflt, toggle: () => {} })

// A row that opens by its head: native details (keys and all), its open state the chat's (Opens) by at.
function Row({
  at,
  dflt = false,
  head,
  title,
  className,
  style,
  tool,
  children,
}: {
  at: OpenKey
  dflt?: boolean
  head: ReactNode
  title?: string
  className?: string
  style?: CSSProperties
  tool?: string // openTool scrolls to it
  children: ReactNode
}) {
  const o = useContext(Opens),
    open = o.isOpen(at, dflt)
  return (
    <details
      className={className}
      style={style}
      data-tool={tool}
      open={open}
      onToggle={(e) => e.currentTarget.open !== open && o.toggle(at, open)}
    >
      <summary title={title}>{head}</summary>
      {children}
    </details>
  )
}

// An Agent call: one line with its step count and state; open, its steps and the report (hand-back frame dropped).
function AgentRow({ x, running, compact }: { x: Tool; running: boolean; compact: boolean }) {
  const k = useContext(ChatKey)
  const r = x.result,
    sub = x.sub ?? [],
    last = sub.findLast((i): i is Tool => i.k === 'tool' && !!i.call)?.call
  const now = agentNow(x.step, last),
    uses = agentUses(sub.filter((i) => i.k === 'tool').length, x.step)
  const out = r ? report(r.output).trim() : '',
    dup = !r?.isError && saidBySub(sub.findLast((i) => i.k === 'text')?.e.text, out) // an error shows always
  const runs = callRuns(r, running, false, !!k && taskRuns(k, x.id)),
    l = stepLook({ kind: 'agent', isError: !!r?.isError, done: !!r }, runs, false)
  const className = `tool${r?.isError ? ' bad' : ''}`
  const head = (
    <>
      <Mark l={l} />
      <b className="trunc">{t('step.agent')}</b>
      <span className="sum trunc">
        {agentWho(x.call?.input) && <span className="agent-name">{agentWho(x.call?.input)} · </span>}
        <TicketText s={summary(x.call?.input)} />
      </span>
      <span className="hint trunc">
        {tn('count.toolUses', uses)}
        {(l.state === 'run' || l.state === 'cut') && ` · ${t(l.state === 'run' ? 'ev.running' : 'chat.interrupted')}`}
        {runs && now && ` · ${now}`}
        {!compact && out && (
          <span className={quietOut(r) ? 'out' : 'err'}>{` · ${out.split('\n')[0]!.replace(/^#+\s*/, '')}`}</span>
        )}
      </span>
    </>
  )
  return (
    <Row
      at={openKey(x)}
      className={className}
      tool={x.id}
      head={head}
    >
      <div className="group-body">
        {sub.map((i) => (
          <ItemView
            key={i.seq}
            i={i}
            running={running}
          />
        ))}
        {runs && k && x.call && (
          <LiveRows
            k={k}
            parent={x.call.id}
          />
        )}
        {out && !dup && (r!.isError ? <pre className="log">{out}</pre> : <Markdown text={out} />)}
      </div>
    </Row>
  )
}

// One step, one line: [kind icon or state] title preview … hint, and a file edit's +/- at the right. Open: its input
// in full, then its diff or output. Its step (an edit's diff) worked out once per event, the body only while open:
// a hundred closed edits would otherwise hold tens of thousands of diff lines in the page.
export function ToolRow({ x, running, compact = false }: { x: Tool; running: boolean; compact?: boolean }) {
  const open = useContext(Opens).isOpen(openKey(x), false)
  const k = useContext(ChatKey)
  const input = x.call?.input ?? x.ask?.input
  const asking = !x.call && !!x.ask && !x.decision
  const spin = callRuns(x.result, running, asking, !!k && taskRuns(k, x.id))
  const s = useMemo(
    () => stepOf(callOf(x), x.result, x.call?.ts, compact ? undefined : spin),
    [x.call, x.ask, x.result, compact, spin],
  )
  if (x.sub || isAgentTool(x.call?.name ?? ''))
    return (
      <AgentRow
        x={x}
        running={running}
        compact={compact}
      />
    )
  const bad = s.isError || denied(x.decision)
  const out = x.result?.output ?? ''
  const [first, ...rest] = out.split('\n')
  const ch = s.change
  const read = x.result ? readNote(s, out, bad) : ''
  const cmd = str((input as { command?: unknown } | null)?.command)
  const shell = s.kind === 'shell',
    live = liveOf(compact ? undefined : k, x.id, x.call?.ts, spin)
  const why = failReason(s.error, shell && x.result && s.ms !== undefined ? exitCode(out) : undefined)
  const decision = x.decision && ((x.ans && answeredBy(x.ans)) ?? t(`decision.${x.decision}`))
  const l = stepLook(s, spin, asking, bad)
  const className = `tool${bad ? ' bad' : ''}`
  const head = (
    <>
      <Mark l={l} />
      <b className="trunc">{s.title}</b>
      <span className="sum trunc">
        <TicketText s={s.preview} />
      </span>
      {denied(x.decision) && <span className="err">{decision}</span>}
      {!compact && x.ans?.by && x.ans.message && <span className="dim small">· {x.ans.message}</span>}
      {live.age
        ?? (l.state === 'cut' ? (
          <span className="hint trunc">{t('chat.interrupted')}</span>
        ) : (
          !compact
          && !ch
          && !(s.act && !s.error)
          && !(s.error && !why)
          && (why || read || out) && (
            <span className={`hint trunc${why || read ? '' : ' out'}`}>
              {why ? (
                <>
                  <span className="err">{why}</span>
                  {shell && x.result && ' ·'}
                </>
              ) : read ? (
                read
              ) : (
                <>
                  {first}
                  {rest.length ? ` ${tn('count.lines', rest.length)}` : ''}
                </>
              )}
            </span>
          )
        ))}
      {shell && x.result && (
        <RunEnd
          ms={s.ms}
          ok={!s.isError}
          code={exitCode(out)}
        />
      )}
      {ch && (
        <Stat
          className="stat"
          title={ch.path}
          add={ch.add}
          del={ch.del}
        />
      )}
    </>
  )
  return (
    <>
      <Row
        at={openKey(x)}
        className={className}
        title={
          [!denied(x.decision) && decision, s.ms !== undefined && timer(s.ms)].filter(Boolean).join(' · ') || undefined
        }
        head={head}
      >
        {open && decision && !denied(x.decision) && <div className="decided">{decision}</div>}
        {open && !ch && input !== undefined && (
          <pre className="log input">{cmd ?? (typeof input === 'string' ? input : JSON.stringify(input, null, 2))}</pre>
        )}
        {open && (ch ? <FileDiffs ch={ch} /> : out && <pre className="log">{out}</pre>)}
      </Row>
      {live.lines}
    </>
  )
}

// The model's reasoning: its first line, all of it open.
const ThinkRow = ({ e }: { e: Ev<'thinking'> }) => (
  <Row
    at={rowKey(e.seq)}
    className="tool think"
    head={
      <>
        <Icon name={STEP_ICON.think} />
        <b className="trunc">{t('step.thinking')}</b>
        <span className="sum trunc">{thinkStep(e.text).preview}</span>
      </>
    }
  >
    <div className="think-body">
      <Markdown text={e.text} />
    </div>
  </Row>
)

// The blocks the agent is still writing (client/store.ts liveBlocks), at its turn's end: its thinking as the row it
// becomes, on its latest line; its text as it grows, a caret after it. Its completed event replaces each. It reads its
// own slice: a tick redraws it alone, not the transcript. Shown while the turn runs; parent: a sub-agent's, in its
// card (AgentRow).
export function LiveRows({ k, parent }: { k: Key; parent?: string }) {
  useSlice(`live:${k}`)
  return liveBlocks(k, parent).map((x, i) =>
    x.kind === 'thinking' ? (
      <div
        key={i}
        className="tool think live"
      >
        <Icon name={STEP_ICON.think} />
        <b className="trunc">{t('step.thinkingLive')}</b>
        <span className="sum trunc">{x.line}</span>
      </div>
    ) : (
      <div
        key={i}
        className="live-text"
      >
        <LiveMarkdown text={x.text} />
        <span className="caret" />
      </div>
    ),
  )
}

// A session.shell run, as a Bash row: ! command, the exit code when not 0, the output inside.
function ShellRow({ i }: { i: Extract<Item, { k: 'shell' }> }) {
  const end = i.end,
    out = end?.output.trimEnd() ?? '',
    bad = !!end && end.exitCode !== 0
  const [first, ...rest] = out.split('\n')
  const live = liveOf(useContext(ChatKey), i.e.id, i.e.ts, !end)
  const head = (
    <>
      <Mark l={stepLook({ kind: 'shell', isError: bad, done: !!end }, !end, false)} />
      <b className="trunc">{t('step.shell')}</b>
      <span className="sum mono trunc">{i.e.command}</span>
      {live.age ?? (
        <span className="hint trunc">
          {first || t('panel.noOutput')}
          {rest.length ? ` ${tn('count.lines', rest.length)}` : ''}
        </span>
      )}
      {end && (
        <RunEnd
          ms={end.ts - i.e.ts}
          ok={!bad}
          code={end.exitCode}
        />
      )}
    </>
  )
  return rest.length ? (
    <Row
      at={openKey(i)}
      className={`tool${bad ? ' bad' : ''}`}
      head={head}
    >
      <pre className="log">
        {end!.cut && `… ${t('shell.cut')}\n`}
        {out}
      </pre>
    </Row>
  ) : (
    <>
      <div className={`tool${bad ? ' bad' : ''}`}>{head}</div>
      {live.lines}
    </>
  )
}

// A chat's feed_post, as its own words (DD-171): to the board, or a reply naming the post's author (a link to that
// chat) and quoting it; its tags; the text. A failed one stays its tool row.
function BoardSayRow({ p, ts, link }: { p: BoardSay; ts: number; link?: Link }) {
  const a = p.to?.author,
    go = a?.kind === 'chat' ? link?.(a.id).open : undefined
  return (
    <div className="msg-out">
      <div className="msg-head">
        <Icon
          name="board"
          size={12}
        />
        <span>
          {t(p.reply ? 'say.reply' : 'say.board')}
          {a && ' · '}
          {a
            && (go ? (
              <button
                className="link"
                onClick={go}
              >
                {who(a)}
              </button>
            ) : (
              who(a)
            ))}
        </span>
        {p.tags.length > 0 && (
          <span className="say-tags">
            {p.tags.map((x, i) => (
              <span key={i}>
                {x.kind === 'ticket' ? (
                  <TicketText s={`#${x.ref}`} />
                ) : x.kind === 'chat' ? (
                  `@${link?.(x.ref).title ?? x.ref}`
                ) : (
                  '@human'
                )}
              </span>
            ))}
          </span>
        )}
        <span
          className="t"
          title={fullTime(ts)}
        >
          {fmtTime(ts)}
        </span>
      </div>
      {p.to && <div className="msg-quote trunc">{quoteOf(p.to)}</div>}
      <div className="msg-body">
        <TicketText s={p.text} />
      </div>
    </div>
  )
}

// A line chat's words to the factory (DD-172): what they are, its ticket, a dispute's state; the title and the first
// lines, the rest (as markdown) on expand.
const SAY_TONE = { waits: ' warn', kept: '', dropped: ' ok' } as const
// The open chat's factory item (its lane's): where a dispute stands.
export const LineItem = createContext<Pick<FactoryItem, 'dispute'> | undefined>(undefined)
function FactorySayRow({ p, ts, at }: { p: FactorySay; ts: number; at: OpenKey }) {
  const o = useContext(Opens),
    open = o.isOpen(at, false),
    state = disputeState(p, useContext(LineItem))
  return (
    <div className="msg-out fac">
      <div className="msg-head">
        <span className="glyph">⚡</span>
        <span>
          {t('fsay.to')} · <b>{p.label}</b>
          {p.key && (
            <>
              {' · '}
              <TicketText s={p.key} />
            </>
          )}
        </span>
        {state && <span className={`pill${SAY_TONE[state]}`}>{t(`fsay.${state}`)}</span>}
        <span
          className="t"
          title={fullTime(ts)}
        >
          {fmtTime(ts)}
        </span>
      </div>
      {p.title && (
        <b className="msg-title">
          <TicketText s={p.title} />
        </b>
      )}
      {open ? (
        <Markdown text={p.text} />
      ) : (
        p.lines.length > 0 && (
          <div className="msg-body dim">
            <TicketText s={p.lines.join('\n')} />
          </div>
        )
      )}
      {p.more && (
        <button
          className="link small"
          onClick={() => o.toggle(at, open)}
        >
          {open ? t('fsay.collapse') : `${tn('fsay.chars', p.text.length)} · ${t('fsay.expand')}`}
        </button>
      )}
    </div>
  )
}

// The other chat of a handoff: its title (the id once it is gone), agent and how to open it.
export type Link = (id: string) => { title: string; agent?: AgentKind; status?: SessionStatus; open?: () => void }

export const LinkRow = ({ text, open }: { text: string; open?: () => void }) => (
  <div className="handoff-row dim small">
    <Icon name="arrowUpRight" />
    {open ? (
      <button
        className="link"
        onClick={open}
      >
        {text}
      </button>
    ) : (
      text
    )}
  </div>
)

// A message hostd sent the chat (fromOf). Asking for work: a strip in its source's colour, its head and its text folded;
// else one line, a tool row's. Either shows the text the agent got, frame and all, on a click.
// Its text's fold opens by its openKey, the text as the agent got it by its ctxKey (it shows no context card).
function From({ i, link }: { i: Extract<Item, { k: 'user' }>; link?: Link }) {
  const e = i.e,
    o = useContext(Opens),
    folded = !o.isOpen(openKey(i), false),
    raw = o.isOpen(ctxKey(i), false)
  const f = fromOf(e.origin!),
    go = f.chat && link?.(f.chat.id).open,
    tone = { '--c': `var(--${f.tone})` } as CSSProperties
  const glyph = <span className="g">{f.glyph}</span>,
    time = (
      <span
        className="t"
        title={fullTime(e.ts)}
      >
        {fmtTime(e.ts)}
      </span>
    ),
    framed = <pre className="log">{e.text}</pre>
  if (!f.strip)
    return (
      <Row
        at={openKey(i)}
        className="tool recv-line"
        style={tone}
        head={
          <>
            {glyph}
            <b className="trunc">{f.label}</b>
            <span className="sum trunc">
              {f.what}: {f.text.split('\n', 1)[0]}
            </span>
            {time}
          </>
        }
      >
        {framed}
      </Row>
    )
  return (
    <div
      className="recv"
      style={tone}
    >
      <div className="h">
        {glyph}
        <b>{f.label}</b>
        {!f.named && '·'}
        {f.chat
          && (go ? (
            <button
              className="link trunc"
              onClick={go}
            >
              {f.chat.title}
            </button>
          ) : (
            <span>{f.chat.title}</span>
          ))}
        {f.by && <span>{f.by}</span>}
        {f.named && f.what && '·'}
        {f.what && <span>{f.what}</span>}
        {f.ticket && <TicketText s={f.ticket} />}
        {time}
        <CopyBtn text={f.text} />
      </div>
      <div className="b">
        <Fold
          open={!folded}
          toggle={() => o.toggle(openKey(i), !folded)}
        >
          <Markdown text={f.text} />
        </Fold>
      </div>
      <button
        type="button"
        className="link small more"
        aria-expanded={raw}
        onClick={() => o.toggle(ctxKey(i), raw)}
      >
        <Chev />
        {t('msg.asGot')}
      </button>
      {raw && framed}
    </div>
  )
}

// How the open chat resolves a pending message (session.deliver); absent: its buttons are off. keyed: the one y / n answer.
// edit: a returned answer's Edit, its text into this chat's composer, the card discarded.
export const Deliver = createContext<
  | {
      keyed?: string
      act: (id: string, deliver: boolean) => Promise<unknown>
      edit?: (id: string, text: string) => Promise<unknown>
    }
  | undefined
>(undefined)

// A message from another chat, held for the user: its text and Deliver / Discard; once resolved, one line. Sent from
// here: one line that follows its resolution.
function MsgRow({ i, link }: { i: Extract<Item, { k: 'msg' }>; link?: Link }) {
  const deliver = useContext(Deliver),
    off = useContext(HostDown),
    keys = deliver?.keyed === i.e.id
  // The call in flight: hostd answers once the agent took the message, which can take its start or its turn.
  const [busy, setBusy] = useState<'deliver' | 'edit' | 'discard' | null>(null)
  const act = (b: NonNullable<typeof busy>, f: () => Promise<unknown> | undefined) => {
    setBusy(b)
    void Promise.resolve(f()).finally(() => setBusy(null))
  }
  const e = i.e,
    { text: said, role } = msgState(i.end)
  if (e.type === 'message_sent') {
    const go = link?.(e.to).open,
      tone = role === 'dim' ? '' : ` ${role}`
    return (
      <div className="msg-out">
        <div className="msg-head">
          <Icon
            name="arrowUpRight"
            size={12}
          />
          <span>
            {t('msg.to')}{' '}
            {go ? (
              <button
                className="link"
                onClick={go}
              >
                {e.toTitle}
              </button>
            ) : (
              e.toTitle
            )}
          </span>
          <span className={`pill${tone}`}>{said}</span>
        </div>
        <div className="msg-body">
          <TicketText s={e.text} />
        </div>
      </div>
    )
  }
  const head = msgHead(e)
  if (i.end || e.auto)
    return (
      <LinkRow
        text={e.auto && !i.end ? head : `${head} · ${said}`}
        open={link?.(e.from).open}
      />
    )
  return (
    <div className="ask">
      <div className="ask-q">{head}</div>
      <pre className="log ask-what">{e.text}</pre>
      <div className="actions">
        <button
          className="primary sm"
          disabled={off || !deliver || !!busy}
          onClick={() => act('deliver', () => deliver?.act(e.id, true))}
        >
          {busy === 'deliver' ? t('msg.delivering') : t('msg.deliver')}
          {keys && <kbd>y</kbd>}
        </button>
        {e.returned && (
          <button
            className="sm"
            disabled={off || !deliver?.edit || !!busy}
            onClick={() => act('edit', () => deliver?.edit?.(e.id, e.text))}
          >
            {t('msg.edit')}
          </button>
        )}
        <button
          className="sm"
          disabled={off || !deliver || !!busy}
          onClick={() => act('discard', () => deliver?.act(e.id, false))}
        >
          {t('msg.discard')}
          {keys && <kbd>n</kbd>}
        </button>
      </div>
    </div>
  )
}

// A document the agent published: its title, path and note; Open shows it in the main area. Its text is the agent's.
function ArtifactCard({ e }: { e: Ev<'artifact'> }) {
  const ctx = useContext(OpenFile)
  if (!lab('artifacts')) return null // the Labs' artifacts off: no card
  const open = e.doc ? undefined : ctx // a Claude Doc (artifacts.html 2b) has no file: its Original alone
  const said = t(e.doc ? 'chat.artifactDoc' : 'chat.artifact')
  return (
    <AskCard
      className="art-card"
      head={
        <>
          {said} <b>{artName(e)}</b>
        </>
      }
      label={said}
      aside={<span className="dim small mono trunc">{e.doc ? 'claude.ai' : e.path}</span>}
      foot={
        (open || e.url) && (
          <>
            {open && (
              <button
                className="sm"
                onClick={() =>
                  open({ path: e.path, title: e.title, art: { note: e.note, url: e.url, session: e.session } })
                }
              >
                {t('chat.artifactOpen')}
              </button>
            )}
            {e.url && <OriginalLink url={e.url} />}
          </>
        )
      }
    >
      {e.note && <div className="art-note">{e.note}</div>}
    </AskCard>
  )
}

// What a review card does (main.tsx): a finding's file opens the diff there; dismiss asks workspace.review_dismiss.
export const ReviewAct = createContext<
  { open: (path: string) => void; dismiss: (finding: string, reason: string) => Promise<unknown> } | undefined
>(undefined)

// The chat's review: its latest round in full (criteria, findings and their states), the rounds before as a line each.
function ReviewCard({ v, link }: { v: Review; link?: Link }) {
  const act = useContext(ReviewAct),
    off = useContext(HostDown)
  const [asking, setAsking] = useState<string | null>(null),
    [reason, setReason] = useState('')
  const last = v.rounds.at(-1)
  if (!last) return null
  const l = link?.(last.reviewer)
  const findings = v.rounds.flatMap((r) => r.findings)
  return (
    <div className={`review-card${last.pass === false ? ' bad' : last.pass ? ' ok' : ''}`}>
      <div className="review-head">
        <b>{verdictOf(last)}</b> · {t('review.by', { agent: AGENT_NAME[last.agent] })}
        {l?.open && (
          <>
            {' '}
            ·{' '}
            <button
              className="link"
              onClick={l.open}
            >
              {t('review.open')}
            </button>
          </>
        )}
      </div>
      <div className="review-meta dim small mono">{meta(last)}</div>
      {last.pass !== null
        && last.criteria.map((c) => (
          <div
            key={c.id}
            className={`review-c small${c.pass ? ' dim' : ' err'}`}
          >
            <Icon
              name={c.pass ? 'check' : 'x'}
              size={12}
            />{' '}
            {c.id} {c.text}
            {c.evidence && <span className="dim"> — {c.evidence}</span>}
          </div>
        ))}
      {last.notes && <div className="small dim">{last.notes}</div>}
      {findings.map((f) => (
        <div
          key={f.id}
          className={`review-f small mono${f.state !== 'open' ? ' dim' : ''}`}
        >
          {FINDING_GLYPH[f.state]}{' '}
          <button
            className="link"
            onClick={() => act?.open(f.file)}
          >
            {f.file}:{f.line}
          </button>{' '}
          {f.text}
          {f.state !== 'open' && <span> · {findingNote(f)}</span>}
          {f.state === 'open' && act && asking !== f.id && (
            <>
              {' '}
              <button
                className="sm"
                disabled={off}
                onClick={() => (setAsking(f.id), setReason(''))}
              >
                {t('review.dismiss')}
              </button>
            </>
          )}
          {asking === f.id && act && (
            <form
              className="review-why"
              onSubmit={(e) => (
                e.preventDefault(),
                reason.trim() && void act.dismiss(f.id, reason.trim()).then(() => setAsking(null))
              )}
            >
              <input
                autoFocus
                value={reason}
                aria-label={t('review.reason')}
                placeholder={t('review.reason')}
                onChange={(e) => setReason(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setAsking(null)}
              />
              <button
                className="sm primary"
                disabled={off || !reason.trim()}
              >
                {t('review.dismiss')}
              </button>
            </form>
          )}
        </div>
      ))}
      {last.pass !== null && !findings.length && <div className="small dim">{t('review.none')}</div>}
      {v.rounds
        .slice(0, -1)
        .reverse()
        .map((r) => (
          <div
            key={r.round}
            className="review-meta dim small mono"
          >
            {meta(r)} · {verdictOf(r)} · {tn('review.findings', r.findings.length)}
          </div>
        ))}
    </div>
  )
}

// How an event's part not shown opens (main.tsx: session.dump, then the host's pager in a terminal tab).
export const OpenEvent = createContext<((seq: number) => void) | undefined>(undefined)

// open: in the host's pager, a terminal tab (none on a paired device: only that the part is not shown).
export const Omitted = ({ evs, open }: { evs: SessionEvent[]; open?: (seq: number) => void }) =>
  evs.map((e) =>
    open ? (
      <button
        key={e.seq}
        className="link small omitted"
        onClick={() => open(e.seq)}
      >
        {t('ev.omitted', { what: e.omitted! })}
      </button>
    ) : (
      <span
        key={e.seq}
        className="dim small omitted"
      >
        {t('ev.notShown', { what: e.omitted! })}
      </span>
    ),
  )

// The human's text: the tags hostd read (sentRefs) link, a chat by Link, a file by OpenFile (its main-area tab);
// a ticket key as TicketText.
function TagText({ s, session, link }: { s: string; session: SessionId; link?: Link }) {
  const openFile = useContext(OpenFile)
  const out: ReactNode[] = []
  let at = 0
  for (const r of sentRefs(s, session)) {
    const open = r.kind === 'chat' ? link?.(r.ref).open : openFile && (() => openFile({ path: r.ref }))
    if (!open) continue
    out.push(
      <TicketText
        key={`t${at}`}
        s={s.slice(at, r.from)}
      />,
      <ActLink
        key={r.from}
        className="tk"
        act={open}
      >
        {s.slice(r.from, r.to)}
      </ActLink>,
    )
    at = r.to
  }
  return at ? (
    <>
      {out}
      <TicketText s={s.slice(at)} />
    </>
  ) : (
    <TicketText s={s} />
  )
}

// The context a fork's first message took to its agent (its user event's context): folded, the source chat named.
// refs: the snapshots of the message's tags (ctxParts), a card of their own.
function CtxCard({
  at,
  text,
  ctx,
  link,
  refs,
}: {
  at: OpenKey
  text: string
  ctx?: { from?: string; title?: string; turns: number }
  link?: Link
  refs?: boolean
}) {
  const title = !refs && (ctx?.title || (ctx?.from && link?.(ctx.from).title))
  return (
    <Row
      at={at}
      className="ctx-card"
      head={
        <>
          <Chev />
          <span className="ctx-title">
            {title ? t('handoff.ctxFrom', { title }) : refs ? t('mention.ctx') : t('handoff.ctx')}
          </span>
          <span className="dim">
            {[...(ctx?.turns && !refs ? [tn('handoff.ctxTurns', ctx.turns)] : []), ctxSize(text)].join(' · ')}
          </span>
          <CopyBtn text={text} />
        </>
      }
    >
      <pre>{text}</pre>
    </Row>
  )
}

// The mirror of a handed-off plan (a user event's planFrom): folded, its chat a link here; a copy's source on another
// host is named by the title it had then (i.plan.title), no link.
function PlanMirror({ i, from, link }: { i: Extract<Item, { k: 'user' }>; from: SessionId; link?: Link }) {
  const l = i.plan?.title ? undefined : link?.(from),
    title = `«${i.plan?.title || l?.title || from}»`,
    open = l?.open
  return (
    <PlanFrom
      at={openKey(i)}
      text={i.plan?.text ?? i.e.text}
      title={
        open ? (
          <button
            className="link"
            onClick={(ev) => (ev.preventDefault(), open())}
          >
            {title}
          </button>
        ) : (
          title
        )
      }
    />
  )
}

// A plan and the chat it is from, folded: the mirror's, and the new-chat form's, whose × cancels the hand-off.
export function PlanFrom({
  at,
  title,
  text,
  cancel,
}: {
  at: OpenKey
  title: ReactNode
  text: string
  cancel?: () => void
}) {
  return (
    <div className="plan-block">
      <Row
        at={at}
        head={
          <>
            <Chev />
            {`${t('ap.planFrom')} `}
            {title}
            {cancel && (
              <IconButton
                icon="x"
                className="plan-cancel"
                label={t('ap.handoffCancel')}
                onClick={(ev) => (ev.preventDefault(), cancel())}
              />
            )}
          </>
        }
      >
        <Markdown text={text} />
      </Row>
    </div>
  )
}

// An item, then a line for each of its events with a part not shown. pending, approve, link: a turn's own items only
// (a group's or an agent's steps are never asked about, nor a handoff).
export function ItemView(p: Parameters<typeof ItemBody>[0]) {
  const i = p.i,
    open = useContext(OpenEvent)
  const evs = omittedIn(i)
  return evs.length ? (
    <>
      <ItemBody {...p} />
      <Omitted
        evs={evs}
        open={open}
      />
    </>
  ) : (
    <ItemBody {...p} />
  )
}

// Optimistic user bubble shown while attachments upload and hostd accepts session.send / session.create.
export function PendingBubble({ p }: { p: PendingSend }) {
  const pct =
    p.progress && p.progress.total > 0 ? Math.min(100, Math.round((p.progress.done / p.progress.total) * 100)) : null
  return (
    <div
      className="msg-user pending msg-in"
      role="status"
      aria-live="polite"
    >
      {p.atts.length > 0 && (
        <div className="att-row">
          {p.atts.map((a, i) => (
            <AttChip
              key={`${a.name}-${a.n}-${i}`}
              name={a.name}
              mime={a.mime}
              bytes={a.bytes}
              url={a.url}
              data={a.data}
            />
          ))}
        </div>
      )}
      {(p.text || !p.atts.length) && (
        <div className="bubble">
          <TicketText s={p.text} />
          <span
            className={`send-prog${pct === null ? ' indet' : ''}`}
            aria-hidden
          >
            <i style={pct !== null ? { width: `${Math.max(4, pct)}%` } : undefined} />
          </span>
        </div>
      )}
      <div className="who">
        <span
          className="spin"
          aria-hidden
        />
        <span>{t(pct !== null ? 'chat.uploading' : 'chat.sending')}</span>
        {pct !== null && <span className="pct">{pct}%</span>}
      </div>
    </div>
  )
}

function ItemBody({
  i,
  running,
  pending,
  strip,
  approve,
  link,
  k,
  image,
  file,
  fork,
  fresh,
}: {
  fork?: ForkAt // a plan's ⋯: a new tab or workspace from it
  i: Item
  running: boolean
  pending?: boolean
  strip?: string
  approve?: Approve
  link?: Link
  k?: Key
  image?: LoadImage
  file?: LoadFile
  fresh?: boolean
}) {
  switch (i.k) {
    case 'user': {
      if (i.e.origin && !i.e.planFrom)
        return (
          <From
            i={i}
            link={link}
          />
        )
      const mirror = i.e.planFrom && (
        <PlanMirror
          i={i}
          from={i.e.planFrom}
          link={link}
        />
      )
      // a mirror's own words: the human's after the plan (a copy's send), as a bubble below it
      const said = mirror ? (i.plan?.comment ?? '') : i.e.text
      const line = i.e.native && (
        <div className="handoff-row dim small">{t('fork.native', { agent: AGENT_NAME[i.e.native] })}</div>
      )
      const parts = i.e.context ? ctxParts(i.e.context) : undefined
      const card = (line || i.e.context || mirror) && (
        <>
          {line}
          {parts?.head && (
            <CtxCard
              at={ctxKey(i)}
              text={parts.head}
              ctx={i.ctx}
              link={link}
            />
          )}
          {parts?.refs && (
            <CtxCard
              at={refsKey(i)}
              text={parts.refs}
              refs
            />
          )}
          {mirror}
        </>
      )
      if (card && !said && !i.e.images?.length && !i.e.files?.length) return card
      const msg = (
        <div className={`msg-user${fresh ? ' msg-in' : ''}`}>
          {k && image ? (
            <MsgText
              k={k}
              s={said}
              images={i.e.images}
              files={i.e.files}
              f={image}
              file={file}
              text={(x) => (
                <TagText
                  s={x}
                  session={i.e.session}
                  link={link}
                />
              )}
            />
          ) : (
            (said || (!i.e.images?.length && !i.e.files?.length)) && (
              <div className="bubble">
                <TagText
                  s={said}
                  session={i.e.session}
                  link={link}
                />
              </div>
            )
          )}
          <div className="who reveal">
            <span title={fullTime(i.e.ts)}>{fmtTime(i.e.ts)}</span>
            <CopyBtn
              text={said}
              {...(image && {
                also: () => remember({ s: said, images: i.e.images, files: i.e.files, f: image, file }),
              })}
            />
          </div>
        </div>
      )
      return card ? (
        <>
          {card}
          {msg}
        </>
      ) : (
        msg
      )
    }
    case 'text':
      return <Markdown text={i.e.text} />
    case 'think':
      return <ThinkRow e={i.e} />
    case 'usage_limit':
      return (
        <details className="usage-limit-history">
          <summary>
            <span aria-hidden="true">◷</span> {t('usageLimit.reached')}
          </summary>
          <pre>{i.e.message}</pre>
        </details>
      )
    case 'error':
      return (
        <div className="banner err">
          <pre>{i.e.message}</pre>
          <CopyBtn text={i.e.message} />
        </div>
      )
    case 'notice': {
      const l = noticeLine(i.e)
      return (
        <div className={`ev-notice${i.e.kind === 'warning' ? ' warn' : ''}`}>
          <span className="g">{l.glyph}</span>
          <span>{l.text}</span>
        </div>
      )
    }
    case 'handoff': {
      // A copy from another host: its source is a chat there, named by the title it had then; no link.
      const l = (i.e.type === 'forked' && i.e.fromHost
        ? undefined
        : link?.(i.e.type === 'forked' ? i.e.from : i.e.to)) ?? {
        title: '',
      }
      return (
        <LinkRow
          text={
            i.e.type === 'forked'
              ? i.e.fromHost
                ? t('fork.fromHost', { title: i.e.title ?? '', host: i.e.fromHost })
                : t('fork.from', { title: l.title })
              : t('handoff.to', { title: l.title, agent: AGENT_NAME[i.e.agent] })
          }
          open={l.open}
        />
      )
    }
    case 'switch':
      return (
        <div className="handoff-row dim small">
          <Icon name={SWITCH_ICON[i.e.type]} />
          {i.e.type === 'cleared'
            ? t('chat.cleared')
            : i.e.type === 'rewound'
              ? t('fork.line')
              : i.e.type === 'agent_stopped'
                ? tn('stop.line', i.e.tasks, { why: t(`stop.${i.e.reason}`) })
                : i.e.type === 'moved'
                  ? t('move.line', { host: i.e.fromHost })
                  : i.e.from
                    ? t('pr.switchLine', { from: i.e.from, to: i.e.to })
                    : t('pr.switchLineDetached', { to: i.e.to })}
        </div>
      )
    case 'done': {
      const out = report(i.e.output).trim(),
        s = i.call && bgEnd(i.call) && doneStep(i.call, i.e)
      return (
        <Row
          at={openKey(i)}
          className={`tool done${i.e.isError ? ' bad' : ''}`}
          tool={i.e.id}
          head={
            s ? (
              <>
                <Mark l={stepLook(s, false, false)} />
                <b className="trunc">{s.title}</b>
                <span className="sum trunc">{s.preview}</span>
                {s.error && (
                  <span className="hint trunc">
                    <span className="err">{s.error}</span>
                  </span>
                )}
              </>
            ) : (
              <>
                <Mark
                  l={stepLook(
                    { kind: isAgentTool(i.call?.name ?? '') ? 'agent' : 'shell', isError: i.e.isError, done: true },
                    false,
                    false,
                  )}
                />
                <b className="trunc">{doneTitle(i.call?.name ?? '')}</b>
                {i.call && (
                  <span className="sum trunc">
                    {agentWho(i.call.input) && <span className="agent-name">{agentWho(i.call.input)} · </span>}
                    {`"${summary(i.call.input)}"`}
                  </span>
                )}
                <span className={`hint trunc${quietOut(i.e) ? ' out' : ''}`}>
                  {quietOut(i.e) ? out.split('\n')[0] : <span className="err">{out.split('\n')[0]}</span>}
                </span>
              </>
            )
          }
        >
          <div className="group-body">{i.e.isError ? <pre className="log">{out}</pre> : <Markdown text={out} />}</div>
        </Row>
      )
    }
    case 'artifact':
      return <ArtifactCard e={i.e} />
    case 'review':
      return (
        <ReviewCard
          v={i.e.review}
          link={link}
        />
      )
    case 'shell':
      return <ShellRow i={i} />
    case 'msg':
      return (
        <MsgRow
          i={i}
          link={link}
        />
      )
    case 'q': // pending: QuestionCard answers it
      return (
        <QuestionBlock
          e={i.e}
          end={i.end}
        />
      )
    case 'todos':
      return i.fold ? (
        <div className="tool">
          <Icon name={STEP_ICON.todo} />
          <b className="trunc">{t('todos.updated')}</b>
          <span className="hint trunc">{`${todoCount(i.e.items).done}/${i.e.items.length}`}</span>
        </div>
      ) : (
        <TodoList items={i.e.items} />
      )
    case 'tool': {
      const q = lineAsk(i)
      if (q)
        return (
          <LineAskRow
            x={i}
            q={q}
          />
        )
      const asking = !!i.ask && !i.decision // a call awaiting its approval shows as one
      const v = asking ? undefined : verdictCall(i)
      if (v)
        return (
          <Verdict
            criteria={v.criteria}
            notes={v.notes}
            open
          />
        )
      if (i.told && i.call && !asking && !i.result?.isError)
        return (
          <FactorySayRow
            p={i.told}
            ts={i.call.ts}
            at={openKey(i)}
          />
        )
      if (i.said && i.call && !asking && !i.result?.isError)
        return (
          <BoardSayRow
            p={i.said}
            ts={i.call.ts}
            link={link}
          />
        )
      const plan = planItem(i)
      if (plan) {
        const to = i.ans?.to,
          far = i.ans?.host, // a copy on that host: its row there, no link
          there = far && to ? sessionOf(key(far, to)) : undefined,
          l: ReturnType<Link> | undefined | '' =
            to && (far ? { title: `${there ? there.title : to} · ${far}`, status: there?.status } : link?.(to))
        return (
          <div className={`plan-block${i.decision === 'deny' && !to ? ' denied' : ''}`}>
            <Row
              at={openKey(i)}
              dflt={!i.decision}
              head={
                <>
                  <Chev />
                  {planHead(plan, i.ans)}
                </>
              }
            >
              <Markdown text={plan} />
              <div className="who dim small">
                <CopyBtn text={plan} />
                {fork && i.call && (
                  <MenuButton
                    className="x copy"
                    label={t('menu.more')}
                    items={() => turnMenu({ seq: i.call!.seq, busy: false }, fork)}
                  >
                    <Icon name="more" />
                  </MenuButton>
                )}
              </div>
            </Row>
            {to && (
              <div className="plan-note small">
                {`${t('ap.planRunBy')} `}
                {l && l.open ? (
                  <button
                    className="link"
                    onClick={l.open}
                  >
                    {l.title}
                  </button>
                ) : (
                  (l && l.title) || to
                )}
                {l && l.status && <span className="dim">{` · ${t(`status.${l.status}`)}`}</span>}
              </div>
            )}
            {i.ans?.message && <div className="plan-note small dim">{`«${i.ans.message}»`}</div>}
          </div>
        )
      }
      return pending && approve && i.ask && !i.decision && i.ask.id !== strip ? (
        <Approval
          x={i}
          approve={approve}
        />
      ) : (
        <ToolRow
          x={i}
          running={running}
        />
      )
    }
  }
}

// A run of board posts with one chat (DD-178): one line, the chat a link, the post count, the newest post's start and
// the time span; open, the posts and wakes as they show alone.
export function ThreadRow({
  x,
  open,
  toggle,
  running,
  link,
}: {
  x: Thread
  open: boolean
  toggle: () => void
  running: boolean
  link?: Link
}) {
  const r = x.run,
    go = link?.(r.chat.id).open
  return (
    <div
      className="group thread"
      style={{ '--c': `var(--${FROM_LOOK.board.tone})` } as CSSProperties}
    >
      <div className="group-head">
        <button
          className="ghost"
          aria-expanded={open}
          onClick={toggle}
        >
          <Icon
            name={open ? 'chevronDown' : 'chevronRight'}
            size={12}
          />
          <span className="g">{FROM_LOOK.board.glyph}</span>
          <b>{t('say.thread')}</b>
        </button>
        {go ? (
          <button
            className="link trunc"
            onClick={go}
          >
            {r.chat.title}
          </button>
        ) : (
          <span className="link trunc">{r.chat.title}</span>
        )}
        <span
          className="sum trunc"
          title={r.last}
        >
          · {tn('say.threadOf', r.seqs.length, { text: r.last })}
        </span>
        <span
          className="t"
          title={`${fullTime(r.from)} – ${fullTime(r.to)}`}
        >
          {fmtTime(r.from)}–{fmtTime(r.to)}
        </span>
      </div>
      {open && (
        <div className="group-body">
          {x.items.map((i) => (
            <ItemView
              key={i.seq}
              i={i}
              running={running}
              link={link}
            />
          ))}
        </div>
      )}
    </div>
  )
}
