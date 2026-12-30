/** @jsxImportSource react */
// A turn's rows in the chat feed: tool, agent, shell, thinking and handoff rows, folded groups, the omitted
// marker, and the contexts the feed's provider sets (delivery, open event).
import { createContext, type CSSProperties, type ReactNode, useContext, useMemo } from 'react'

import type { HandoffAt } from '../../client/chat/handoff.ts'
import {
  agentNow,
  callRuns,
  agentUses,
  saidBySub,
  agentWho,
  denied,
  deniedBy,
  exitCode,
  failReason,
  liveLines,
  quietOut,
  readNote,
  runEnd,
  type StepKind,
  stepOf,
  thinkStep,
} from '../../client/chat/steps.ts'
import { planHead } from '../../client/chat/tools.ts'
import {
  type Item,
  type Ev,
  type Tool,
  lineAsk,
  callOf,
  openKey,
  rowKey,
  type OpenKey,
} from '../../client/chat/transcript.ts'
import { type PendingSend, sendPct } from '../../client/domains/composer.ts'
import { adviceLine, type Foreman } from '../../client/factory/foreman.ts'
import { stepLook } from '../../client/look.ts'
import { answeredBy } from '../../client/settings/rules-edit.ts'
import { isAgentTool, liveBlocks, outputOf, report, summary, taskRuns, type Key, timer } from '../../client/store.ts'
import { locale, t, tn } from '../../i18n/index.ts'
import { type AgentId, type Session, type SessionEvent, type SessionStatus, SILENT } from '../../protocol.ts'
import { AttChip } from '../attach.tsx'
import { Talk } from '../bots/talk.tsx'
import { ShutSites } from '../box-net.tsx'
import { ItemView } from '../factory/item-body.tsx'
import { useSlice } from '../hooks/use-slice.ts'
import { forkMenu, placeMenu } from '../items/turn.tsx'
import { type FileAt, FilePreview, rendered } from '../screen/viewer.tsx'
import { copy } from '../tauri.ts'
import { Elapsed } from '../ui/elapsed.tsx'
import { Chev, Icon, type IconName } from '../ui/icons.tsx'
import { MenuButton } from '../ui/menu.tsx'
import { IconButton, Stat } from '../ui/ui.tsx'
import { LineQuestion, FileDiffs } from './cards.tsx'
import { str } from './chat-composer.tsx'
import type { ForkAt } from './chat.tsx'
import { LiveMarkdown, Markdown, TicketText } from './markdown.tsx'

// hostd's clock may be ahead of ours: a start never counts as later than now
export const since = (ts: number) => Math.min(Date.now(), ts)

// The open chat (its live command output, store.ts outputOf).
export const ChatKey = createContext<Key | undefined>(undefined)
// Where the open chat's files are read; none: its steps show their text output alone.
export const ChatFiles = createContext<FileAt | undefined>(undefined)

const LIVE = 10 // a running command's last output lines shown under its row

// Subscribes to live:k, as LiveRows does, so a command tick does not rebuild the transcript.
function LiveTail({ k, id }: { k: Key; id: string }) {
  useSlice(`live:${k}`)
  const tail = outputOf(k, id)
  return tail ? <pre className="log live">{liveLines(tail, LIVE).join('\n')}</pre> : null
}

// A running command's row's right side and the lines under it: its age, then as its output comes, its last lines.
function liveOf(k: Key | undefined, id: string, from: number | undefined, on: boolean) {
  return {
    age:
      on && from !== undefined ? (
        <span className="meta flex-none">
          <Elapsed from={since(from)} />
        </span>
      ) : null,
    lines:
      on && k ? (
        <LiveTail
          k={k}
          id={id}
        />
      ) : null,
  }
}

const RunEnd = ({ ms, ok, code }: { ms?: number; ok: boolean; code?: number | null }) =>
  ms === undefined ? null : <span className={`meta flex-none${ok ? '' : ' err'}`}>{runEnd(ms, ok, code)}</span>

// className: reveal, unless its row reveals it as a whole.
export const CopyBtn = ({ text, className = 'reveal' }: { text: string; className?: string }) => (
  <IconButton
    icon="copy"
    className={className}
    label={t('chat.copy')}
    onClick={() => copy(text)}
  />
)

// Fork: the chat up to seq, to the place picked (forkMenu).
export const ForkBtn = ({ seq, fork }: { seq: number; fork: ForkAt }) => (
  <MenuButton
    className="icon-btn"
    label={t('fork.here')}
    items={() => forkMenu(seq, fork)}
  >
    <Icon name="gitFork" />
  </MenuButton>
)

