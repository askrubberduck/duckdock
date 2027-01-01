// What runs in a chat now, one line each, counted on the line above its composer (TUI and app): background shell tasks
// and its workspace's running run scripts (by title, else id; script: the id). Newest first; scripts last, as hostd
// gives no start time for them. Its children (subchats, subagents, checkers) are not here: chat/child-list.ts has them.
// inView: the calls the transcript shows now (chat/transcript.ts callsInView); a command whose row shows there is not here.
import { traitsOf } from '../agents.ts'
import { tn, type MsgKey } from '../i18n/index.ts'
import type { BgTask, Session } from '../protocol.ts'
import { current } from './events.ts'
import { onScreen, rows, setOutput, state, taskList, taskRuns, type Key } from './store.ts'

// text: its description; task: its background task; script: its id
export interface RunLine {
  kind: 'bash' | 'script'
  text: string
  startedAt?: number
  task?: string
  script?: string
}
type Kind = RunLine['kind']
// The kinds in the order the line and the tasks' groups name them.
const KINDS = ['bash', 'script'] as const satisfies Kind[]
const COUNT = {
  bash: 'run.commands',
  script: 'run.scripts',
} as const satisfies Record<Kind, MsgKey>
// A group's name in the tasks
export const GROUP = {
  bash: 'tasks.commands',
  script: 'tasks.scripts',
} as const satisfies Record<Kind, MsgKey>
// The line above the composer: text, the kinds counted with the verb by the last number, plural for two kinds or more
// ("1 command · 1 script running", «1 команда · 1 скрипт работают»); total, the same as one count (a phone's); since, the
// oldest start (scripts have none); scripts, only scripts run.
export function summary(all: RunLine[]) {
  const n = { bash: 0, script: 0 }
  for (const x of all) n[x.kind]++
  const parts = KINDS.filter((k) => n[k]).map((k) => tn(COUNT[k], n[k])),
    last = n[KINDS.findLast((k) => n[k]) ?? 'bash'],
    starts = all.flatMap((x) => (x.startedAt === undefined ? [] : [x.startedAt]))
  return {
    text: all.length ? tn('run.running', parts.length > 1 ? Math.max(2, last) : last, { what: parts.join(' · ') }) : '',
    total: all.length ? tn('run.running', all.length, { what: tn('run.tasks', all.length) }) : '',
    since: starts.length ? Math.min(...starts) : undefined,
    scripts: n.script === all.length,
  }
}

export function runningOf(
  s: Session,
  scripts: { name: string; title?: string }[],
  inView: ReadonlySet<string> = new Set(),
): RunLine[] {
  return [
    ...(s.tasks ?? [])
      .filter((x) => x.kind === 'bash' && x.status === 'running' && !(x.tool && inView.has(x.tool)))
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((x): RunLine => ({ kind: 'bash', task: x.id, startedAt: x.startedAt, text: x.description })),
    ...scripts.map((x): RunLine => ({ kind: 'script', script: x.name, text: x.title ?? x.name })),
  ]
}

// The tasks (TUI /tasks, the app's popover): what runs, by kind in KINDS' order (an empty kind has no group), newest
// first; then the ended background commands, newest first, under one fold. A row is a background command (task), else
// a script (line).
export interface Detail {
  id: string
  kind: Kind
  text: string
  task?: BgTask
  line?: RunLine
}
const startOf = (d: Detail) => d.task?.startedAt ?? d.line?.startedAt ?? -Infinity
export function tasksOf(s: Session, lines: RunLine[]) {
  const all: Detail[] = [
    ...taskList(s)
      .filter((task) => task.kind === 'bash')
      .map((task) => ({ id: task.id, kind: 'bash' as const, text: task.description, task })),
    ...lines
      .filter((x) => !x.task)
      .map((line) => ({ id: `script ${line.script}`, kind: line.kind, text: line.text, line })),
  ]
  const live = all.filter((x) => !x.task || x.task.status === 'running').sort((a, b) => startOf(b) - startOf(a))
  const groups = KINDS.map((kind) => ({ kind, rows: live.filter((x) => x.kind === kind) })).filter((g) => g.rows.length)
  return {
    groups,
    // the tasks' title: its rows counted ("1 command · 1 script"), with commands the line leaves to the transcript
    head: groups.map((g) => tn(COUNT[g.kind], g.rows.length)).join(' · '),
    ended: all.filter((x) => x.task && x.task.status !== 'running'),
  }
}

// The picked task's output (TUI /tasks, the app's popover): read now, then every 2 s. An ended task's tail can land
// after its status (hostd says stopped before the agent stops), so it is read till two answers in a row match, at
// most SETTLE_READS times. The caller's effect reruns on the status, on outputRev (the agent moved the output file,
// claude's task_notification) and on a reconnect, and its cleanup drops the late answers of the run it ends.
const SETTLE_READS = 5
export function pollTask(task: Pick<BgTask, 'status'>, read: () => Promise<string>, show: (text: string) => void) {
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

// A running command's open row on screen (TUI, app), for an agent that sends no output of it (AgentTraits.callFile): its
// last lines asked for every 2 s while the chat is seen, so hostd reads nothing for a chat nobody looks at. Refused till
// the agent named the file, and by an older hostd: no lines then. Its cleanup ends it.
export function followCall(k: Key | null | undefined, id: string) {
  const r = rows().find((x) => x.key === k)
  if (!k || !r || !traitsOf(r.session.agent).callFile) return
  if (!state.events.get(k)?.some((e) => e.type === 'tool_call' && e.id === id && e.kind === 'shell')) return
  return pollTask(
    { status: 'running' },
    async () => {
      if (taskRuns(k, id)) setOutput(k, id, '') // moved to the background: the tasks show its output
      if (!current || !onScreen(k) || taskRuns(k, id)) throw new Error('nothing to read')
      return (await current.call(r.host.name, 'session.taskOutput', { session: r.session.id, task: id })).text
    },
    (text) => text && setOutput(k, id, text), // empty: the file went just before the result
  )
}
