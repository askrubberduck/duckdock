// The transcript's model, the app's and the TUI's: a session's events as turns, a tool's call, result and approval as
// one item, steps collapsed into groups, a turn's duration, an item's open key and where a lane card goes.
import { t, tn } from '../../i18n/index.ts'
import {
  type Alarm,
  goesOn,
  midTurn,
  REFS_HEAD,
  type ApprovalDecision,
  type PoolWait,
  type Session,
  type SessionEvent,
  type SessionId,
  type TodoItem,
  waiting,
} from '../../protocol.ts'
import { boardSayOf, boardSeen, type BoardRun, type BoardSay, placeRuns } from '../board/board.ts'
import { agentName } from '../look.ts'
import { deliveredOf, isAgentTool, noticeLine, shownEvents, switchLine } from '../store.ts'
import { clock } from '../time.ts'
import {
  callRuns,
  doneStep,
  FOLD_MIN,
  foldHead,
  hiddenIds,
  lastTodos,
  omittedOf,
  openTodos,
  stepOf,
  thinkStep,
  type Step,
} from './steps.ts'
import {
  duckActOf,
  factorySayOf,
  firstLine,
  handedTo,
  lineAskOf,
  lineReplyOf,
  planOf,
  verdictCallOf,
  type FactorySay,
} from './tools.ts'

export type Ev<T extends SessionEvent['type']> = Extract<SessionEvent, { type: T }>

// A tool_call, its tool_result and its approval share an id (claude: approval id = toolUseID); codex
// approvals have their own id and stay a row of their own.
// sub: an Agent call's subagent steps (events whose parent is its id); step: its latest progress event. reply: a
// factory_ask's answer, the line's next message to the builder (lineReplyOf), shown on its card, not as a bubble.
// said: a feed_post's bubble (boardSayOf).
// A row has its call or its approval (codex's, or one before its call).
export type Tool = {
  k: 'tool'
  seq: number
  id: string
  result?: Ev<'tool_result'>
  decision?: ApprovalDecision
  ans?: Ev<'approval_resolved'> // a plan's answer, with its hand-off or reason
  sub?: Item[]
  step?: Ev<'progress'>
  reply?: ReturnType<typeof lineReplyOf>
  said?: BoardSay
  told?: FactorySay // a factory_* call's words to the factory (factorySayOf)
} & ({ call: Ev<'tool_call'>; ask?: Ev<'approval_request'> } | { call?: undefined; ask: Ev<'approval_request'> })

export type Item =
  // ctx: a user event's context (a fork's first message): the chat it came from, the turns before it. plan: a plan
  // mirror's (planFrom): the plan, the human's comment, its source's title when on another host (no link to it)
  | {
      k: 'user'
      seq: number
      e: Ev<'user'>
      ctx?: { fork?: Ev<'forked'>; turns: number }
      plan?: { text: string; comment?: string; title?: string }
    }
  | { k: 'text'; seq: number; e: Ev<'assistant_text'> }
  | { k: 'think'; seq: number; e: Ev<'thinking'> }
  | { k: 'error'; seq: number; e: Ev<'error'> }
  | { k: 'usage_limit'; seq: number; e: Ev<'usage_limit'> }
  | { k: 'notice'; seq: number; e: Ev<'notice'> }
  | { k: 'handoff'; seq: number; e: Ev<'handoff'> | Ev<'forked'> }
  | {
      k: 'switch'
      seq: number
      e: Ev<'branch_switch'> | Ev<'moved'> | Ev<'agent_stopped'> | Ev<'cleared'> | Ev<'rewound'> | Ev<'model_switch'>
    }
  | { k: 'done'; seq: number; e: Ev<'tool_result'>; call?: Ev<'tool_call'> } // a background agent's or command's end; no call: not loaded
  | { k: 'shell'; seq: number; e: Ev<'shell'>; end?: Ev<'shell_end'> } // session.shell, with its end once it came
  | { k: 'bot'; seq: number; e: Ev<'bot_call'>; end?: Ev<'bot_said'> } // the human's call of a bot (helper.call), with its answer once it came
  | { k: 'msg'; seq: number; e: Ev<'message'> | Ev<'message_sent'>; end?: Ev<'message_resolved'> } // another chat's message, with its resolution once it came
  | { k: 'q'; seq: number; e: Ev<'question'>; end?: Ev<'answered'> } // the agent's questions, with their answers once they came
  | { k: 'todos'; seq: number; e: Ev<'todos'>; fold: boolean } // fold: not the last list (chat/steps.ts lastTodos), one row
  | { k: 'review'; seq: number; e: Ev<'review'> } // the chat's review card: only its latest event, where it stands
  | { k: 'artifact'; seq: number; e: Ev<'artifact'> } // a document the agent published (artifact.publish)
  | { k: 'open'; seq: number; e: Ev<'open_ask'> } // a link the agent or its command asks the human to open (url.ask)
  | Tool