// Hand off: a decided plan, to the new-chat form at the place picked (placeMenu).
export const HandBtn = ({ go, hosts }: { go: (at: HandoffAt) => void; hosts: ForkAt['hosts'] }) => (
  <MenuButton
    className="icon-btn"
    label={t('ap.handoffPlan')}
    items={() => placeMenu(go, hosts)}
  >
    <Icon name="forward" />
  </MenuButton>
)

export const STEP_ICON: Record<StepKind, IconName> = {
  think: 'brain',
  shell: 'terminal',
  read: 'file',
  edit: 'pencil',
  search: 'search',
  web: 'globe',
  skill: 'zap',
  agent: 'gitFork',
  mcp: 'plug',
  todo: 'listChecks',
  tool: 'wrench',
}

// A step's mark in its row's icon slot (look.ts stepLook): its kind's icon pulsing while it runs (a spinner's other
// size would shift the row), the approval's !, a duckdock act's glyph, or its kind's icon (x failed).
export function Mark({ l }: { l: ReturnType<typeof stepLook> }) {
  return l.state === 'run' ? (
    <span
      className="mk-run"
      title={t('chat.running')}
    >
      <Icon name={STEP_ICON[l.kind]} />
    </span>
  ) : l.state === 'ask' ? (
    <b
      className="mk-bang trunc"
      role="img"
      title={t('chat.waiting')}
      aria-label={t('chat.waiting')}
    >
      !
    </b>
  ) : l.glyph ? (
    <span className="glyph">{l.glyph}</span>
  ) : l.state === 'err' ? (
    <span
      className="hstack err flex-none"
      role="img"
      aria-label={t('chat.turnFailed')}
    >
      <Icon name="x" />
    </span>
  ) : (
    <Icon name={STEP_ICON[l.kind]} />
  )
}

// A meta line's own icon; chevronRight is only the disclosure.
export const SWITCH_ICON: Record<Extract<Item, { k: 'switch' }>['e']['type'], IconName> = {
  cleared: 'refresh',
  rewound: 'undo',
  agent_stopped: 'stop',
  moved: 'server',
  branch_switch: 'refresh',
  model_switch: 'refresh',
}

// The question the chat's question card (chat/chat-composer.tsx QuestionCard) shows under the transcript: the chat pane's,
// while no approval waits. Any other block (an older one cut short, a view without the card) shows its questions.
export const QuestionShown = createContext<Ev<'question'>['id'] | undefined>(undefined)

// The agent's questions in the feed (a rule at the left, as a plan's; accent while it waits). Open, with the card below:
// one line, the card shows the questions. Else each question and, once answered, its answer under it.
export function QuestionBlock({ e, end }: { e: Ev<'question'>; end?: Ev<'answered'> }) {
  const ans = end?.answers,
    card = useContext(QuestionShown) === e.id && !end
  return (
    <div className={`decision ${end ? 'settled' : 'question'} qa-done`}>
      <div className="hrow gap-2">
        {!end ? (
          <>
            {tn('q.asked', e.questions.length)}
            {card && <span className="meta">{t('q.below')}</span>}
          </>
        ) : (
          <>
            <span className={ans ? 'ok' : 'muted'}>{ans ? '✓' : '✕'}</span>
            {t(ans ? 'q.answered' : end.by === 'agent' ? 'perm.withdrawn' : 'q.declined')}
          </>
        )}
      </div>
      {!card
        && e.questions.map((x, j) => (
          <div
            key={j}
            className="qa-row"
          >
            <span className="muted">
              {x.header && <span className="meta">{`${x.header} · `}</span>}
              {x.text}
            </span>
            {ans && <b>{`→ ${x.secret ? '••••••' : ans[j]?.join(', ')}`}</b>}
          </div>
        ))}
    </div>
  )
}

// The chat's open factory_ask (Session.asking) and how the human answers it (the act answer); last: the chat's latest
// factory_ask call, the one it is.
export const LineAsk = createContext<{
  asking?: Session['asking']
  answer?: (text: string) => unknown
  last?: string
  advised?: Foreman | null
}>({})

