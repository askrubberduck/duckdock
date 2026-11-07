/** @jsxImportSource react */
// The chat feed: events grouped into turns (user bubble, one agent head, tool rows, footer), runs of
// ≥3 tool calls folded, a live timer under the running turn, and a jump-to-latest button.
import {
  createContext,
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { useCleared } from '../client/cleared.ts'
import {
  CRITERION_LOOK,
  DISPUTE_GLYPH,
  FACTORY_LOOK,
  fmtTime,
  fullTime,
  type Role,
  spent,
  turnFoot,
} from '../client/look.ts'
import {
  agentNow,
  agentUses,
  agentWho,
  exitCode,
  lastTodos,
  liveLines,
  nowStep,
  omittedOf,
  runEnd,
  type StepKind,
  stepOf,
  thinkStep,
  TODO_GLYPH,
  todoCount,
  todoIds,
  withWho,
} from '../client/steps.ts'
import {
  fmtDuration,
  hasOlder as olderOf,
  isAgentTool,
  loadOlder as loadOlderOf,
  outputOf,
  pinned,
  received,
  report,
  see,
  state,
  summary,
  type Key,
} from '../client/store.ts'
import {
  approvalQuestion,
  askChanges,
  askNetwork,
  askWhat,
  type Change,
  changeAt,
  disputeCallOf,
  factoryOf,
  isSendCall,
  lineAskOf,
  lineCall,
  lineReplyOf,
  type PlanAct,
  planHead,
  planOf,
  readLines,
  ticketEditOf,
  toolLabel,
  verdictCallOf,
} from '../client/tools.ts'
import { t, tn, usd } from '../i18n/index.ts'
import {
  type AgentKind,
  type ApprovalDecision,
  type AskOption,
  type FactoryState,
  type Review,
  type ReviewRound,
  type Session,
  type SessionEvent,
  type SessionStatus,
  type TodoItem,
} from '../protocol.ts'
import { type LoadImage, Thumbs } from './attach.tsx'
import { imeKey } from './keys.ts'
import { Markdown } from './markdown.tsx'
import { prefs } from './settings.tsx'
import { copy, isRemote } from './tauri.ts'
import { Icon, type IconName } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'
import { IconButton, Stat } from './ui/ui.tsx'

type Ev<T extends SessionEvent['type']> = Extract<SessionEvent, { type: T }>
// A tool_call, its tool_result and its approval share an id (claude: approval id = toolUseID); codex
// approvals have their own id and stay a row of their own.
// sub: an Agent call's subagent steps (events whose parent is its id); step: its latest progress event. reply: a
// factory_ask's answer, the line's next message to the builder (lineReplyOf), shown on its card, not as a bubble.
export interface Tool {
  k: 'tool'
  seq: number
  id: string
  call?: Ev<'tool_call'>
  result?: Ev<'tool_result'>
  ask?: Ev<'approval_request'>
  decision?: ApprovalDecision
  sub?: Item[]
  step?: Ev<'progress'>
  reply?: ReturnType<typeof lineReplyOf>
}
export type Item =
  | { k: 'user'; seq: number; e: Ev<'user'>; steer: boolean; from?: Ev<'message'> } // from: a relay's message, its words
  | { k: 'text'; seq: number; e: Ev<'assistant_text'> }
  | { k: 'think'; seq: number; e: Ev<'thinking'> }
  | { k: 'error'; seq: number; e: Ev<'error'> }
  | { k: 'handoff'; seq: number; e: Ev<'handoff'> | Ev<'forked'> }
  | {
      k: 'switch'
      seq: number
      e: Ev<'branch_switch'> | Ev<'moved'> | Ev<'agent_stopped'> | Ev<'cleared'> | Ev<'rewound'>
    }
  | { k: 'done'; seq: number; e: Ev<'tool_result'>; call: Ev<'tool_call'> } // a background agent's or command's end
  | { k: 'shell'; seq: number; e: Ev<'shell'>; end?: Ev<'shell_end'> } // session.shell, with its end once it came
  | { k: 'msg'; seq: number; e: Ev<'message'> | Ev<'message_sent'>; end?: Ev<'message_resolved'> } // another chat's message, with its resolution once it came
  | { k: 'q'; seq: number; e: Ev<'question'>; end?: Ev<'answered'> } // the agent's questions, with their answers once they came
  | { k: 'todos'; seq: number; e: Ev<'todos'>; fold: boolean } // fold: not the last list (steps.ts lastTodos), one row
  | { k: 'review'; seq: number; e: Ev<'review'> } // the chat's review card: only its latest event, where it stands
  | Tool
export interface Group {
  k: 'group'
  seq: number
  items: Item[]
  tools: number
  msgs: number
  failed: number
  names: string[]
  add: number
  del: number
}
export interface Turn {
  seq: number
  n?: number
  start: number
  last: number
  started: boolean
  end?: Ev<'turn_end'>
  cut?: boolean
  items: Item[]
}

// A turn runs turn_start..turn_end; a user message right before turn_start opens it, one inside it is
// steering. Events outside any turn_start (imports) make a turn of their own without a footer. A turn_start
// while a started turn lacks its turn_end (adapter exit, hostd restart) cuts that turn; its trailing user
// messages open the new one. Tool and approval ids are per turn (codex reuses rpc ids per process). A subagent's
// steps go under its Agent call; an approval for one of them stays a row of its own, so it is never folded away.
export function groupTurns(events: SessionEvent[]): Turn[] {
  const turns: Turn[] = []
  const tools = new Map<string, Tool>()
  const inner = new Set<string>()
  const calls = new Map<string, Ev<'tool_call'>>() // every turn's calls: a background Agent or Bash ends later, maybe turns later
  const shells = new Map<string, Extract<Item, { k: 'shell' }>>() // by id: an end may come turns later
  const msgs = new Map<string, Extract<Item, { k: 'msg' }>>() // as shells
  const qs = new Map<string, Extract<Item, { k: 'q' }>>() // as shells
  // A subagent outlives the turn that started it (a background one, a codex child): its steps go under its call by
  // these, kept across turns, and never open a turn. rows: Agent calls; subs: the calls made inside them.
  const rows = new Map<string, Tool>(),
    subs = new Map<string, Tool>()
  const todo = todoIds(events),
    last = lastTodos(events) // calls a todos event shows instead
  const card = events.findLast((e) => e.type === 'review')
  let cur: Turn | undefined, asked: Tool | undefined // asked: the latest factory_ask, till its answer came
  const open = (e: SessionEvent) => {
    cur = { seq: e.seq, start: e.ts, last: e.ts, started: false, items: [] }
    turns.push(cur)
    tools.clear()
    return cur
  }
  const tool = (list: Item[], id: string, seq: number, k = id) => {
    let x = tools.get(k)
    if (!x) (tools.set(k, (x = { k: 'tool', seq, id })), list.push(x))
    return x
  }
  for (const e of events) {
    if (e.type === 'status') continue
    if ((e.type === 'tool_call' || e.type === 'tool_result') && todo.has(e.id)) continue
    const row = 'parent' in e && e.parent ? rows.get(e.parent) : undefined
    if (row) {
      const list = (row.sub ??= [])
      if (e.type === 'progress') row.step = e
      else if (e.type === 'assistant_text') list.push({ k: 'text', seq: e.seq, e })
      else if (e.type === 'thinking') list.push({ k: 'think', seq: e.seq, e })
      else if (e.type === 'tool_call') {
        const x: Tool = { k: 'tool', seq: e.seq, id: e.id, call: e }
        ;(list.push(x), subs.set(e.id, x), inner.add(e.id))
        if (isAgentTool(e.name)) rows.set(e.id, x)
      } else if (e.type === 'tool_result') {
        const x = subs.get(e.id)
        if (x) x.result = e
        else list.push({ k: 'tool', seq: e.seq, id: e.id, result: e })
      }
      if (cur && !cur.end) cur.last = e.ts
      continue
    }
    if (e.type === 'progress') continue // its call is not loaded
    if (e.type === 'shell_end') {
      const x = shells.get(e.id)
      if (x) x.end = e
      continue
    }
    if (e.type === 'message_resolved') {
      const x = msgs.get(e.id)
      if (x) x.end = e
      continue
    }
    if (e.type === 'answered') {
      const x = qs.get(e.id)
      if (x) x.end = e
      continue
    }
    const reply = asked && e.type === 'user' ? lineReplyOf(e.text) : undefined
    if (reply) {
      ;((asked!.reply = reply), (asked = undefined))
      continue
    }
    const live = cur && !cur.end
    if (e.type === 'turn_start') {
      if (live && !cur!.started && cur!.items.every((i) => i.k === 'user'))
        Object.assign(cur!, { started: true, n: e.turn, start: e.ts })
      else {
        const dead = live && cur!.started ? cur! : undefined
        const tail = dead ? dead.items.splice(dead.items.findLastIndex((i) => i.k !== 'user') + 1) : []
        if (dead) dead.cut = true
        Object.assign(open(e), { started: true, n: e.turn }).items.push(...tail.map((i) => ({ ...i, steer: false })))
      }
    } else if (e.type === 'user') {
      const m = e.relay ? msgs.get(e.relay)?.e : undefined
      ;(live && cur!.started ? cur! : open(e)).items.push({
        k: 'user',
        seq: e.seq,
        e,
        steer: !!(live && cur!.started),
        ...(m?.type === 'message' && { from: m }),
      })
    } else {
      const c = live ? cur! : open(e)
      const up = 'parent' in e && e.parent ? tools.get(e.parent) : undefined
      const list = up ? (up.sub ??= []) : c.items
      const ask = (id: string) => tool(c.items, id, e.seq, inner.has(id) ? `ask:${id}` : id)
      if (up && e.type === 'tool_call') inner.add(e.id)
      if (e.type === 'turn_end') c.end = e
      else if (e.type === 'assistant_text') list.push({ k: 'text', seq: e.seq, e })
      else if (e.type === 'thinking') list.push({ k: 'think', seq: e.seq, e })
      else if (e.type === 'error') c.items.push({ k: 'error', seq: e.seq, e })
      else if (e.type === 'handoff' || e.type === 'forked') c.items.push({ k: 'handoff', seq: e.seq, e })
      else if (
        e.type === 'branch_switch'
        || e.type === 'moved'
        || e.type === 'agent_stopped'
        || e.type === 'cleared'
        || e.type === 'rewound'
      )
        c.items.push({ k: 'switch', seq: e.seq, e })
      else if (e.type === 'shell') {
        const x = { k: 'shell' as const, seq: e.seq, e }
        shells.set(e.id, x)
        c.items.push(x)
      } else if (e.type === 'question') {
        const x = { k: 'q' as const, seq: e.seq, e }
        qs.set(e.id, x)
        c.items.push(x)
      } else if (e.type === 'todos') c.items.push({ k: 'todos', seq: e.seq, e, fold: e !== last })
      else if (e.type === 'review') {
        if (e === card) c.items.push({ k: 'review', seq: e.seq, e })
      } else if (e.type === 'message' || e.type === 'message_sent') {
        const x = { k: 'msg' as const, seq: e.seq, e }
        msgs.set(e.id, x)
        c.items.push(x)
      } else if (e.type === 'tool_call') {
        const x = tool(list, e.id, e.seq)
        x.call = e
        calls.set(e.id, e)
        if (isAgentTool(e.name)) rows.set(e.id, x)
      } else if (e.type === 'tool_result') {
        const a = calls.get(e.id),
          x = tools.get(e.id)
        if (a && (!x || x.result)) c.items.push({ k: 'done', seq: e.seq, e, call: a }) // after its placeholder result
        else {
          const y = tool(list, e.id, e.seq)
          y.result = e
          if (!e.isError && y.call && lineAskOf(y.call.name, y.call.input)) asked = y // a refused ask (one open already) asks nothing
        }
      } else if (e.type === 'approval_request') ask(e.id).ask = e
      else if (e.type === 'approval_resolved' && inner.has(e.id)) {
        // answered: the row goes, the decision joins the step
        const a = tools.get(`ask:${e.id}`),
          x = tools.get(e.id) ?? subs.get(e.id)
        if (a) (c.items.splice(c.items.indexOf(a), 1), tools.delete(`ask:${e.id}`))
        if (x) Object.assign(x, { ask: a?.ask ?? x.ask, decision: e.decision })
      } else if (e.type === 'approval_resolved') ask(e.id).decision = e.decision
    }
    cur!.last = e.ts
  }
  return turns
}

// Always shown: user messages, errors, a pending approval, the turn's last text and, while it runs, its
// last tool. What lies between folds into a group once it holds ≥3 tools.
// A tool or ! shell of an unfinished turn still running (not one waiting for approval).
export const runningTool = (turn?: Turn) =>
  !!turn
  && !turn.end
  && turn.items.some((i) => (i.k === 'tool' && !i.result && !(i.ask && !i.decision)) || (i.k === 'shell' && !i.end))

const planItem = (i: Item) =>
  i.k === 'tool' ? planOf(i.ask ?? (i.call && { tool: i.call.name, input: i.call.input })) : undefined
const lineAsk = (i: Item) =>
  i.k === 'tool' && i.call && !i.result?.isError ? lineAskOf(i.call.name, i.call.input) : undefined
// An inspector's verdict or a builder's dispute, as the Factory shows them (a refused call: its tool row).
const verdictCall = (i: Item) =>
  i.k === 'tool' && i.call && !i.result?.isError ? verdictCallOf(i.call.name, i.call.input) : undefined
const disputeCall = (i: Item) =>
  i.k === 'tool' && i.call && !i.result?.isError ? disputeCallOf(i.call.name, i.call.input) : undefined

// When an item happened: a group's first item, a tool row's earliest event (its approval may precede its call).
const tsOf = (i: Item | Group): number =>
  i.k === 'group'
    ? tsOf(i.items[0]!)
    : i.k === 'tool'
      ? Math.min(...[i.call, i.ask, i.result].flatMap((e) => (e ? [e.ts] : [])))
      : i.e.ts
// Where a turn's lane cards begin: its earliest item, as the user message that opens it precedes its turn_start.
const fromOf = (turn: Turn) => Math.min(turn.start, ...turn.items.map(tsOf))
// cuts: when lane cards came; a fold never spans one, so the card keeps its place among the tools.
export function collapse(turn: Turn, cuts: number[] = []): (Item | Group)[] {
  const lastText = turn.items.findLast((i) => i.k === 'text')
  const lastTool = turn.end ? undefined : turn.items.findLast((i) => i.k === 'tool')
  const keep = (i: Item) =>
    i.k === 'user'
    || i.k === 'shell'
    || i.k === 'msg'
    || i.k === 'q'
    || i.k === 'done'
    || i.k === 'error'
    || i.k === 'handoff'
    || i.k === 'switch'
    || i.k === 'todos'
    || i.k === 'review'
    || i === lastText
    || i === lastTool
    || !!planItem(i)
    || !!lineAsk(i)
    || !!verdictCall(i)
    || !!disputeCall(i)
    || (i.k === 'tool' && !!i.ask && !i.decision && !turn.end)
  const out: (Item | Group)[] = []
  let run: Item[] = []
  const flush = () => {
    const tools = run.filter((i): i is Tool => i.k === 'tool')
    if (tools.length < 3) out.push(...run)
    else
      out.push({
        k: 'group',
        seq: run[0]!.seq,
        items: run,
        tools: tools.length,
        msgs: run.filter((i) => i.k === 'text').length,
        failed: tools.filter((x) => x.result?.isError).length,
        names: [...new Set(tools.map((x) => toolLabel(toolName(x))))],
        ...tools.reduce(
          (n, x) => {
            const c = stepOf(callOf(x), x.result).change
            return { add: n.add + (c?.add ?? 0), del: n.del + (c?.del ?? 0) }
          },
          { add: 0, del: 0 },
        ),
      })
    run = []
  }
  for (const i of turn.items) {
    if (run.length && cuts.some((c) => c >= tsOf(run.at(-1)!) && c < tsOf(i))) flush()
    keep(i) ? (flush(), out.push(i)) : run.push(i)
  }
  flush()
  return out
}

const toolName = (x: Tool) => x.call?.name ?? x.ask?.tool ?? '?'
// The call as stepOf takes it: an approval's tool and input before the call comes.
const callOf = (x: Tool) => x.call ?? { name: toolName(x), input: x.ask?.input }
export const duration = (turn: Turn) => (turn.end?.ts ?? turn.last) - turn.start

// 0:07, 12:03, 1:02:03
export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const mm = Math.floor(s / 60) % 60,
    ss = String(s % 60).padStart(2, '0')
  return s < 3600 ? `${mm}:${ss}` : `${Math.floor(s / 3600)}:${String(mm).padStart(2, '0')}:${ss}`
}

