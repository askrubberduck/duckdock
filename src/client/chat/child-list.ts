// A chat's children in one list (the app's chip over the composer, the TUI's /subs and its status line): its subchats
// and asides (/btw), its agent's subagents (its Agent calls in the loaded events, its agent tasks; with the Labs'
// subagents, a Workflow too) and its checkers, by group, each with its state. Commands and scripts are not children:
// running.ts has them.
import { t, tn, type MsgKey } from '../../i18n/index.ts'
import { flights } from '../../lib/cache.ts'
import { goesOn, midTurn, ranModel, type BgTask, type Session, type SessionEvent } from '../../protocol.ts'
import { tokens } from '../format.ts'
import { hideSubs } from '../scope.ts'
import { isAgentTool } from '../store.ts'
import type { Client } from '../types.ts'
import { checkOf, subchatAsks } from './children.ts'
import { agentNow, agentUses, agentWho, hiddenTool, stepOf, withWho } from './steps.ts'
import { headText, isWorkflow, modelName, note, runs, subagentHead } from './subagents.ts'
import { endsLate } from './transcript.ts'

export type ChildState = 'asks' | 'failed' | 'running' | 'done'
const ORDER: ChildState[] = ['asks', 'failed', 'running', 'done']
// A child's row: a chat (a subchat, an aside, a checker), or a subagent: its call (absent: a task whose call is not
// loaded), its task, its status (a call cut with its turn: stopped), its text and step as its row shows them. at: its
// start, the order within its state.
export type ChildRow =
  | { kind: 'sub' | 'check'; s: Session; state: ChildState; at: number }
  | {
      kind: 'agent'
      id: string
      call?: string
      task?: BgTask
      status: BgTask['status']
      text: string
      step: string
      state: ChildState
      at: number
      endedAt?: number
    }
type ChildGroup = { kind: 'subs' | 'agents' | 'checks'; rows: ChildRow[] }

// A chat child's state: it asks (an approval, a first task held for Deliver), failed, works, or is done.
const sessionState = (s: Session): ChildState =>
  subchatAsks(s) ? 'asks' : s.status === 'error' ? 'failed' : midTurn(s.status) || goesOn(s) ? 'running' : 'done'
const stateOf = (status: BgTask['status']): ChildState =>
  status === 'running' ? 'running' : status === 'failed' ? 'failed' : 'done'

type Call = Extract<SessionEvent, { type: 'tool_call' }>
type Progress = Extract<SessionEvent, { type: 'progress' }>
// The subagents of chat s in its loaded events es. native (host: whose model list names the
// models): a row heads with its model and duckdock's route, and a Workflow is one. A call in the running turn works
// till its result (a background one's: the second, chat/transcript.ts endsLate) or while its task does; one cut with its
// turn is done.
function agentsOf(s: Session, es: SessionEvent[], native?: { host: string }) {
  const name = (m: string) => (native ? modelName(s, native.host, m) : m),
    rs = native ? runs() : undefined,
    by = native ? ranModel(es, s) : undefined
  const tasks = (s.tasks ?? []).filter((x) => x.kind === 'agent')
  const byCall = new Map(tasks.flatMap((x) => (x.tool ? [[x.tool, x] as const] : [])))
  const results = new Map<string, boolean>(), // a call's result: failed or not; a background one's, its second
    late = new Set<string>(), // a background call that gave its placeholder result
    kids = new Map<string, Call[]>(),
    steps = new Map<string, Progress>(),
    toks = new Map<string, number>() // a call's tokens, its latest report's
  for (const e of es) {
    if (rs) note(rs, e)
    if (e.type === 'tool_call' && endsLate(e.input)) late.add(e.id)
    if (e.type === 'tool_result') {
      if (late.delete(e.id) && !e.isError) continue // a refused launch is its end
      results.set(e.id, e.isError)
    } else if (e.type === 'progress') {
      if (e.text) steps.set(e.parent, e)
      if (e.tokens) toks.set(e.parent, e.tokens)
    } else if (e.type === 'tool_call' && e.parent && !hiddenTool(e.name)) {
      const xs = kids.get(e.parent)
      if (xs) xs.push(e)
      else kids.set(e.parent, [e])
    }
  }
  const turn = midTurn(s.status) ? (es.findLast((e) => e.type === 'turn_start')?.seq ?? 0) : Infinity
  const out: (ChildRow & { kind: 'agent' })[] = [],
    shown = new Set<string>()
  for (const e of es) {
    if (e.type !== 'tool_call' || e.parent || !(isAgentTool(e.name) || (native && isWorkflow(e.name)))) continue
    const task = byCall.get(e.id),
      failed = results.get(e.id)
    if (task) shown.add(task.id)
    const head = rs && subagentHead(e, name, rs.ran.get(e.id), by, rs.routes.get(e.id))
    const calls = kids.get(e.id) ?? [],
      step = steps.get(e.id)
    const used = toks.get(e.id),
      uses = [tn('count.toolUses', agentUses(calls.length, step)), used && t('sub.tokens', { n: tokens(used) })]
        .filter(Boolean)
        .join(' · '),
      status: BgTask['status'] = task
        ? task.status
        : failed !== undefined
          ? failed
            ? 'failed'
            : 'completed'
          : e.seq >= turn
            ? 'running'
            : 'stopped',
      state = stateOf(status),
      now = state === 'running' ? agentNow(step, calls.at(-1)) : ''
    out.push({
      kind: 'agent',
      id: e.id,
      call: e.id,
      task,
      status,
      state,
      at: task?.startedAt ?? e.ts,
      endedAt: task?.endedAt,
      ...(head
        ? {
            text: headText(head),
            step: [head.route, uses, isWorkflow(e.name) && now].filter(Boolean).join(' · '),
          }
        : {
            text: withWho(agentWho(e.input) ?? task?.name ?? task?.agentType, stepOf(e).title),
            step: [uses, now].filter(Boolean).join(' · '),
          }),
    })
  }
  for (const x of tasks)
    if (!shown.has(x.id))
      out.push({
        kind: 'agent',
        id: x.tool ?? x.id, // its call's, as its call's row: a hide holds once the call loads
        call: x.tool,
        task: x,
        status: x.status,
        state: stateOf(x.status),
        at: x.startedAt,
        endedAt: x.endedAt,
        text: withWho(by && name(by), withWho(x.name ?? x.agentType, x.description)),
        step: '',
      })
  return out
}