export function LineAskRow({ x, q }: { x: Tool; q: NonNullable<ReturnType<typeof lineAsk>> }) {
  const { asking, answer, last, advised } = useContext(LineAsk)
  const open = !x.reply && x.id === last ? asking : undefined
  const f = open?.by === 'human' ? advised : null
  return (
    <LineQuestion
      key={`${open?.id ?? ''}/${f?.note ?? ''}`} // the foreman's draft comes later
      draft={f?.note}
      advice={f ? adviceLine(f) : undefined}
      wait={open?.id}
      question={q.question}
      options={q.options}
      live={!!open && open.by !== 'line'}
      answer={open?.by === 'human' ? answer : undefined}
      sent={open?.by === 'line' && (open.led ? 'led' : 'sent')}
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
export function Row({
  at,
  dflt = false,
  head,
  title,
  className,
  line = 'tool-line',
  style,
  tool,
  children,
}: {
  at: OpenKey
  dflt?: boolean
  head: ReactNode
  title?: string
  className?: string
  line?: string // the summary's class: a step's tool line, a fold row, none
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
      <summary
        className={line || undefined}
        title={title}
      >
        {head}
      </summary>
      {children}
    </details>
  )
}

// An Agent call: one line with its step count and state; open, its steps and the report (hand-back frame dropped).
// compact, running (a closed group's row): who and what, its step now and its age.
function AgentRow({ x, running, compact }: { x: Tool; running: boolean; compact: boolean }) {
  const k = useContext(ChatKey)
  const r = x.result,
    sub = x.sub ?? [],
    last = sub.findLast((i): i is Tool => i.k === 'tool' && !!i.call)?.call
  const now = agentNow(x.step, last),
    uses = agentUses(sub.filter((i) => i.k === 'tool').length, x.step)
  const out = r ? report(r.output).trim() : '',
    dup = !r?.isError && saidBySub(sub.findLast((i) => i.k === 'text')?.e.text, out) // an error shows always
  const runs = callRuns(r, running, { bg: !!k && taskRuns(k, x.id) }),
    l = stepLook({ kind: 'agent', isError: !!r?.isError, done: !!r }, runs, false),
    no = deniedBy(r), // duckdock's check denied its start
    who = agentWho(x.call?.input),
    brief = compact && runs
  const head = (
    <>
      <span className="hstack">
        <Mark l={l} />
        <b className="flex-none">{(brief && who) || t('step.agent')}</b>
        <span className="mono trunc">
          {!brief && who && `${who} · `}
          <TicketText s={summary(x.call?.input)} />
        </span>
      </span>
      {no ? (
        <span className="meta err trunc">{t('sub.denied')}</span>
      ) : brief ? (
        <>
          <span className="meta trunc">{now}</span>
          {x.call && (
            <span className="meta">
              <Elapsed
                from={since(x.call.ts)}
                whole
              />
            </span>
          )}
        </>
      ) : (
        <span className="meta trunc">
          {tn('count.toolUses', uses)}
          {(l.state === 'run' || l.state === 'cut') && ` · ${t(l.state === 'run' ? 'ev.running' : 'chat.interrupted')}`}
          {runs && now && ` · ${now}`}
          {!compact && out && (
            <span className={quietOut(r) ? 'out' : 'err'}>{` · ${out.split('\n')[0]!.replace(/^#+\s*/, '')}`}</span>
          )}
        </span>
      )}
    </>
  )
  if (no)
    return (
      <div
        className="vstack gap-1"
        data-tool={x.id}
      >
        <div className="tool-line">{head}</div>
        <div className="err deny-why">{no}</div>
      </div>
    )
  return (
    <Row
      at={openKey(x)}
      className="tool-step"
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

// An output's first line, and how many more it has.
const headOf = (out: string) => {
  const [first, ...rest] = out.split('\n')
  return { first, more: rest.length }
}

// One step, one line: [kind icon or state] title preview … hint, and a file edit's +/- at the right. Open: its input
// in full, then its diff or output. Its step (an edit's diff) worked out once per event, the body only while open:
// a hundred closed edits would otherwise hold tens of thousands of diff lines in the page.
export function ToolRow({ x, running, compact = false }: { x: Tool; running: boolean; compact?: boolean }) {
  const open = useContext(Opens).isOpen(openKey(x), false)
  const k = useContext(ChatKey)
  const at = useContext(ChatFiles)
  const input = x.call?.input ?? x.ask?.input
  const asking = !x.call && !!x.ask && !x.decision
  const spin = callRuns(x.result, running, { asking, bg: !!k && taskRuns(k, x.id) })
  const s = useMemo(
    () => stepOf(callOf(x), x.result, x.call?.ts, compact ? undefined : spin),
    [x.call, x.ask, x.result, compact, spin],
  )
  const bad = s.isError || denied(x.decision)
  const out = x.result?.output ?? ''
  // what the closed line says of the output, read once for each result (locale: read is text)
  const { first, more, read, code } = useMemo(
    () => ({ ...headOf(out), read: x.result ? readNote(s, out, bad) : '', code: exitCode(out) }),
    [s, x.result, bad, locale()],
  )
  if (x.sub || isAgentTool(x.call?.name ?? ''))
    return (
      <AgentRow
        x={x}
        running={running}
        compact={compact}
      />
    )
  const ch = s.change
  const cmd = str((input as { command?: unknown } | null)?.command)
  const shell = s.kind === 'shell',
    live = liveOf(compact ? undefined : k, x.id, x.call?.ts, spin)
  const why = failReason(s.error, shell && x.result && s.ms !== undefined ? code : undefined)
  const decision = x.decision && ((x.ans && answeredBy(x.ans)) ?? t(`decision.${x.decision}`))
  const l = stepLook(s, spin, asking, bad)
  // a read of one file with a rendered view (an image, a pdf, html, md): open, it shows as its tab does
  const shown = s.kind === 'read' && s.done && !bad && s.files?.length === 1 && rendered(s.files[0]!) && s.files[0]
  const head = (
    <>
      <span className="hstack mono">
        <Mark l={l} />
        {/* a shell step's description is its title and has no preview: it is the part that gives way */}
        <span className={s.preview ? 'flex-none' : 'trunc'}>{s.title}</span>
        <b className="trunc">
          <TicketText s={s.preview} />
        </b>
        {denied(x.decision) && <span className="err flex-none">{decision}</span>}
        {!compact && x.ans?.by && x.ans.message && <span className="muted trunc">· {x.ans.message}</span>}
      </span>
      {live.age
        ?? (l.state === 'cut' ? (
          <span className="meta trunc">{t('chat.interrupted')}</span>
        ) : (
          !compact
          && !ch
          && !(s.act && !s.error)
          && !(s.error && !why)
          && (why || read || out) && (
            <span className={`meta trunc${why || read ? '' : ' out'}`}>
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
                  {more ? ` ${tn('count.lines', more)}` : ''}
                </>
              )}
            </span>
          )
        ))}
      {shell && x.result && (
        <RunEnd
          ms={s.ms}
          ok={!s.isError}
          code={code}
        />
      )}
      {s.on && <span className="meta trunc">{`· ${s.on}`}</span>}
      {ch && (
        <Stat
          className="meta flex-none"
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
        className="tool-step"
        title={
          [!denied(x.decision) && decision, s.ms !== undefined && timer(s.ms)].filter(Boolean).join(' · ') || undefined
        }
        head={head}
      >
        {open && decision && !denied(x.decision) && <div className="decided">{decision}</div>}
        {/* a read shown as its view: the head names the file, its input says no more */}
        {open && !ch && !(at && shown) && input !== undefined && (
          <pre className="log args">{cmd ?? (typeof input === 'string' ? input : JSON.stringify(input, null, 2))}</pre>
        )}
        {open
          && (ch ? (
            <FileDiffs ch={ch} />
          ) : at && shown ? (
            <FilePreview
              at={at}
              path={shown}
            />
          ) : (
            out && <pre className="log">{out}</pre>
          ))}
        {open && at && s.shut && (
          <ShutSites
            at={at}
            sites={s.shut}
          />
        )}
      </Row>
      {live.lines}
    </>
  )
}

// The model's reasoning: its first line, all of it open.
export const ThinkRow = ({ e }: { e: Ev<'thinking'> }) => (
  <Row
    at={rowKey(e.seq)}
    className="tool-step think"
    line="fold-row"
    head={
      <>
        <Chev />
        <span className="xs flex-none">{t('step.thinking')}</span>
        <span className="xs trunc">{thinkStep(e.text).preview}</span>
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
  const talk = useContext(Talk) // a bot's: not the word that says nothing, as talkEvents
  const blocks = liveBlocks(k, parent)
  return (talk ? blocks.filter((x) => x.kind === 'thinking' || !SILENT.startsWith(x.text.trim())) : blocks).map(
    (x, i) =>
      x.kind === 'thinking' ? (
        <div
          key={i}
          className="fold-row"
        >
          <span className="mk-run">
            <Icon name={STEP_ICON.think} />
          </span>
          <span className="xs flex-none">{t('step.thinkingLive')}</span>
          <span className="xs trunc">{x.line}</span>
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
export function ShellRow({ i }: { i: Extract<Item, { k: 'shell' }> }) {
  const end = i.end,
    bad = !!end && end.exitCode !== 0
  const { out, first, more } = useMemo(() => {
    const out = end?.output.trimEnd() ?? ''
    return { out, ...headOf(out) }
  }, [end])
  const live = liveOf(useContext(ChatKey), i.e.id, i.e.ts, !end)
  const head = (
    <>
      <span className="hstack mono">
        <Mark l={stepLook({ kind: 'shell', isError: bad, done: !!end }, !end, false)} />
        <span className="flex-none">{t('step.shell')}</span>
        <b className="trunc">{i.e.command}</b>
      </span>
      {live.age ?? (
        <span className="meta trunc">
          {first || t('panel.noOutput')}
          {more ? ` ${tn('count.lines', more)}` : ''}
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
  return more ? (
    <Row
      at={openKey(i)}
      className="tool-step"
      head={head}
    >
      <pre className="log">
        {end!.cut && `… ${t('shell.cut')}\n`}
        {out}
      </pre>
    </Row>
  ) : (
    <>
      <div className="tool-line">{head}</div>
      {live.lines}
    </>
  )
}

// The other chat of a handoff: its title (the id once it is gone), agent and how to open it.
export type Link = (id: string) => { title: string; agent?: AgentId; status?: SessionStatus; open?: () => void }

export const LinkRow = ({ text, open }: { text: string; open?: () => void }) => (
  <div className="trans-line">
    <span className="hstack">
      <Icon name="forward" />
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
    </span>
  </div>
)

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

// How an event's part not shown opens (main.tsx: session.dump, then the host's pager in a terminal tab).
export const OpenEvent = createContext<((seq: number) => void) | undefined>(undefined)

// open: in the host's pager, a terminal tab (none on a paired device: only that the part is not shown).
export const Omitted = ({ evs, open }: { evs: SessionEvent[]; open?: (seq: number) => void }) =>
  evs.map((e) =>
    open ? (
      <button
        key={e.seq}
        className="link omitted"
        onClick={() => open(e.seq)}
      >
        {t('ev.omitted', { what: e.omitted! })}
      </button>
    ) : (
      <span
        key={e.seq}
        className="muted omitted"
      >
        {t('ev.notShown', { what: e.omitted! })}
      </span>
    ),
  )

// A plan in the stream, two lines (planHead), its rule coloured by state: plan (awaiting an answer, handed here or run)
// or denied. from: where it came from; run: who runs it; say: the refusal's comment. cancel:
// the new-chat form's ×, it cancels the hand-off.
export function PlanBlock({
  at,
  denied,
  dflt,
  plan,
  ans,
  from,
  run: runs,
  say,
  tools,
  cancel,
}: {
  at: OpenKey
  denied?: boolean
  dflt?: boolean
  plan: string
  ans?: Parameters<typeof planHead>[1]
  from?: ReactNode
  run?: ReactNode
  say?: string
  tools?: ReactNode
  cancel?: () => void
}) {
  const h = planHead(plan, ans)
  return (
    <div className={`decision ${denied ? 'denied' : 'plan'}`}>
      <Row
        at={at}
        dflt={dflt}
        line=""
        head={
          <>
            <Chev />
            <div className="plan-head">
              <div className="hstack">
                <b>{h.title}</b>
                {h.outcome && (
                  <span className={`flex-none ${h.outcome.role}`}>{`${h.outcome.glyph} ${h.outcome.text}`}</span>
                )}
              </div>
              {(from || h.name || runs) && (
                <div className="dots">
                  {from && <span>{from}</span>}
                  {h.name && <span>{h.name}</span>}
                  {runs}
                </div>
              )}
              {say && <div>{`«${say}»`}</div>}
            </div>
            {cancel && (
              <IconButton
                icon="x"
                label={t('ap.handoffCancel')}
                onClick={(ev) => (ev.preventDefault(), cancel())}
              />
            )}
          </>
        }
      >
        <Markdown text={h.body} />
        {tools}
      </Row>
    </div>
  )
}

// Optimistic user bubble shown while attachments upload and hostd accepts session.send / session.create.
export function PendingBubble({ p }: { p: PendingSend }) {
  const pct = sendPct(p)
  return (
    <div
      className="user-wrap msg-in"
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
        <div className="user-msg sending">
          <TicketText s={p.text} />
          <span
            className={`send-prog${pct === null ? ' indet' : ''}`}
            aria-hidden
          >
            <i style={pct !== null ? { width: `${Math.max(4, pct)}%` } : undefined} />
          </span>
        </div>
      )}
      <div className="meta hstack">
        <span
          className="dot hollow"
          aria-hidden
        />
        <span>{t(pct !== null ? 'chat.uploading' : 'chat.sending')}</span>
        {pct !== null && <span className="ink">{pct}%</span>}
      </div>
    </div>
  )
}