function Elapsed({ from, fmt = clock }: { from: number; fmt?: (ms: number) => string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(i)
  }, [])
  return <span className="clock">{fmt(now - from)}</span>
}
// hostd's clock may be ahead of ours: a start never counts as later than now
const since = (ts: number) => Math.min(Date.now(), ts)

// The open chat (its live command output, store.ts outputOf).
const ChatKey = createContext<Key | undefined>(undefined)
const LIVE = 10 // a running command's last output lines shown under its row
// A running command's row's right side and the lines under it: its age, then as its output comes, its last lines.
function liveOf(k: Key | undefined, id: string, from: number | undefined, on: boolean) {
  const tail = on && k ? outputOf(k, id) : undefined
  return {
    age:
      on && from !== undefined ? (
        <span className="hint run-age">
          <Elapsed
            from={since(from)}
            fmt={fmtDuration}
          />
        </span>
      ) : null,
    lines: tail ? <pre className="log live">{liveLines(tail, LIVE).join('\n')}</pre> : null,
  }
}
const RunEnd = ({ ms, ok, code }: { ms?: number; ok: boolean; code?: number | null }) =>
  ms === undefined ? null : <span className={`run-end${ok ? ' ok' : ' err'}`}>{runEnd(ms, ok, code)}</span>

const CopyBtn = ({ text }: { text: string }) => (
  <IconButton
    icon="copy"
    className="copy reveal"
    label={t('chat.copy')}
    onClick={() => copy(text)}
  />
)