const rank = (a: ChildRow, b: ChildRow) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.at - a.at
// A child that "Archive finished" takes: done or failed, and not a subchat the human wrote to (Child.own) nor the
// factory's reviewer (its item's next round may use it).
const finished = (r: ChildRow) =>
  (r.state === 'done' || r.state === 'failed') && !(r.kind !== 'agent' && (r.s.child?.own || r.s.itemReviewOf))
type Archived = { done: Session[]; hid: string[]; n: number; error?: unknown }
const archiving = flights<Archived>() // by chat key: a repeat while one runs does nothing
// Archive finished (both frontends): the chats of rows one by one (step: how many are archived), then, all archived,
// the subagents hidden. done: the archived chats, for an Undo; hid: the hidden ids; n: both, the toast's count; error:
// the archive that failed, the rest left as they are.
export function archiveFinished(
  call: Client['call'],
  host: string,
  k: string,
  rows: ChildRow[],
  step: (n: number) => void = () => {},
): Promise<Archived> {
  if (archiving.has(k)) return Promise.resolve({ done: [], hid: [], n: 0 })
  return archiving.run(k, async () => {
    const done: Session[] = []
    try {
      for (const r of rows)
        if (r.kind !== 'agent')
          (await call(host, 'session.archive', { session: r.s.id }), done.push(r.s), step(done.length))
    } catch (error) {
      return { done, hid: [], n: done.length, error }
    }
    const hid = rows.flatMap((r) => (r.kind === 'agent' ? [r.id] : []))
    hideSubs(k, hid)
    return { done, hid, n: done.length + hid.length }
  })
}
// The groups in their order (subchats, subagents, checkers), an empty one left out; each by state (asks, failed,
// running, done), then newest first. hidden: the subagents the human hid one by one (domains/hidden.ts). count: the
// children by state, and waits: the subchat the chat waits on, the chip's text (look.ts childChip); done: what Archive
// finished takes.
export function childList(
  h: { sessions: Session[] },
  chat: Session,
  es: SessionEvent[],
  o: { native?: { host: string }; hidden?: readonly string[] } = {},
) {
  const live = h.sessions.filter((s) => !s.archivedAt),
    chatRow = (kind: 'sub' | 'check') => (s: Session) => ({ kind, s, state: sessionState(s), at: s.createdAt })
  const groups: ChildGroup[] = [
    { kind: 'subs' as const, rows: live.filter((s) => s.parent === chat.id).map(chatRow('sub')) },
    {
      kind: 'agents' as const,
      rows: agentsOf(chat, es, o.native).filter((r) => !o.hidden?.includes(r.id)),
    },
    { kind: 'checks' as const, rows: live.filter((s) => checkOf(s) === chat.id).map(chatRow('check')) },
  ]
    .map((g) => ({ ...g, rows: g.rows.sort(rank) }))
    .filter((g) => g.rows.length)
  const count: Record<ChildState, number> = { asks: 0, failed: 0, running: 0, done: 0 }
  for (const g of groups) for (const r of g.rows) count[r.state]++
  const rows = groups.flatMap((g) => g.rows)
  return {
    groups,
    count,
    done: rows.filter(finished),
    // session.wait: the subchat the chat's turn waits on
    waits: rows.flatMap((r) => (r.kind === 'sub' && r.s.child?.wait ? [r.s] : []))[0],
  }
}
// A group's name
export const CHILD_GROUP = {
  subs: 'tasks.subs',
  agents: 'sub.agents',
  checks: 'sub.checks',
} as const satisfies Record<ChildGroup['kind'], MsgKey>
