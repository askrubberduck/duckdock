// What runs in a chat now, one line each, for the strip above its composer (TUI and app): background shell tasks,
// subagents (Agent calls running in the turn, claude's background ones, codex's sub-agents) and its workspace's
// running run scripts (by title, else id; script: the id). Newest first; scripts last, as hostd gives no start time for them.
// inView: the calls the transcript shows now (transcript.ts callsInView); a command whose row shows there is not here.
import { tn } from '../i18n/index.ts'
import { midTurn, type BgTask, type Session, type SessionEvent } from '../protocol.ts'
import { agentNow, agentUses, agentWho, hiddenTool, stepOf, withWho } from './steps.ts'
import { isAgentTool, taskList } from './store.ts'

// task: its background task; call: an agent's Agent call
export interface RunLine {
  kind: 'bash' | 'agent' | 'script'
  text: string
  startedAt?: number
  task?: string
  call?: string
  script?: string
}
// The strip: three lines, then "+N more".
export const strip = (xs: RunLine[]) => ({ lines: xs.slice(0, 3), more: Math.max(0, xs.length - 3) })

type Call = Extract<SessionEvent, { type: 'tool_call' }>
type Progress = Extract<SessionEvent, { type: 'progress' }>
export function runningOf(
  s: Session,
  es: SessionEvent[],
  scripts: { name: string; title?: string }[],
  inView: ReadonlySet<string> = new Set(),
): RunLine[] {
  const tasks = (s.tasks ?? []).filter((x) => x.status === 'running')
  const byCall = new Map(tasks.flatMap((x) => (x.tool ? [[x.tool, x] as const] : [])))
  const answered = new Set<string>(),
    kids = new Map<string, Call[]>(),
    steps = new Map<string, Progress>()
  for (const e of es) {
    if (e.type === 'tool_result') answered.add(e.id)
    else if (e.type === 'progress') steps.set(e.parent, e)
    else if (e.type === 'tool_call' && e.parent && !hiddenTool(e.name))
      kids.set(e.parent, [...(kids.get(e.parent) ?? []), e])
  }
  // A background one is running while its task is; one in the running turn until its result (an interrupted turn's
  // never comes).
  const turn = midTurn(s.status) ? (es.findLast((e) => e.type === 'turn_start')?.seq ?? 0) : Infinity
  const out: (RunLine & { at: number })[] = [],
    shown = new Set<string>()
  for (const e of es) {
    if (e.type !== 'tool_call' || e.parent || !isAgentTool(e.name)) continue
    const task = byCall.get(e.id)
    if (!task && (answered.has(e.id) || e.seq < turn)) continue
    if (task) shown.add(task.id)
    const calls = kids.get(e.id) ?? [],
      step = steps.get(e.id)
    const text = [
      `◐ ${withWho(agentWho(e.input) ?? task?.name ?? task?.agentType, stepOf(e).title)}`,
      tn('count.toolUses', agentUses(calls.length, step)),
      agentNow(step, calls.at(-1)),
    ]
    out.push({
      kind: 'agent',
      task: task?.id,
      call: e.id,
      at: task?.startedAt ?? e.ts,
      text: text.filter(Boolean).join(' · '),
    })
  }
  for (const x of tasks)
    if (!shown.has(x.id) && !(x.kind === 'bash' && x.tool && inView.has(x.tool)))
      out.push({
        kind: x.kind,
        task: x.id,
        at: x.startedAt,
        startedAt: x.startedAt,
        text: `${x.kind === 'bash' ? '⧗' : '◐'} ${withWho(x.name ?? x.agentType, x.description)}`,
      })
  out.sort((a, b) => b.at - a.at)
  return [
    ...out.map(({ at: _, ...x }) => x),
    ...scripts.map((x): RunLine => ({ kind: 'script', script: x.name, text: `▶ ${x.title ?? x.name}` })),
  ]
}

// The details (TUI /tasks, the app's popover): the chat's background tasks, ended ones too, then the rest of what runs
// (agents in the turn, scripts) as the strip has them. id: where a click on a strip line lands (detailId).
interface Detail {
  id: string
  task?: BgTask
  line?: RunLine
}
export const detailId = (x: RunLine) => x.task ?? (x.call ? `call ${x.call}` : `script ${x.script}`)
export const detailsOf = (s: Session, lines: RunLine[]): Detail[] => [
  ...taskList(s).map((task) => ({ id: task.id, task })),
  ...lines.filter((x) => !x.task).map((line) => ({ id: detailId(line), line })),
]

// The picked task's output (TUI /tasks, the app's popover): read now, then every 2 s. An ended task's tail can land
// after its status (hostd says stopped before the agent stops), so it is read till two answers in a row match, at
// most SETTLE_READS times. The caller's effect reruns on the status, on outputRev (the agent moved the output file,
// claude's task_notification) and on a reconnect, and its cleanup drops the late answers of the run it ends.
const SETTLE_READS = 5
export function pollTask(task: BgTask, read: () => Promise<string>, show: (text: string) => void) {
  const ended = task.status !== 'running'
  let live = true,
    reads = 0,
    last: string | undefined
  const tick = () => {
    reads++
    if (ended && reads >= SETTLE_READS) clearInterval(timer)
    read().then(
      (text) => {
        if (!live) return
        show(text)
        if (ended && text === last) clearInterval(timer)
        last = text
      },
      () => {},
    )
  }
  const timer = setInterval(tick, 2000)
  tick()
  return () => ((live = false), clearInterval(timer))
}