const ICON: Record<StepKind, IconName> = {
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

// A meta line's own icon; chevronRight is only the disclosure.
const SWITCH_ICON: Record<Extract<Item, { k: 'switch' }>['e']['type'], IconName> = {
  cleared: 'refresh',
  rewound: 'undo',
  agent_stopped: 'stop',
  moved: 'server',
  branch_switch: 'refresh',
}

type Ask = Ev<'approval_request'>

export const DiffLines = ({ ch }: { ch: Change }) => {
  const w = String(Math.max(0, ...ch.lines.map((l) => l.n))).length
  return (
    <pre className="log diff">
      {ch.lines.map((l, i) => (
        <div
          key={i}
          className={l.k === '+' ? 'add' : l.k === '-' ? 'del' : undefined}
        >
          {l.n ? String(l.n).padStart(w) : ' '.repeat(w)} {l.k} {l.s}
        </div>
      ))}
      {ch.capped && <div className="faint">… {t('tool.capped')}</div>}
    </pre>
  )
}

// A step's change: several files each under its path:line, one file as its lines.
export const FileDiffs = ({ ch }: { ch: Change }) =>
  ch.files ? (
    <>
      {ch.files.map((f, i) => (
        <Fragment key={i}>
          <div className="ask-path mono small">{changeAt(f)}</div>
          <DiffLines ch={f} />
        </Fragment>
      ))}
    </>
  ) : (
    <DiffLines ch={ch} />
  )

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

// What an approval would do, in full: its file changes as diffs, a command wrapped, anything else as its input; then
// the agent's reason and a wider grant.
function AskPreview({ ask }: { ask: Ask }) {
  const o = (ask.input && typeof ask.input === 'object' ? ask.input : {}) as Record<string, unknown>
  const chs = askChanges(ask.tool, ask.input),
    what = askWhat(ask.input),
    ed = ticketEditOf(ask)
  if (ed)
    return (
      // a ticket_edit: its title before and after, its description's diff
      <>
        {ed.title !== undefined && <div className="small">{t('ap.ticketTitle', { was: ed.was, now: ed.title })}</div>}
        {ed.body && (
          <>
            <div className="ask-path mono small">{`${ed.body.path} · +${ed.body.add} −${ed.body.del}`}</div>
            <DiffLines ch={ed.body} />
            {ed.folded > 0 && <div className="dim small">{tn('ap.ticketFolded', ed.folded)}</div>}
          </>
        )}
        {ed.title === undefined && !ed.body && (
          <div className="ask-grant small">{t('ap.ticketSame', { key: ed.key })}</div>
        )}
      </>
    )
  return (
    <>
      {chs.length ? (
        chs.map((ch, i) => (
          <Fragment key={i}>
            {ch.path && <div className="ask-path mono small">{ch.path}</div>}
            {ch.lines.length ? <DiffLines ch={ch} /> : <div className="ask-grant small">{t('ap.noDiff')}</div>}
          </Fragment>
        ))
      ) : (
        <pre className="log ask-what">{what}</pre>
      )}
      {str(o.cwd) && !chs.length && <div className="dim small mono">{t('ap.cwd', { dir: str(o.cwd)! })}</div>}
      {str(o.reason) && <div className="dim small">{str(o.reason)}</div>}
      {str(o.grantRoot) && <div className="ask-grant small">{t('ap.grantRoot', { dir: str(o.grantRoot)! })}</div>}
      {askNetwork(ask.input) && (
        <div className="ask-grant small">{t('ap.network', { url: askNetwork(ask.input)! })}</div>
      )}
      {!!ask.hidden && <div className="ask-grant small">{tn('ap.hidden', ask.hidden)}</div>}
    </>
  )
}

// The chat's host is disconnected: an answer could not reach it (main.tsx says so above the chat).
export const HostDown = createContext(false)
function AskButtons({ ask, approve, keys }: { ask: Ask; approve: Approve; keys?: boolean }) {
  const off = useContext(HostDown)
  return (
    <div className="actions">
      <button
        className="primary sm"
        disabled={off}
        onClick={() => approve('allow', ask.id)}
      >
        {t('ev.allowBtn')}
        {keys && <kbd>y</kbd>}
      </button>
      <button
        className="sm"
        disabled={off}
        onClick={() => approve('deny', ask.id)}
      >
        {t('ev.denyBtn')}
        {keys && <kbd>n</kbd>}
      </button>
      {ask.always && (
        <button
          className="ghost sm"
          disabled={off}
          title={t('ap.alwaysTip')}
          onClick={() => approve('always', ask.id, ask.always)}
        >
          {t('ap.alwaysScope', { scope: ask.always })}
          {keys && <kbd>a</kbd>}
        </button>
      )}
      {ask.always && (
        <button
          className="ghost sm"
          disabled={off}
          title={t('ap.neverTip')}
          onClick={() => approve('never', ask.id)}
        >
          {t('ev.neverBtn')}
          {keys && <kbd>⇧N</kbd>}
        </button>
      )}
    </div>
  )
}

// The strip's answers to a plan: each sends the composer's text with it; Hand off picks a new chat or workspace.
function PlanButtons({ plan }: { plan: (a: PlanAct) => void }) {
  const off = useContext(HostDown)
  return (
    <div className="actions">
      <button
        className="primary sm"
        disabled={off}
        onClick={() => plan('approve')}
      >
        {t('ap.approve')}
        <kbd>y</kbd>
      </button>
      <button
        className="sm"
        disabled={off}
        onClick={() => plan('deny')}
      >
        {t('ap.deny')}
        <kbd>n</kbd>
      </button>
      {!isRemote && (
        <MenuButton
          className="ghost sm"
          disabled={off}
          items={() => (['toChat', 'toWorkspace'] as const).map((a) => ({ label: t(`ap.${a}`), act: () => plan(a) }))}
        >
          {t('ap.handoff')}
          <Icon
            name="chevronDown"
            size={12}
          />
        </MenuButton>
      )}
    </div>
  )
}

// The one card of a fact that asks the human or tells of an agent's act, in the chat and on the Factory's screens alike
// (DD-55): an approval, a question, a dispute, a document or decision to accept. Accent while it waits for the human,
// muted (done) once closed or when it only reports. head: its title line, aside beside it; foot: its actions (each
// screen's own), hint after them; label: its region's name (default head).
export function AskCard({
  head,
  aside,
  done,
  className,
  label,
  foot,
  hint,
  children,
}: {
  head: ReactNode
  aside?: ReactNode
  done?: boolean
  className?: string
  label?: string
  foot?: ReactNode
  hint?: ReactNode
  children?: ReactNode
}) {
  return (
    <div
      className={['ask', className, done && 'done'].filter(Boolean).join(' ')}
      role="region"
      aria-label={label ?? (typeof head === 'string' ? head : undefined)}
    >
      <div className="ask-q">
        <span className="grow">{head}</span>
        {aside}
      </div>
      {children}
      {(foot || hint) && (
        <div className="ask-foot">
          {foot}
          {hint && <span className="dim small">{hint}</span>}
        </div>
      )}
    </div>
  )
}

// A line agent's document for the human to accept (delivered) or see (a role's report), in the chat's lane, on Needs
// you and on the ticket page alike: its head (each screen's: the title, or why it waits), the document (untrusted:
// shown as markdown, never run), the screen's actions. doc: none yet, the head alone.
export const DocCard = ({ head, doc, foot }: { head: ReactNode; doc?: string | null; foot?: ReactNode }) => (
  <AskCard
    head={head}
    foot={foot}
    className="fac-doc-card"
  >
    {doc && (
      <div>
        <span className="fac-untrusted">{t('factory.doc')}</span>
        <div className="fac-doc">
          <Markdown text={doc} />
        </div>
      </div>
    )}
  </AskCard>
)

// One of several pending approvals in the transcript; the latest one is the strip above the composer.
function Approval({ x, approve }: { x: Tool; approve: Approve }) {
  return (
    <AskCard
      head={approvalQuestion(x.ask!.tool)}
      foot={
        <AskButtons
          ask={x.ask!}
          approve={approve}
        />
      }
    >
      <AskPreview ask={x.ask!} />
    </AskCard>
  )
}

// The open chat's latest pending approval, above its composer wherever the transcript is scrolled. waiting: other
// chats that wait for one, and how to go to the next. plan: a plan's answers (the plan is in the transcript).
export function ApprovalStrip({
  ask,
  approve,
  plan,
  waiting,
}: {
  ask: Ask
  approve: Approve
  plan?: (a: PlanAct) => void
  waiting?: { n: number; jump: () => void }
}) {
  const isPlan = plan && planOf(ask) !== undefined
  return (
    <AskCard
      className="strip"
      head={approvalQuestion(ask.tool)}
      aside={
        waiting && (
          <button
            className="link small"
            onClick={waiting.jump}
          >
            {tn('ap.waiting', waiting.n)}
          </button>
        )
      }
      foot={
        isPlan ? (
          <PlanButtons plan={plan} />
        ) : (
          <AskButtons
            ask={ask}
            approve={approve}
            keys
          />
        )
      }
      hint={t(isPlan ? 'ap.planHint' : 'ap.keysHint')}
    >
      {!isPlan && <AskPreview ask={ask} />}
    </AskCard>
  )
}

// An item's state as its badge: look.ts FACTORY_LOOK's glyph and role, factory.state's word.
const roleClass = (r: Role) => (r.startsWith('gh-') ? `gh-label ${r}` : r === 'dim' ? '' : r)
export const StatePip = ({ state }: { state: FactoryState }) => (
  <span
    className={`badge fac-state ${roleClass(FACTORY_LOOK[state].role)}`}
    data-state={state}
  >
    {FACTORY_LOOK[state].glyph} {t(`factory.state.${state}`)}
  </span>
)
// What an item spent (look.ts spent).
export const Spent = ({ turns, cost }: { turns: number; cost: number }) => (
  <span className="spent">{spent(turns, cost)}</span>
)

// An inspection's verdict: its score, who inspected, each criterion (its text when known) with its evidence, and the
// notes (the inspector's text, untrusted: shown, never run). In the inspector's chat (its factory_verdict) and on the
// Factory's card and Needs you alike; open: unfolded.
export function Verdict({
  criteria,
  notes,
  by,
  open,
}: {
  criteria: { id: string; text?: string; pass: boolean; evidence: string }[]
  notes: string
  by?: string
  open?: boolean
}) {
  const k = criteria.filter((c) => c.pass).length,
    pass = k === criteria.length,
    mark = CRITERION_LOOK[pass ? 'pass' : 'fail']
  return (
    <details
      className="fac-verdict"
      data-verdict={`${k}/${criteria.length}`}
      data-pass={pass}
      open={open}
    >
      <summary>
        <b className={mark.role}>{mark.glyph}</b> {t('factory.verdict', { k, n: criteria.length })}
        {by && <span className="dim"> · {t('factory.inspectedBy', { who: by })}</span>}
      </summary>
      <ul>
        {criteria.map((c) => {
          const m = CRITERION_LOOK[c.pass ? 'pass' : 'fail']
          return (
            <li
              key={c.id}
              data-pass={c.pass}
            >
              <b className={m.role}>{m.glyph}</b> {c.text ?? c.id}
              {c.evidence && <pre>{c.evidence}</pre>}
            </li>
          )
        })}
      </ul>
      {notes.trim() && <pre>{notes}</pre>}
    </details>
  )
}

// A builder's dispute of a criterion: which (its text when known), its why and the inspector's evidence (agents'
// text, untrusted). In the builder's chat (its factory_dispute) and in Needs you, where foot is the human's keep or drop;
// live: it waits for the human.
export function Dispute({
  criterion,
  text,
  why,
  evidence,
  live,
  foot,
}: {
  criterion: string
  text?: string
  why: string
  evidence?: string
  live?: boolean
  foot?: ReactNode
}) {
  return (
    <AskCard
      className="fac-dispute"
      done={!live}
      label={t('factory.disputes', { id: criterion })}
      foot={foot}
      head={`${DISPUTE_GLYPH} ${text === undefined ? t('factory.disputes', { id: criterion }) : t('factory.dispute', { id: criterion, text })}`}
    >
      <div>
        <span className="fac-untrusted">{t('factory.why')}</span>
        <pre>{why}</pre>
      </div>
      {evidence !== undefined && (
        <div>
          <span className="fac-untrusted">{t('factory.evidence')}</span>
          <pre>{evidence}</pre>
        </div>
      )}
    </AskCard>
  )
}

// The open chat's pending question, above its composer as an approval's strip: one question at a time under its
// header steps, its options as rows (a radio, or a checkbox when multi) and, when custom, a typed answer (masked when
// secret) that stands in for a single pick. 1–9 picks, Enter goes on (the last sends them all), Esc declines.
export function QuestionCard({ q, answer }: { q: Ev<'question'>; answer: (answers: string[][] | null) => void }) {
  const off = useContext(HostDown)
  const [i, setI] = useState(0)
  // a step's change unmounts the focused option: its first option takes the focus so the keys go on (not on mount: the
  // composer keeps it)
  const card = useRef<HTMLDivElement>(null),
    shown = useRef(i)
  useEffect(() => {
    if (shown.current !== i) card.current?.querySelector<HTMLElement>('button.q-opt, .q-other input')?.focus()
    shown.current = i
  }, [i])
  const [picked, setPicked] = useState<number[][]>(() => q.questions.map(() => []))
  const [typed, setTyped] = useState<string[]>(() => q.questions.map(() => ''))
  const set = <T,>(xs: T[], j: number, v: T) => xs.map((x, k) => (k === j ? v : x))
  const own = (j: number) => typed[j]!.trim()
  const answers = q.questions.map((x, j) => {
    const ticks = picked[j]!.map((k) => x.options[k]!.label)
    return x.multi ? [...ticks, ...(own(j) ? [own(j)] : [])] : own(j) ? [own(j)] : ticks
  })
  const x = q.questions[i]!,
    last = i === q.questions.length - 1,
    ready = answers[i]!.length > 0
  const pick = (k: number) => {
    if (off || k >= x.options.length) return
    const p = picked[i]!
    setPicked(set(picked, i, x.multi ? (p.includes(k) ? p.filter((y) => y !== k) : [...p, k]) : [k]))
    if (!x.multi) setTyped(set(typed, i, ''))
  }
  // the last step sends only when every question has an answer (the steps let it be reached first), else goes to the gap
  const gap = answers.findIndex((a) => !a.length)
  const next = () => (!ready || off ? undefined : !last ? setI(i + 1) : gap < 0 ? answer(answers) : setI(gap))
  const onKey = (e: KeyboardEvent) => {
    if (imeKey(e.nativeEvent)) return // Enter/Escape confirm or cancel the IME
    const field = (e.target as HTMLElement).tagName === 'INPUT'
    if (e.key === 'Escape') return (e.preventDefault(), answer(null))
    if (e.key === 'Enter' && (field || (e.target as HTMLElement).classList.contains('q-opt')))
      return (e.preventDefault(), next())
    if (!field && /^[1-9]$/.test(e.key)) (e.preventDefault(), pick(+e.key - 1))
  }
  return (
    <div
      ref={card}
      className="ask strip q-card"
      role="region"
      aria-label={x.text}
      onKeyDown={onKey}
    >
      <div className="ask-q">
        <span className="grow">{tn('q.asked', q.questions.length)}</span>
        {q.questions.length > 1 && (
          <span className="q-steps">
            {q.questions.map((y, j) => (
              <button
                key={j}
                className={`q-step${answers[j]!.length ? ' done' : ''}`}
                aria-current={j === i ? 'step' : undefined}
                onClick={() => setI(j)}
              >
                {answers[j]!.length > 0 && j !== i && (
                  <Icon
                    name="check"
                    size={10}
                  />
                )}
                {y.header || j + 1}
              </button>
            ))}
          </span>
        )}
      </div>
      <div className="q-text">{x.text}</div>
      <div
        className="q-opts"
        role={x.multi ? 'group' : 'radiogroup'}
        aria-label={x.text}
        data-multi={x.multi || undefined}
      >
        {x.options.map((o, k) => {
          const on = picked[i]!.includes(k) && (x.multi || !own(i))
          return (
            <button
              key={o.label}
              className="q-opt"
              role={x.multi ? 'checkbox' : 'radio'}
              aria-checked={on}
              disabled={off}
              onClick={() => pick(k)}
            >
              <span className="q-mark">
                {x.multi && on && (
                  <Icon
                    name="check"
                    size={10}
                  />
                )}
              </span>
              <span className="q-body">
                <b>{o.label}</b>
                {o.description && <span>{o.description}</span>}
              </span>
              {k < 9 && <kbd>{k + 1}</kbd>}
            </button>
          )
        })}
        {x.custom && (
          <label
            className="q-opt q-other"
            aria-checked={!!own(i)}
          >
            <span className="q-mark" />
            <input
              key={i}
              type={x.secret ? 'password' : 'text'}
              placeholder={t('q.otherPlaceholder')}
              value={typed[i]}
              disabled={off}
              autoComplete="off"
              onChange={(e) => (setTyped(set(typed, i, e.target.value)), x.multi || setPicked(set(picked, i, [])))}
            />
          </label>
        )}
      </div>
      <div className="ask-foot">
        <div className="actions">
          <button
            className="primary sm"
            disabled={off || !ready}
            onClick={next}
          >
            {t(last ? 'q.submit' : 'q.next')}
            <kbd>↵</kbd>
          </button>
          {i > 0 && (
            <button
              className="sm"
              onClick={() => setI(i - 1)}
            >
              {t('q.back')}
            </button>
          )}
          <button
            className="ghost sm"
            disabled={off}
            onClick={() => answer(null)}
          >
            {t('q.decline')}
            <kbd>esc</kbd>
          </button>
        </div>
        <span className="dim small">{t(x.multi ? 'q.multiHint' : 'q.hint')}</span>
      </div>
    </div>
  )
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
            {t(ans ? 'q.answered' : 'q.declined')}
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

// A factory line builder's question (factory_ask), in its chat and in the Factory's Needs you alike, as the agent's
// questions' card: whom it asks, its text (the agent's: untrusted) and, while it asks the human (answer), the answer
// field; then the answer sent or come (an agent's: untrusted). live: still open. One send at a time: the field is shut
// while it is under way, empty after it. prim: the send handed to the Factory's ⌘↵. options: the builder's choices, as
// a question card's rows (1–9 pick): a pick sends its label, the typed answer stands in for it.
export function LineQuestion({
  to,
  question,
  options = [],
  unanswered,
  product,
  live,
  answer,
  sent,
  reply,
  prim,
}: {
  to: string
  question: string
  options?: AskOption[]
  unanswered?: string
  product?: boolean
  live?: boolean
  answer?: (text: string) => unknown
  sent?: boolean
  reply?: { by: string; text: string; product?: true }
  prim?: (send: () => unknown) => unknown
}) {
  const off = useContext(HostDown)
  const [text, setText] = useState(''),
    [picked, setPicked] = useState<number | null>(null),
    [busy, setBusy] = useState(false)
  const shut = off || busy,
    value = picked != null ? options[picked]!.label : text.trim()
  const send = () => {
    if (shut || !value || !answer) return
    setBusy(true)
    void Promise.resolve(answer(value))
      .then(
        () => (setText(''), setPicked(null)),
        () => {},
      )
      .finally(() => setBusy(false))
  }
  const pick = (k: number) => !shut && answer && k < options.length && (setPicked(k), setText(''))
  const latest = useRef(send),
    fire = useRef(() => latest.current()).current // ⌘↵'s: this render's send
  latest.current = send
  if (answer) prim?.(fire)
  const who = product ? t('factory.theProduct') : to === 'human' ? t('factory.human') : to
  return (
    <AskCard
      className="q-card line-q"
      done={!live}
      label={question}
      head={t(answer ? 'factory.asksTo' : 'factory.asked', { to: who })}
      aside={unanswered && <span className="dim small">{t('factory.unanswered', { role: unanswered })}</span>}
      foot={
        answer && (
          <div className="actions">
            <button
              className="primary sm"
              disabled={shut || !value}
              onClick={send}
            >
              {t('factory.answer')}
              <kbd>↵</kbd>
            </button>
          </div>
        )
      }
    >
      <div>
        <span className="fac-untrusted">{t('factory.question')}</span>
        <div className="q-text">{question}</div>
      </div>
      {(answer || options.length > 0) && (
        <div
          className="q-opts"
          role="radiogroup"
          aria-label={question}
          onKeyDown={(e) =>
            (e.target as HTMLElement).tagName !== 'INPUT'
            && /^[1-9]$/.test(e.key)
            && (e.preventDefault(), pick(+e.key - 1))
          }
        >
          {options.map((o, k) => (
            <button
              key={k}
              className="q-opt"
              role="radio"
              aria-checked={picked === k}
              disabled={shut || !answer}
              onClick={() => pick(k)}
            >
              <span className="q-mark" />
              <span className="q-body">
                <b>{o.label}</b>
                {o.description && <span>{o.description}</span>}
              </span>
              {answer && k < 9 && <kbd>{k + 1}</kbd>}
            </button>
          ))}
          {answer && (
            <label
              className="q-opt q-other"
              aria-checked={options.length > 0 ? !!text.trim() : undefined}
            >
              <span className="q-mark" />
              <input
                aria-label={t('factory.answerField')}
                placeholder={t('factory.answerField')}
                value={text}
                disabled={shut}
                autoComplete="off"
                onChange={(e) => (setText(e.target.value), setPicked(null))}
                onKeyDown={(e) => e.key === 'Enter' && !imeKey(e.nativeEvent) && (e.preventDefault(), send())}
              />
            </label>
          )}
        </div>
      )}
      {sent && <span className="dim small">{t('factory.answerSent')}</span>}
      {reply && (
        <div>
          {reply.by === 'human' ? (
            <span className="dim small">{t('factory.yourAnswer')}</span>
          ) : (
            <span className="fac-untrusted">
              {t('factory.answerOf', { by: reply.product ? `${reply.by} (${t('factory.theProduct')})` : reply.by })}
            </span>
          )}
          <div className="line-a">{reply.text}</div>
        </div>
      )}
    </AskCard>
  )
}
// The chat's open factory_ask (Session.asking) and how the human answers it (factory.answer); last: the chat's latest
// factory_ask call, the one it is.
const LineAsk = createContext<{ asking?: Session['asking']; answer?: (text: string) => unknown; last?: string }>({})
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

// An Agent call: one line with its step count and state; open, its steps and the report (hand-back frame dropped).
function AgentRow({ x, running }: { x: Tool; running: boolean }) {
  const r = x.result,
    sub = x.sub ?? [],
    last = sub.findLast((i): i is Tool => i.k === 'tool' && !!i.call)?.call
  const now = agentNow(x.step, last),
    uses = agentUses(sub.filter((i) => i.k === 'tool').length, x.step)
  const out = r ? report(r.output).trim() : ''
  return (
    <details className={`tool${r?.isError ? ' bad' : ''}`}>
      <summary>
        {!r && running ? (
          <span
            className="spin"
            title={t('chat.running')}
          />
        ) : (
          <Icon name={r?.isError ? 'circleX' : 'sparkles'} />
        )}
        <b>{toolName(x)}</b>
        <span className="sum">
          {agentWho(x.call?.input) && <span className="agent-name">{agentWho(x.call?.input)} · </span>}
          {summary(x.call?.input)}
        </span>
        <span className="hint">
          {tn('count.toolUses', uses)} · {t(!r ? 'ev.running' : r.isError ? 'ev.failed' : 'ev.done')}
          {!r && now && ` · ${now}`}
          {out && ` · ${out.split('\n')[0]!.replace(/^#+\s*/, '')}`}
        </span>
      </summary>
      <div className="group-body">
        {sub.map((i) => (
          <ItemView
            key={i.seq}
            i={i}
            running={running}
          />
        ))}
        {out && (r!.isError ? <pre className="log">{out}</pre> : <Markdown text={out} />)}
      </div>
    </details>
  )
}

// One step, one line: [kind icon or state] title preview … hint, and a file edit's +/- at the right. Open: its input
// in full, then its diff or output. Its step (an edit's diff) worked out once per event, the body only while open:
// a hundred closed edits would otherwise hold tens of thousands of diff lines in the page.
function ToolRow({ x, running }: { x: Tool; running: boolean }) {
  const [open, setOpen] = useState(false)
  const k = useContext(ChatKey)
  const input = x.call?.input ?? x.ask?.input
  const s = useMemo(() => stepOf(callOf(x), x.result, x.call?.ts), [x.call, x.ask, x.result])
  if (x.sub || isAgentTool(x.call?.name ?? ''))
    return (
      <AgentRow
        x={x}
        running={running}
      />
    )
  const bad = s.isError || x.decision === 'deny' || x.decision === 'never'
  const asking = !x.call && !!x.ask && !x.decision
  const spin = !x.result && running && !asking
  const out = x.result?.output ?? ''
  const [first, ...rest] = out.split('\n')
  const ch = s.change
  const read = s.kind === 'read' && !!x.result && !bad
  const cmd = str((input as { command?: unknown } | null)?.command)
  const shell = s.kind === 'shell',
    live = liveOf(k, x.id, x.call?.ts, spin && shell)
  return (
    <>
      <details
        className={`tool${bad ? ' bad' : ''}`}
        onToggle={(e) => setOpen(e.currentTarget.open)}
      >
        <summary title={s.ms === undefined ? undefined : fmtDuration(s.ms)}>
          {spin ? (
            <span
              className="spin"
              title={t('chat.running')}
            />
          ) : asking ? (
            <b className="mk-bang">!</b>
          ) : (
            <Icon name={bad ? 'circleX' : ICON[s.kind]} />
          )}
          <b>{s.title}</b>
          <span className="sum">{s.preview}</span>
          {x.decision && (
            <span className={x.decision === 'deny' || x.decision === 'never' ? 'err' : 'dim'}>
              {t(`decision.${x.decision}`)}
            </span>
          )}
          {live.age
            ?? (!ch && (
              <span className="hint">
                {s.error ? (
                  <span className="err">{s.error}</span>
                ) : read ? (
                  tn('tool.read', readLines(out))
                ) : (
                  <>
                    {first}
                    {rest.length ? ` ${tn('count.lines', rest.length)}` : ''}
                  </>
                )}
              </span>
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
        </summary>
        {open && !ch && input !== undefined && (
          <pre className="log input">{cmd ?? (typeof input === 'string' ? input : JSON.stringify(input, null, 2))}</pre>
        )}
        {open && (ch ? <FileDiffs ch={ch} /> : out && <pre className="log">{out}</pre>)}
      </details>
      {live.lines}
    </>
  )
}

// The agent's task list as a checklist: done struck through, the active one bright.
const TodoList = ({ items }: { items: TodoItem[] }) => (
  <div className="todos">
    <div className="hd">
      <Icon
        name="listChecks"
        size={12}
      />
      {t('todos.title')}
      <span className="n">{`${todoCount(items).done}/${items.length}`}</span>
    </div>
    {items.map((x, i) => (
      <div
        key={i}
        className={`todo ${x.status}`}
      >
        <span className="g">{TODO_GLYPH[x.status]}</span>
        <span className="t">{x.text}</span>
      </div>
    ))}
  </div>
)
// Above the composer while something on the list is left (steps.ts openTodos): the active item, else the next
// pending, and the count; a click opens the whole list above it.
export function TodoStrip({ items }: { items: TodoItem[] }) {
  const [open, setOpen] = useState(false)
  const now = items.find((x) => x.status === 'active') ?? items.find((x) => x.status === 'pending')
  return (
    <div className="todo-strip">
      {open && <TodoList items={items} />}
      <button
        className="ghost"
        aria-expanded={open}
        title={t(open ? 'todos.hide' : 'todos.show')}
        onClick={() => setOpen(!open)}
      >
        {now && (
          <span className="cur">
            <span className="g">{TODO_GLYPH[now.status]}</span>
            {now.text}
          </span>
        )}
        <span className="n">{`${todoCount(items).done}/${items.length}`}</span>
        <Icon
          name="chevronDown"
          size={12}
        />
      </button>
    </div>
  )
}

// The model's reasoning: its first line, all of it open.
const ThinkRow = ({ e }: { e: Ev<'thinking'> }) => (
  <details className="tool think">
    <summary>
      <Icon name="brain" />
      <b>{t('step.thinking')}</b>
      <span className="sum">{thinkStep(e.text).preview}</span>
    </summary>
    <div className="think-body">
      <Markdown text={e.text} />
    </div>
  </details>
)

// A session.shell run, as a Bash row: ! command, the exit code when not 0, the output inside.
function ShellRow({ i }: { i: Extract<Item, { k: 'shell' }> }) {
  const end = i.end,
    out = end?.output.trimEnd() ?? '',
    bad = !!end && end.exitCode !== 0
  const [first, ...rest] = out.split('\n')
  const live = liveOf(useContext(ChatKey), i.e.id, i.e.ts, !end)
  const head = (
    <>
      {!end ? (
        <span
          className="spin"
          title={t('chat.running')}
        />
      ) : (
        <Icon name={bad ? 'circleX' : 'terminal'} />
      )}
      <b>!</b>
      <span className="sum mono">{i.e.command}</span>
      {live.age ?? (
        <span className="hint">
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
    <details className={`tool${bad ? ' bad' : ''}`}>
      <summary>{head}</summary>
      <pre className="log">
        {end!.cut && `… ${t('shell.cut')}\n`}
        {out}
      </pre>
    </details>
  ) : (
    <>
      <div className={`tool${bad ? ' bad' : ''}`}>{head}</div>
      {live.lines}
    </>
  )
}

// scope: what "always" grants (approval_request.always), for the confirm it asks first
type Approve = (d: ApprovalDecision, id: string, scope?: string) => void
// The other chat of a handoff: its title (the id once it is gone), agent and how to open it.
export type Link = (id: string) => { title: string; agent?: AgentKind; open?: () => void }
const LinkRow = ({ text, open }: { text: string; open?: () => void }) => (
  <div className="handoff-row dim small">
    <Icon
      name="arrowUpRight"
      size={12}
    />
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
// A message the agent got that is not the user's words: the factory's, or another chat's once delivered.
function SysMsg({
  i,
  head,
  text,
  bad,
}: {
  i: Extract<Item, { k: 'user' }>
  head: ReactNode
  text: string
  bad?: boolean
}) {
  return (
    <div className={`msg-sys${bad ? ' bad' : ''}`}>
      <div className="msg-head">
        {head}
        <span
          className="t"
          title={fullTime(i.e.ts)}
        >
          {fmtTime(i.e.ts)}
        </span>
        <CopyBtn text={text} />
      </div>
      <Markdown text={text} />
    </div>
  )
}
// How the open chat resolves a pending message (session.deliver); absent: its buttons are off. keyed: the one y / n answer.
export const Deliver = createContext<{ keyed?: string; act: (id: string, deliver: boolean) => void } | undefined>(
  undefined,
)
// A message from another chat, held for the user: its text and Deliver / Discard; once resolved, one line. Sent from
// here: one line that follows its resolution.
function MsgRow({ i, link }: { i: Extract<Item, { k: 'msg' }>; link?: Link }) {
  const deliver = useContext(Deliver),
    off = useContext(HostDown),
    keys = deliver?.keyed === i.e.id
  const e = i.e,
    said = i.end ? t(i.end.delivered ? 'msg.delivered' : 'msg.discarded') : t('msg.waiting')
  if (e.type === 'message_sent') {
    const go = link?.(e.to).open,
      tone = !i.end ? ' warn' : i.end.delivered ? ' ok' : ''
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
        <div className="msg-body">{e.text}</div>
      </div>
    )
  }
  if (i.end?.delivered) return null // its relay, the user event the agent got, shows it (SysMsg)
  const head = t('msg.from', { title: e.fromTitle, workspace: e.workspace })
  if (i.end)
    return (
      <LinkRow
        text={`${head} · ${said}`}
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
          disabled={off || !deliver}
          onClick={() => deliver?.act(e.id, true)}
        >
          {t('msg.deliver')}
          {keys && <kbd>y</kbd>}
        </button>
        <button
          className="sm"
          disabled={off || !deliver}
          onClick={() => deliver?.act(e.id, false)}
        >
          {t('msg.discard')}
          {keys && <kbd>n</kbd>}
        </button>
      </div>
    </div>
  )
}
// What a review card does (main.tsx): a finding's file opens the diff there; dismiss asks workspace.review_dismiss.
export const ReviewAct = createContext<
  { open: (path: string) => void; dismiss: (finding: string, reason: string) => Promise<unknown> } | undefined
>(undefined)
const verdictOf = (r: ReviewRound) =>
  r.pass === null ? (r.error ?? t('review.running')) : t(r.pass ? 'review.approve' : 'review.reject')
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
  const meta = (r: ReviewRound) =>
    [
      `r${r.round}`,
      r.sha.slice(0, 7),
      r.since && r.round > 1 ? t('review.since', { what: r.since, n: r.round - 1 }) : null,
      r.posted ? t('review.posted') : null,
    ]
      .filter(Boolean)
      .join(' · ')
  return (
    <div className={`review-card${last.pass === false ? ' bad' : last.pass ? ' ok' : ''}`}>
      <div className="review-head">
        <b>{verdictOf(last)}</b> · {t('review.by', { agent: last.agent })}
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
              name={c.pass ? 'check' : 'circleX'}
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
          {f.state === 'open' ? '●' : f.state === 'fixed' ? '✓' : '–'}{' '}
          <button
            className="link"
            onClick={() => act?.open(f.file)}
          >
            {f.file}:{f.line}
          </button>{' '}
          {f.text}
          {f.state === 'fixed' && <span> · {t('review.fixed', { sha: (f.sha ?? '').slice(0, 7) })}</span>}
          {f.state === 'dismissed' && <span> · {t('review.dismissed', { reason: f.reason ?? '' })}</span>}
          {f.state === 'open' && act && !isRemote && asking !== f.id && (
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
// An item, then a line for each of its events with a part not shown. pending, approve, link: a turn's own items only
// (a group's or an agent's steps are never asked about, nor a handoff).
function ItemView(p: Parameters<typeof ItemBody>[0]) {
  const i = p.i,
    open = useContext(OpenEvent)
  const evs = omittedOf(...(i.k === 'tool' ? [i.call, i.result] : [i.e, i.k === 'shell' ? i.end : undefined]))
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
function ItemBody({
  i,
  running,
  pending,
  strip,
  approve,
  link,
  k,
  image,
}: {
  i: Item
  running: boolean
  pending?: boolean
  strip?: string
  approve?: Approve
  link?: Link
  k?: Key
  image?: LoadImage
}) {
  switch (i.k) {
    case 'user':
      if (i.from)
        return (
          <SysMsg
            i={i}
            head={
              <>
                <Icon
                  name="mail"
                  size={12}
                />
                <span>
                  {t(i.e.text.startsWith('The human delivered this task') ? 'msg.taskFrom' : 'msg.fromChat')}{' '}
                  {(() => {
                    const go = link?.(i.from.from).open
                    return go ? (
                      <button
                        className="link"
                        onClick={go}
                      >
                        {i.from.fromTitle}
                      </button>
                    ) : (
                      i.from.fromTitle
                    )
                  })()}{' '}
                  · <span className="mono">{i.from.workspace}</span>
                </span>
              </>
            }
            text={i.from.text}
          />
        )
      const f = factoryOf(i.e.text)
      if (f)
        return (
          <SysMsg
            i={i}
            head={
              <>
                <Icon
                  name="zap"
                  size={12}
                />
                <b>{t('msg.factory')}</b>
              </>
            }
            text={f.text}
            bad={f.bad}
          />
        )
      if (i.e.relay)
        return (
          // a delivered message whose message event is not loaded: the framed text the agent got
          <details className="tool">
            <summary title={fullTime(i.e.ts)}>
              <Icon name="chevronRight" />
              <b>{t('msg.relayed')}</b>
              <span className="sum">{i.e.text.split('\n', 1)[0]}</span>
            </summary>
            <pre className="log">{i.e.text}</pre>
          </details>
        )
      return (
        <div className={`msg-user${i.steer ? ' steer' : ''}`}>
          {k && image && (
            <Thumbs
              k={k}
              images={i.e.images}
              f={image}
            />
          )}
          {(i.e.text || !i.e.images?.length) && <div className="bubble">{i.e.text}</div>}
          <div className="who reveal">
            {i.steer && <span>{t('chat.steer')} ·</span>}
            <span title={fullTime(i.e.ts)}>{fmtTime(i.e.ts)}</span>
            <CopyBtn text={i.e.text} />
          </div>
        </div>
      )
    case 'text':
      return <Markdown text={i.e.text} />
    case 'think':
      return <ThinkRow e={i.e} />
    case 'error':
      return (
        <div className="banner err">
          <pre>{i.e.message}</pre>
          <CopyBtn text={i.e.message} />
        </div>
      )
    case 'handoff': {
      const l = link?.(i.e.type === 'forked' ? i.e.from : i.e.to) ?? { title: '' }
      return (
        <LinkRow
          text={
            i.e.type === 'forked'
              ? t('fork.from', { title: l.title })
              : t('handoff.to', { title: l.title, agent: i.e.agent })
          }
          open={l.open}
        />
      )
    }
    case 'switch':
      return (
        <div className="handoff-row dim small">
          <Icon
            name={SWITCH_ICON[i.e.type]}
            size={12}
          />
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
      const out = report(i.e.output).trim()
      return (
        <details className={`tool done${i.e.isError ? ' bad' : ''}`}>
          <summary>
            <Icon name={i.e.isError ? 'circleX' : isAgentTool(i.call.name) ? 'sparkles' : 'terminal'} />
            <b>{i.call.name}</b>
            <span className="who-name">{withWho(agentWho(i.call.input), `"${summary(i.call.input)}"`)}</span>
            <span className={i.e.isError ? 'err' : 'dim'}>{t(i.e.isError ? 'ev.failed' : 'ev.done')}</span>
            <span className="hint">{out.split('\n')[0]}</span>
          </summary>
          <div className="group-body">{i.e.isError ? <pre className="log">{out}</pre> : <Markdown text={out} />}</div>
        </details>
      )
    }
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
          <Icon name="listChecks" />
          <b>{t('todos.updated')}</b>
          <span className="hint">{`${todoCount(i.e.items).done}/${i.e.items.length}`}</span>
        </div>
      ) : (
        <TodoList items={i.e.items} />
      )
    case 'tool': {
      if (i.call && isSendCall(i.call.name) && i.result && !i.result.isError) return null // its message_sent card shows it
      const q = lineAsk(i)
      if (q)
        return (
          <LineAskRow
            x={i}
            q={q}
          />
        )
      const asking = !!i.ask && !i.decision // a call awaiting its approval shows as one
      const v = asking ? undefined : verdictCall(i),
        d = asking ? undefined : disputeCall(i)
      if (v)
        return (
          <Verdict
            criteria={v.criteria}
            notes={v.notes}
            open
          />
        )
      if (d)
        return (
          <Dispute
            criterion={d.criterion}
            why={d.why}
          />
        )
      const plan = planItem(i)
      if (plan)
        return (
          <details
            className={`plan${i.decision === 'deny' ? ' denied' : ''}`}
            open={!i.decision}
          >
            <summary>{planHead(plan, i.decision)}</summary>
            <Markdown text={plan} />
            <div className="who dim small">
              <CopyBtn text={plan} />
            </div>
          </details>
        )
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

function GroupRow({ g, open, toggle, running }: { g: Group; open: boolean; toggle: () => void; running: boolean }) {
  const names = g.names.length > 4 ? `${g.names.slice(0, 4).join(', ')} +${g.names.length - 4}` : g.names.join(', ')
  return (
    <div className="group">
      <button
        className="group-head ghost"
        aria-expanded={open}
        onClick={toggle}
      >
        <Icon
          name={open ? 'chevronDown' : 'chevronRight'}
          size={12}
        />
        <span
          className="sum"
          title={names}
        >
          {tn('chat.tools', g.tools)} · {names}
        </span>
        {g.failed ? (
          <span
            className="err"
            title={t('chat.failed', { n: g.failed })}
          >
            <Icon
              name="circleX"
              size={12}
            />
            {g.failed}
          </span>
        ) : null}
        {g.msgs ? <span>· {tn('chat.msgs', g.msgs)}</span> : null}
        {g.add || g.del ? (
          <Stat
            className="stat"
            add={g.add}
            del={g.del}
          />
        ) : null}
      </button>
      {open && (
        <div className="group-body">
          {g.items.map((i) => (
            <ItemView
              key={i.seq}
              i={i}
              running={running}
            />
          ))}
        </div>
      )}
    </div>
  )
}

// How a turn's ⋯ acts (session.fork, session.rewind) at its end's seq; review (workspace.review) at its turn number.
export type ForkAt = (how: 'tab' | 'workspace' | 'reset' | 'review', seq: number) => void
// The last turn failed (an error after its user message, no turn_end since): that message, for Retry to send again.
// A delivered message (relay) is not the user's to resend.
export function retryOf(events: SessionEvent[]): Ev<'user'> | undefined {
  let failed = false
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!
    if (e.type === 'turn_end') return
    if (e.type === 'error') failed = true
    else if (e.type === 'user') return failed && !e.relay ? e : undefined
  }
}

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

const AgentMark = ({ agent }: { agent: AgentKind }) => <i className={`agent-mark a-${agent}`} />

export function Chat({
  k,
  events,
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
  agent: AgentKind
  status: SessionStatus
  ws: string
  dir: string
  approve: Approve
  strip?: string // the approval shown in the strip above the composer: no card of its own here
  hidden?: boolean // under a modal dialog: not on screen, so nothing is marked seen
  changes: () => void // open the Changes panel
  from?: string // the chat this one continues (Session.handoffFrom)
  // of: the chat this one checks (Session.reviewOf, inspectOf); by: the chats that check this one, as their tabs name them
  checks?: { of?: { id: string; how: 'reviews' | 'inspects' }; by: { title: string; open: () => void }[] }
  link: Link
  image: LoadImage // a user message's image by id (session.image)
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
  const [stuck, setStuck] = useState(true)
  const seen = useRef(0) // events when the user scrolled away
  const [open, setOpen] = useState<Set<number>>(new Set())
  const [all, setAll] = useState(false) // rewound-away events shown too
  const cleared = useCleared(events, all)
  // length: the store may append in place
  // A lane card goes where it happened (ts): before the first turn, or in the turn it came in, before the first item
  // after it; the needs-you card (ts Infinity) after them all.
  const cuts = (lane?.cards ?? []).map((c) => c.ts).filter(Number.isFinite),
    cutKey = cuts.join()
  const turns = useMemo(
    () => groupTurns(cleared.events).map((turn) => ({ turn, shown: collapse(turn, cuts) })),
    [cleared.events, cleared.events.length, cutKey],
  )
  const busy = status === 'working' || status === 'needs-approval'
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
  const src = from ? link(from) : undefined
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
                  onClick={() => setAll(true)}
                >
                  {tn('fork.rewound', cleared.rewound)}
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
              {!events.length && (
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
              {busy && (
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
                      <Elapsed from={lastStart} />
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