export interface Group {
  k: 'group'
  seq: number
  items: Item[]
  steps: Step[] // its tools', its thinking's and its background ends'; none: its items are service lines (groupLine)
  key: number // its first step's (service line's) seq: what opens it (openKey)
  tail: boolean // the transcript's last entry: while its turn runs, its closed preview is never empty (foldPreview)
}

// A run of board posts with one chat (boardRuns), folded into one row at its last member; its members leave their
// turns, which keep their texts to the human. seq: its first member's.
export interface Thread {
  k: 'thread'
  seq: number
  run: BoardRun
  items: Item[]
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

// A call that ends after its placeholder result, its end a second result (claude's run_in_background).
export const endsLate = (i: unknown) =>
  typeof i === 'object' && i !== null && 'run_in_background' in i && i.run_in_background === true

// A turn runs turn_start..turn_end; a user message right before turn_start opens it, one inside it is
// steering. Events outside any turn_start (imports) make a turn of their own without a footer. A turn_start
// while a started turn lacks its turn_end (adapter exit, hostd restart) cuts that turn; its trailing user
// messages open the new one. Tool and approval ids are per turn (codex reuses rpc ids per process). A subagent's
// steps go under its Agent call; an approval for one of them stays a row of its own, so it is never folded away.
export function groupTurns(events: SessionEvent[]): Turn[] {
  const turns: Turn[] = []
  const tools = new Map<string, Tool>()
  const plans = new Map<string, Tool>()
  const inner = new Set<string>()
  const calls = new Map<string, Ev<'tool_call'>>() // every turn's calls: a background Agent or Bash ends later, maybe turns later
  const shells = new Map<string, Extract<Item, { k: 'shell' }>>() // by id: an end may come turns later
  const msgs = new Map<string, Extract<Item, { k: 'msg' }>>() // as shells
  const qs = new Map<string, Extract<Item, { k: 'q' }>>() // as shells
  const bots = new Map<string, Extract<Item, { k: 'bot' }>>() // as shells
  // A subagent outlives the turn that started it (a background one, a codex child): its steps go under its call by
  // these, kept across turns, and never open a turn. rows: Agent calls; subs: the calls made inside them.
  const rows = new Map<string, Tool>(),
    subs = new Map<string, Tool>(),
    owner = new Map<string, Tool>() // a background sub call's Agent row: its late result has no parent
  const hidden = hiddenIds(events),
    last = lastTodos(events), // calls a todos event shows instead
    delivered = deliveredOf(events)
  const card = events.findLast((e) => e.type === 'review'),
    seen = boardSeen(events)
  const handed = handedTo(events)
  let cur: Turn | undefined, asked: Tool | undefined // asked: the latest factory_ask, till its answer came
  const open = (e: SessionEvent) => {
    cur = { seq: e.seq, start: e.ts, last: e.ts, started: false, items: [] }
    turns.push(cur)
    tools.clear()
    return cur
  }
  const tool = (
    list: Item[],
    id: string,
    seq: number,
    k: string,
    set: { call: Ev<'tool_call'> } | { ask: Ev<'approval_request'> },
  ) => {
    const x = tools.get(k)
    if (x) return Object.assign(x, set)
    const y: Tool = { k: 'tool', seq, id, ...set }
    ;(tools.set(k, y), list.push(y))
    return y
  }
  // a fork's first message says in its context line where the chat came from: its forked event is no row of its own
  const shown = shownEvents(events),
    forks = new Map<number, Ev<'forked'>>()
  let forked: Ev<'forked'> | undefined
  for (const e of shown)
    if (e.type === 'forked') forked = e
    else if (e.type === 'user') {
      if (forked && !e.origin && (e.context || e.native)) forks.set(e.seq, forked)
      forked = undefined
    }
  const told = new Set(forks.values())
  for (const e of shown) {
    if (e.type === 'status' || (e.type === 'forked' && told.has(e))) continue
    if ((e.type === 'tool_call' || e.type === 'tool_result') && hidden.has(e.id)) continue
    const row =
      'parent' in e && e.parent
        ? rows.get(e.parent)
        : e.type === 'tool_result' && !calls.has(e.id)
          ? owner.get(e.id)
          : undefined
    if (row) {
      const list = (row.sub ??= [])
      if (e.type === 'progress' && e.text) row.step = e
      else if (e.type === 'assistant_text') list.push({ k: 'text', seq: e.seq, e })
      else if (e.type === 'thinking') list.push({ k: 'think', seq: e.seq, e })
      else if (e.type === 'tool_call') {
        const x: Tool = { k: 'tool', seq: e.seq, id: e.id, call: e }
        ;(list.push(x), subs.set(e.id, x), inner.add(e.id))
        if (endsLate(e.input)) owner.set(e.id, row) // ids repeat (codex's, per process): a foreground call's never
        if (isAgentTool(e.name)) rows.set(e.id, x)
      } else if (e.type === 'tool_result') {
        const x = subs.get(e.id)
        if (x && !x.result) x.result = e
        else list.push({ k: 'done', seq: e.seq, e, call: x?.call }) // after its placeholder result, or its call not loaded
      }
      if (cur && !cur.end) cur.last = e.ts
      continue
    }
    if (e.type === 'progress') continue // its call is not loaded
    if (e.type === 'handoff' && handed.has(e.to)) continue // a plan's hand-off: its plan's block shows it
    if (e.type === 'shell_end') {
      const x = shells.get(e.id)
      if (x) x.end = e
      continue
    }
    if (e.type === 'bot_said') {
      const x = bots.get(e.id)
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
    if (e.type === 'user' && e.relay && !delivered.has(e.relay)) continue // its pending row shows it till taken
    if (e.type === 'message' && delivered.has(e.id)) continue // its relay, the user event the agent got, shows it
    const reply = asked && e.type === 'user' ? lineReplyOf(e.origin) : undefined
    if (reply) {
      ;((asked!.reply = reply), (asked = undefined))
      continue
    }
    const live = cur && !cur.end
    if (e.type === 'approval_resolved' && !inner.has(e.id)) {
      const x = plans.get(e.id) ?? (live ? tools.get(e.id) : undefined)
      plans.delete(e.id)
      if (x) {
        if (cur && live && tools.get(e.id) === x) cur.last = e.ts
        Object.assign(x, { decision: e.decision, ans: e })
      }
      continue
    }
    if (e.type === 'turn_start') {
      // a background end that came while idle (claude's task_notification) joins the turn it starts
      if (live && !cur!.started && cur!.items.every((i) => i.k === 'user' || i.k === 'done'))
        Object.assign(cur!, { started: true, n: e.turn, start: e.ts })
      else {
        const dead = live && cur!.started ? cur! : undefined
        const tail = dead ? dead.items.splice(dead.items.findLastIndex((i) => i.k !== 'user') + 1) : []
        if (dead) dead.cut = true
        Object.assign(open(e), { started: true, n: e.turn }).items.push(...tail)
      }
    } else if (e.type === 'user') {
      const fork = forks.get(e.seq)
      const ctx = (fork || e.context) && {
        ...(fork && { fork }),
        turns: events.findLast((x): x is Ev<'turn_end'> => x.type === 'turn_end' && x.seq < e.seq)?.turn ?? 0,
      }
      // a comment that the text no longer ends with (cut, redacted) shows apart, the text whole
      const tail = e.planComment ? `\n\n${e.planComment}` : ''
      const plan = e.planFrom && {
        text: tail && e.text.endsWith(tail) ? e.text.slice(0, -tail.length) : e.text,
        ...(e.planComment && { comment: e.planComment }),
        ...(e.planTitle && { title: e.planTitle }),
      }
      ;(live && cur!.started ? cur! : open(e)).items.push({
        k: 'user',
        seq: e.seq,
        e,
        ...(ctx && { ctx }),
        ...(plan && { plan }),
      })
    } else {
      const c = live ? cur! : open(e)
      const up = 'parent' in e && e.parent ? tools.get(e.parent) : undefined
      const list = up ? (up.sub ??= []) : c.items
      if (up && e.type === 'tool_call') inner.add(e.id)
      if (e.type === 'turn_end') c.end = e
      else if (e.type === 'assistant_text') list.push({ k: 'text', seq: e.seq, e })
      else if (e.type === 'thinking') list.push({ k: 'think', seq: e.seq, e })
      else if (e.type === 'error') c.items.push({ k: 'error', seq: e.seq, e })
      else if (e.type === 'usage_limit') c.items.push({ k: 'usage_limit', seq: e.seq, e })
      else if (e.type === 'notice') c.items.push({ k: 'notice', seq: e.seq, e })
      else if (e.type === 'handoff' || e.type === 'forked') c.items.push({ k: 'handoff', seq: e.seq, e })
      else if (e.type === 'artifact') c.items.push({ k: 'artifact', seq: e.seq, e })
      else if (e.type === 'open_ask') c.items.push({ k: 'open', seq: e.seq, e })
      else if (
        e.type === 'branch_switch'
        || e.type === 'moved'
        || e.type === 'agent_stopped'
        || e.type === 'cleared'
        || e.type === 'rewound'
        || e.type === 'model_switch'
      )
        c.items.push({ k: 'switch', seq: e.seq, e })
      else if (e.type === 'shell') {
        const x = { k: 'shell' as const, seq: e.seq, e }
        shells.set(e.id, x)
        c.items.push(x)
      } else if (e.type === 'bot_call') {
        const x = { k: 'bot' as const, seq: e.seq, e }
        bots.set(e.id, x)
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
        const x = tool(list, e.id, e.seq, e.id, { call: e }),
          said = boardSayOf(e, seen),
          told = factorySayOf(e, events)
        if (said) x.said = said
        if (told) x.told = told
        calls.set(e.id, e)
        if (isAgentTool(e.name)) rows.set(e.id, x)
      } else if (e.type === 'tool_result') {
        const a = calls.get(e.id),
          x = tools.get(e.id)
        if (x && !(a && x.result)) {
          x.result = e
          if (x.told && x.call) x.told = factorySayOf(x.call, events, e.output) // a proposal's key is its result's
          if (!e.isError && x.call && lineAskOf(x.call.name, x.call.input)) asked = x // a refused ask (one open already) asks nothing
        } else c.items.push({ k: 'done', seq: e.seq, e, call: a }) // after its placeholder result, or its call not loaded (trimmed): its own text till older events load
      } else if (e.type === 'approval_request') {
        const x = tool(c.items, e.id, e.seq, inner.has(e.id) ? `ask:${e.id}` : e.id, { ask: e })
        if (planOf(e)) plans.set(e.id, x)
      } else if (e.type === 'approval_resolved' && inner.has(e.id)) {
        // answered: the row goes, the decision joins the step
        const a = tools.get(`ask:${e.id}`),
          x = tools.get(e.id) ?? subs.get(e.id)
        if (a) (c.items.splice(c.items.indexOf(a), 1), tools.delete(`ask:${e.id}`))
        if (x) Object.assign(x, { ask: a?.ask ?? x.ask, decision: e.decision, ans: e })
      }
    }
    cur!.last = e.ts
  }
  return turns
}

export const planItem = (i: Item) =>
  i.k === 'tool' ? planOf(i.ask ?? (i.call && { tool: i.call.name, input: i.call.input })) : undefined

export const lineAsk = (i: Item) =>
  i.k === 'tool' && i.call && !i.result?.isError ? lineAskOf(i.call.name, i.call.input) : undefined

// A reviewer's verdict, as the Factory shows it (a refused call: its tool row).
export const verdictCall = (i: Item) =>
  i.k === 'tool' && i.call && !i.result?.isError ? verdictCallOf(i.call.name, i.call.input) : undefined

// When an item happened: a group's first item, a thread's last (it shows there), a tool row's earliest event (its
// approval may precede its call).
const tsOf = (i: Item | Group | Thread): number =>
  i.k === 'thread'
    ? tsOf(i.items.at(-1)!)
    : i.k === 'group'
      ? tsOf(i.items[0]!)
      : i.k === 'tool'
        ? Math.min(...[i.call, i.ask, i.result].flatMap((e) => (e ? [e.ts] : [])))
        : i.e.ts

// Where a turn's lane cards begin: its earliest item, as the user message that opens it precedes its turn_start.
const turnFrom = (turn: Turn) => Math.min(turn.start, ...turn.items.map(tsOf))

// A line that only says what went on around the chat: it folds with the ones beside it. What the human must see stays a
// row: a warning, an agent stopped with its work, a fork's context.
type Service = Extract<Item, { k: 'notice' | 'switch' | 'handoff' }>
const isService = (i: Item | Group): i is Service =>
  (i.k === 'notice' && i.e.kind !== 'warning')
  || (i.k === 'switch' && i.e.type !== 'agent_stopped')
  || (i.k === 'handoff' && i.e.type === 'handoff')
// The title of a chat (id) on the host of the chat that names it (from).
type TitleOf = (id: SessionId, from: SessionId) => string | undefined
function serviceLine(i: Item, titleOf: TitleOf): string {
  if (i.k === 'notice') return noticeLine(i.e).text
  if (i.k === 'switch') return switchLine(i.e)
  if (i.k !== 'handoff' || i.e.type !== 'handoff') return ''
  return t('handoff.to', { title: titleOf(i.e.to, i.e.session) || i.e.to, agent: agentName(i.e.agent) })
}
// A group's head, the app's and the TUI's: what its steps did (foldHead), or how many service lines and the last one.
export const groupLine = (g: Group, titleOf: TitleOf): ReturnType<typeof foldHead> =>
  g.steps.length
    ? foldHead(g.steps)
    : {
        text: tn('fold.service', g.items.length, { text: serviceLine(g.items.at(-1)!, titleOf) }),
        failed: 0,
        add: 0,
        del: 0,
      }

// What a closed group shows under its head: each call in it that still runs. While the turn runs (live), the group that
// ends the transcript also shows the latest text, and its last call when none runs: the row does not blink between
// steps. Past the turn a background command shows in the strip above the composer (runningOf), so only subagents stay.
export function foldPreview(g: Group, live: boolean, bg: (id: string) => boolean) {
  const calls = g.items.filter((i): i is Tool & { call: Ev<'tool_call'> } => i.k === 'tool' && !!i.call),
    runs = calls.filter((i) =>
      callRuns(i.result, live, { bg: (live || !!i.sub || isAgentTool(i.call.name)) && bg(i.id) }),
    ),
    now = live && g.tail
  const message = now ? g.items.findLast((i) => i.k === 'text') : undefined
  const text = message ? firstLine(message.e.text) : '',
    tools = runs.length || !now ? runs : calls.slice(-1)
  return text || tools.length ? { text, tools } : undefined
}

// The turn line at the transcript's end (app chat.tsx, TUI working.tsx): what it shows; absent, none. It stays after
// the turn while a background command runs (bg). last: the chat's newest event, a retry or compaction going on.
export type TurnLine =
  | { k: 'work'; todos?: TodoItem[]; pool?: PoolWait } // pool: its command waits for a place
  | { k: 'retry'; text: string }
  | { k: 'compact' }
  | { k: 'ask'; plan: boolean }
  | { k: 'off' }
  | { k: 'bg'; n: number; alarm?: Alarm }
// What wakes the chat (Session.alarm).
export const alarmText = (a: Alarm) =>
  a.prs ? t('turn.alarmPrs', { prs: a.prs.map((n) => `#${n}`).join(', ') }) : t('turn.alarmAt', { at: clock(a.at) })
export function turnLine(
  s: Pick<Session, 'status' | 'bg' | 'todos' | 'planSeq' | 'poolWait' | 'alarm'>,
  connected: boolean,
  last?: SessionEvent,
): TurnLine | undefined {
  if (!midTurn(s.status) && !goesOn(s)) return undefined
  if (!connected) return { k: 'off' }
  if (s.status === 'needs-approval') return { k: 'ask', plan: s.planSeq !== undefined }
  if (s.status !== 'working') return { k: 'bg', n: s.bg ?? 0, ...(s.alarm && { alarm: s.alarm }) }
  if (last?.type === 'notice' && last.kind === 'retry') return { k: 'retry', text: noticeLine(last).text }
  if (last?.type === 'notice' && last.kind === 'compact') return { k: 'compact' }
  const todos = openTodos(s)
  return { k: 'work', ...(todos && { todos }), ...(s.poolWait && { pool: s.poolWait }) }
}

// The calls whose rows the running turn shows now (no fold hides them): a background command among them shows
// there, not in the strip above the composer (runningOf). An ended or cut turn shows none; a board thread hides its own.
export function callsInView(
  latest: { turn: Turn; shown: readonly (Item | Group | Thread)[] } | undefined,
  groupOpen: (g: Group) => boolean,
  bg: (id: string) => boolean,
): Set<string> {
  const shown = latest && !latest.turn.end && !latest.turn.cut ? latest.shown : []
  const rows = shown.flatMap((r) => {
    if (r.k !== 'group') return r.k === 'thread' ? [] : [r]
    if (groupOpen(r)) return r.items
    return foldPreview(r, true, bg)?.tools ?? []
  })
  return new Set(rows.flatMap((i) => (i.k === 'tool' && i.call ? [i.id] : [])))
}

// An item as a step of its group: a call, thinking or a background end. A codex approval's own row (no call) is none.
const itemStep = (i: Item): Step | undefined =>
  i.k === 'tool' && i.call
    ? stepOf(i.call, i.result)
    : i.k === 'think'
      ? thinkStep(i.e.text)
      : i.k === 'done' && i.call
        ? doneStep(i.call, i.e)
        : undefined

// cuts: when lane cards came; a fold never spans one, so the card keeps its place among the tools.
// A background end, a subagent's report too, folds with the steps beside it. Service lines back to back fold too.
// Thinking with no call beside it goes once its turn is over.
// last: the transcript's last turn, whose last group is the tail.
// grouped: the human's groupSteps; off, each step is a row of its own.
export function collapse(turn: Turn, cuts: number[] = [], last = false, grouped = true): (Item | Group)[] {
  const keep = (i: Item) =>
    i.k === 'user'
    || i.k === 'shell'
    || i.k === 'msg'
    || i.k === 'bot'
    || i.k === 'q'
    || (i.k === 'done' && !i.call)
    || i.k === 'error'
    || i.k === 'usage_limit'
    || i.k === 'handoff'
    || i.k === 'switch'
    || i.k === 'todos'
    || i.k === 'review'
    || i.k === 'artifact'
    || i.k === 'open'
    || !!planItem(i)
    || (i.k === 'tool' && !!i.call && !!lineAskOf(i.call.name, i.call.input)) // a refused ask still belongs beside the open question
    || !!verdictCall(i)
    || (i.k === 'tool' && /^(effect|say)$/.test(duckActOf(toolName(i)) ?? '')) // duckdock's: never folded
    || (i.k === 'tool' && !!i.ask && !i.decision) // waits for the human: in view
  const cutBetween = (a: Item, b: Item) => cuts.some((c) => c >= tsOf(a) && c < tsOf(b))
  // no turn_start: an import, or the last turn, long and maybe running, whose start is not loaded
  const over = !!turn.end || !!turn.cut || (!turn.started && !last)
  const out: (Item | Group)[] = []
  let run: Item[] = []
  // A running turn's background call whose end has not come: the texts after it say the agent waits, not its answer.
  // A turn that ended keeps its last text below the group: that is the answer (the human, 2026-11-28). A cut turn
  // (no turn_end) still folds it.
  const ended = new Set(turn.items.flatMap((i) => (i.k === 'done' ? [i.e.id] : [])))
  const waits = (i: Item) => i.k === 'tool' && !!i.call && endsLate(i.call.input) && !ended.has(i.id)
  const calls = (i: Item) => i.k === 'tool' && !!i.call
  const fold = (all: Item[]) => {
    const items = grouped && over && !all.some(calls) ? all.filter((i) => i.k !== 'think') : all
    // The streamed answer is already below the group. Keep it there when its event arrives.
    const end = !turn.end && items.some(waits) ? items.length : items.findLastIndex((i) => !!itemStep(i)) + 1
    const inside = items.slice(0, end),
      steps = inside.flatMap((i) => itemStep(i) ?? [])
    if (!grouped || steps.length < FOLD_MIN) return void out.push(...items)
    const key = inside.find((i) => !!itemStep(i))!.seq
    out.push({ k: 'group', seq: items[0]!.seq, key, items: inside, steps, tail: false }, ...items.slice(end))
  }
  const flush = () => {
    // Only background ends after the last text: it is the answer, so it stays in view and they fold below it.
    const below = run.findLastIndex((i) => i.k === 'text') + 1,
      rest = run.slice(below)
    const apart = below > 0 && !rest.some((i) => calls(i) || i.k === 'think') && (!!turn.end || !run.some(waits))
    if (apart) (fold(run.slice(0, below)), fold(rest))
    else fold(run)
    run = []
  }
  for (const i of turn.items) {
    if (run.length && cutBetween(run.at(-1)!, i)) flush()
    keep(i) ? (flush(), out.push(i)) : run.push(i)
  }
  flush()
  const end = out.at(-1)
  if (last && end?.k === 'group') end.tail = true
  return grouped ? foldService(out, cutBetween) : out
}

function foldService(shown: (Item | Group)[], cutBetween: (a: Item, b: Item) => boolean): (Item | Group)[] {
  const runs: (Item | Group | Service[])[] = []
  for (const i of shown) {
    const prev = runs.at(-1)
    if (!isService(i)) runs.push(i)
    else if (Array.isArray(prev) && !cutBetween(prev.at(-1)!, i)) prev.push(i)
    else runs.push([i])
  }
  return runs.flatMap((r) => {
    if (!Array.isArray(r)) return [r]
    if (r.length < FOLD_MIN) return r
    const seq = r[0]!.seq
    return [{ k: 'group' as const, seq, key: seq, items: r, steps: [], tail: false }]
  })
}

// Each turn's shown items with the board runs folded (placeRuns): a run's Thread at its last member.
export const foldThreads = <T extends Item | Group>(shown: T[][], runs: ReadonlyMap<number, BoardRun>) =>
  placeRuns<T, Thread>(
    shown,
    runs,
    (i) => (i.k === 'group' ? undefined : i.k === 'tool' ? (i.call?.seq ?? i.seq) : i.seq),
    (run, all): Thread => {
      const items = all.filter((i): i is T & Item => i.k !== 'group') // all: a group is no member
      return { k: 'thread', seq: items[0]!.seq, run, items }
    },
  )

export const toolName = (x: Tool) => (x.call ? x.call.name : x.ask.tool)

// The call as stepOf takes it: an approval's tool and input before the call comes.
export const callOf = (x: Tool) => x.call ?? { name: toolName(x), input: x.ask?.input }

// An item's events with a part not shown (omittedOf): a line each under it.
export const omittedIn = (i: Item) =>
  omittedOf(...(i.k === 'tool' ? [i.call, i.result] : [i.e, i.k === 'shell' ? i.end : undefined]))

export const duration = (turn: Turn) => (turn.end?.ts ?? turn.last) - turn.start

// What opens a shown item (a frontend's opened set), a space each: an item's by its seq (rowKey), a thread's by its
// seq, a group's by its key (its first member opens alone), a user item's context line apart from its pastes (ctxKey),
// a plan mirror's block apart from its comment's pastes (planKey, the TUI's).
export type OpenKey = `${'s' | 't' | 'g' | 'c' | 'p' | 'l'}:${number}`
export const rowKey = (seq: number): OpenKey => `s:${seq}`
export const openKey = (i: Item | Group | Thread): OpenKey =>
  i.k === 'thread' ? `t:${i.seq}` : i.k === 'group' ? `g:${i.key}` : rowKey(i.seq)
export const ctxKey = (i: Item): OpenKey => `c:${i.seq}`
export const planKey = (i: Item): OpenKey => `p:${i.seq}`
// The lane's ticket line, one in a chat.
export const TASK_KEY: OpenKey = 'l:0'
// A user event's context in two parts: what hostd put first (a hand-off, a note, shell runs), and the snapshots of
// its tags, which hostd appends (hostd/sessions/refs.ts refsBlock); each one empty when the context has none. The block
// starts a line and ends the context: a hand-off that quotes its head (indented, after a speaker) splits nothing.
const REFS_OPEN = `${REFS_HEAD}\n<duckdock-message>\n`
export const ctxParts = (ctx: string) => {
  const at = ctx.lastIndexOf(REFS_OPEN)
  return at < 0 || (at > 0 && ctx[at - 1] !== '\n') || !ctx.endsWith('</duckdock-message>')
    ? { head: ctx, refs: '' }
    : { head: ctx.slice(0, at).trimEnd(), refs: ctx.slice(at) }
}

// Where a lane card goes, by its time: before the first turn (n -1); in turn n before its shown item j (j = the items'
// count: after them, Infinity: after its footer); after all turns (n = their count: an untimed card, or no turns).
export function cardAt(ts: number, turns: readonly Turn[], shown: readonly (readonly (Item | Group | Thread)[])[]) {
  if (!Number.isFinite(ts) || !turns.length) return { n: turns.length, j: 0 }
  const n = turns.findLastIndex((x) => turnFrom(x) <= ts)
  if (n < 0) return { n, j: 0 }
  if (ts >= (turns[n]!.end?.ts ?? Infinity)) return { n, j: Infinity }
  const j = shown[n]!.findIndex((x) => tsOf(x) > ts)
  return { n, j: j < 0 ? shown[n]!.length : j }
}

// True once hostd broadcast the real user event matching an optimistic send: never while attachments are still
// uploading, and never on a relay/board event or a different message from another client.
export const pendingMatched = (
  events: readonly SessionEvent[],
  p: { text: string; baseSeq: number; uploading: boolean; attsCount: number },
) =>
  !p.uploading
  && events.some(
    (e) =>
      e.type === 'user'
      && e.seq > p.baseSeq
      && !e.origin
      && e.text === p.text
      && (e.images?.length ?? 0) + (e.files?.length ?? 0) === p.attsCount,
  )

// Messages from other chats still held for this chat's human, oldest first: hostd's waiting rule, an auto one aside.
export const heldMessages = (events: SessionEvent[]) => waiting(events).filter((e) => !e.auto)

// Composer history: the human's own sent texts in a chat, newest first. ↑ on the first line, ↓ on the last, step
// through them (recall: index 0 the newest; -1 the draft). null: the key stays the textarea's (a line to move to, or
// nothing further back or forward).
export const sentTexts = (events: SessionEvent[]) =>
  events.flatMap((e) => (e.type === 'user' && !e.origin && !e.alarm ? [e.text] : [])).reverse()
export function recall(n: number, i: number, up: boolean, row: number, rows: number): number | null {
  if (up ? row > 0 : row < rows - 1) return null
  const j = Math.max(-1, Math.min(n - 1, i + (up ? 1 : -1)))
  return j === i ? null : j
}
