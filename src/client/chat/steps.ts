// A transcript step as one row, shared by the app and the TUI: what kind it is (its icon), a title (the agent's own
// description when it gives one), a short preview (command, path, pattern), whether it failed and how, the lines
// it changed and how long it took.
import { t, tn, type MsgKey } from '../../i18n/index.ts'
import { lineOf } from '../../lib/diff.ts'
import { lastStates } from '../../lib/redraw.ts'
import {
  kindOf,
  type ApprovalDecision,
  type Session,
  type SessionEvent,
  type StepKind,
  type TodoItem,
  BOX_TOOL,
  readBoxHead,
  readShut,
  readHeavyHead,
} from '../../protocol.ts'
import { BG_DONE_GLYPH } from '../look.ts'
import { isAgentTool } from '../store.ts'
import { timer } from '../time.ts'
import {
  changeOf,
  diffChange,
  duckActOf,
  duckGlyph,
  duckRow,
  readLines,
  toolArg,
  toolLabel,
  type Change,
  type DuckAct,
  type TicketDid,
} from './tools.ts'

export { type StepKind }
export interface Step {
  kind: StepKind
  title: string
  preview: string
  isError: boolean
  error?: string // a failed step's first output line
  change: Change | null // a file edit's lines; add/del also count a cut patch
  ms?: number // call to result
  done: boolean // its result came
  files?: string[] // a read's: the files it read
  instruction?: string // an instruction file's path (.agents/rules/*.md, AGENTS.md, …)
  fromRead?: true // a skill step recognized from a file read (readNote counts its lines when output exists)
  act?: DuckAct // a duckdock call's (chat/tools.ts)
  on?: string // the other hosts that parts of a command ran on (a chat in the pool), or how many sites were shut to it
  shut?: string[] // what a sandbox's command asked for and the project does not open
  glyph?: string // a duckdock call not failed: its row's mark, its title its verb, its preview what it names
  saw?: string // a duckdock read's not failed: what it read, as its fold says it
  did?: TicketDid // a done write to tickets, as its fold says it
}

type Result = Extract<SessionEvent, { type: 'tool_result' }>

type Call = Extract<SessionEvent, { type: 'tool_call' }>
// A call as stepOf takes it: an approval's tool and input before its call comes.
type CallLike = Pick<Call, 'name' | 'input'> & Partial<Pick<Call, 'kind' | 'locations'>>
const kindIn = (c: CallLike) => c.kind ?? kindOf(c.name)
export const isShell = (c: CallLike) => kindIn(c) === 'shell'
// ToolSearch (loading a deferred tool's schema) is no act of the agent: shown nowhere, counted nowhere.
export const hiddenTool = (name: string) => /^toolsearch$/i.test(name)

// The ids of the calls whose call and result the transcript leaves out. The agent's task list (a todos event) in
// place of its tool's row (a subagent's own stays a step, as does one that failed: its list never applied); it shows
// the last list since a clear in full (lastTodos), earlier ones as one line. And every hiddenTool call.
export function hiddenIds(evs: SessionEvent[]) {
  const failed = new Set(evs.flatMap((e) => (e.type === 'tool_result' && e.isError ? [e.id] : [])))
  return new Set(
    evs.flatMap((e) =>
      e.type === 'tool_call' && (hiddenTool(e.name) || (!e.parent && kindIn(e) === 'todo' && !failed.has(e.id)))
        ? [e.id]
        : [],
    ),
  )
}
export const lastTodos = (evs: SessionEvent[]) => {
  const e = evs.findLast((e) => e.type === 'todos' || e.type === 'cleared')
  return e?.type === 'todos' ? e : undefined
}
export const todoCount = (items: TodoItem[]) => ({
  done: items.filter((x) => x.status === 'done').length,
  total: items.length,
})
// The item in progress: the active one, else the next pending (the human, 2026-11-30).
export const currentTodo = (items: TodoItem[]) =>
  items.find((x) => x.status === 'active') ?? items.find((x) => x.status === 'pending')
// Outside the transcript only while something on it is left.
export const openTodos = (s: Pick<Session, 'todos'>) =>
  s.todos?.some((x) => x.status !== 'done') ? s.todos : undefined
export const TODO_GLYPH: Record<TodoItem['status'], string> = { done: '✓', active: '◐', pending: '☐' }

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
// One row's text: its first non-blank line (\r ends one too), control characters as spaces.
const oneLine = (s: string) =>
  (s.split(/\r\n?|\n/).find((l) => l.trim()) ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').trim()
// A failure's line: the one giving the exit code when there is one (opencode's comes last), else the first (a command's
// progress line in its last state).
const errorLine = (s: string, shell: boolean) =>
  oneLine(s.match(/^.*\bexit(?:ed)?(?: with)? code\b.*$/im)?.[0] ?? (shell ? lastStates(s) : s))

// A running step's title by its kind ("Reading"), never the tool's raw name. An asking or cut step (no result, not
// running) names its edit by the done row's noun, any other by its tool's label.
const LIVE: Partial<Record<StepKind, MsgKey>> = {
  read: 'step.readLive',
  edit: 'step.editLive',
  shell: 'step.shellLive',
  search: 'step.searchLive',
}
const WRITE = /^(write|write_file|write_to_file)$/i
// A read of a skill or an instruction file (agy's read_file, codex, claude): shown as a skill or an instruction.
const SKILL_FILE = /(?:^|[/\\])skills[/\\]([^/\\]+)[/\\]SKILL\.md$/i
const INSTRUCTION_FILE =
  /(?:^|[/\\])(?:\.(?:agents|claude|gemini)[/\\]rules[/\\](.+\.md)|((?:AGENTS|CLAUDE|GEMINI)\.md))$/i

// A call (or, before it comes, an approval's tool and input) with its result once it came: the result's diff, else
// one worked out from the call (an older log, an import). Its preview: the file it works on, at the line its first
// change is ("src/x.ts:42"; several files: each so, comma-separated) for a read or an edit, else what its input says (a search's
// pattern over its directory).
export function stepOf(
  c: CallLike,
  r?: Pick<Result, 'output' | 'isError' | 'diff' | 'patchCut'> & { ts?: number },
  at?: number,
  // without a result: true, it runs (callRuns): a live title; false, it asks or was cut: a neutral one; undefined (the
  // caller does not know: a subagent's latest step, a fold): the done one
  runs?: boolean,
): Step {
  const baseKind = kindIn(c),
    { name, input } = c
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const readPath =
    baseKind === 'read' && (c.locations?.length ?? 0) <= 1
      ? (c.locations?.[0]?.path ?? str(o.file_path) ?? str(o.filePath) ?? str(o.path) ?? str(o.Path))
      : undefined
  const skillFile = readPath ? SKILL_FILE.exec(readPath)?.[1] : undefined
  const instMatch = !skillFile && readPath ? INSTRUCTION_FILE.exec(readPath) : null
  const instruction = instMatch ? (instMatch[1] ?? instMatch[2]) : undefined
  const kind: StepKind = skillFile ? 'skill' : baseKind
  const change = r && !r.isError ? (r.diff ? diffChange(r.diff, r.patchCut) : changeOf(name, input, r.output)) : null
  const skill = kind === 'skill' ? (skillFile ?? str(o.skill) ?? str(o.name)) : undefined
  const act = duckActOf(name),
    duck = act && !r?.isError ? duckRow(name, input, r?.output, runs) : undefined // a failed one: today's row
  // a command as the shell's, its row says where it ran
  const box = BOX_TOOL.test(name),
    ran = box ? readBoxHead(r?.output ?? '') : null
  const shut = box ? readShut(r?.output ?? '') : []
  const on = shut.length
    ? tn('box.shut', shut.length)
    : kind === 'shell' && !box
      ? [...new Set(readHeavyHead(r?.output ?? ''))].join(', ')
      : ''
  const title = duck
    ? duck.verb
    : box
      ? [ran?.host, ran?.sandbox && t('step.sandbox')].filter(Boolean).join(' · ') || t('step.box')
      : oneLine(
          str(o.description)
            ?? skill
            ?? (instruction
              ? t('step.instruction')
              : change
                ? t(change.write ? 'step.write' : 'step.edit')
                : !r && runs !== undefined && kind === 'edit'
                  ? t(
                      WRITE.test(name)
                        ? runs
                          ? 'step.writeLive'
                          : 'step.write'
                        : runs
                          ? 'step.editLive'
                          : 'step.edit',
                    )
                  : !r && runs && LIVE[kind]
                    ? t(LIVE[kind])
                    : kind === 'read' && (r || runs === undefined)
                      ? t('step.read')
                      : toolLabel(name)),
        )
  // each file at its line: its own diff's, else (one file) the only diff's, whatever path that names
  const ls = kind === 'read' || kind === 'edit' ? (c.locations ?? []) : []
  const where = ls
    .map((l) => {
      const line =
        l.line
        ?? lineOf((r?.diff?.find((d) => d.path === l.path) ?? (ls.length === 1 ? r?.diff?.[0] : undefined))?.hunks[0])
      return line ? `${l.path}:${line}` : l.path
    })
    .join(', ')
  const preview = oneLine(
    duck
      ? duck.what
      : kind === 'skill'
        ? (str(o.args) ?? '')
        : instruction
          ? instruction
          : box
            ? (str(o.command) ?? '')
            : kind === 'shell' && str(o.description)
              ? '' // its name says it; the open row shows the command
              : where || change?.path || toolArg(name, input),
  )
  return {
    kind,
    title,
    preview,
    change,
    isError: !!r?.isError,
    done: !!r,
    ...(on && { on }),
    ...(shut.length && { shut }),
    ...(act && { act }),
    ...(duck && { glyph: duckGlyph(name)! }),
    ...(duck?.saw && { saw: duck.saw }),
    ...(duck?.did && { did: duck.did }),
    ...(skillFile && { fromRead: true as const }),
    ...(instruction && { instruction: readPath }),
    ...(kind === 'read' && !instruction && { files: ls.length ? ls.map((l) => l.path) : [readPath ?? preview] }),
    ...(r?.isError && { error: errorLine(r.output, kind === 'shell') }),
    ...(r?.ts !== undefined && at !== undefined && { ms: r.ts - at }),
  }
}

// A read step's line count as its row shows it: none when the agent sent no output (agy's read_file).
export const readNote = (s: Pick<Step, 'kind' | 'isError' | 'fromRead'>, out: string, bad = s.isError) => {
  if ((s.kind !== 'read' && !s.fromRead) || bad) return ''
  const n = readLines(out)
  return n ? tn('tool.read', n) : ''
}

// What a fold's steps did, in words: the tickets they wrote (each act's keys, once; above MAX_KEYS, their count), what
// they read (duckdock's reads, then files, each once), skills, instructions,
// searches, edits, other tools, subagents, commands, subagents' reports ("read 3 files, 1 command", "read DD-1, the
// board, 2 files"). With only thinking or commands' ends in it: that step's name.
const MAX_KEYS = 3
function foldCaption(all: Step[]) {
  const steps = all.filter((s) => !isEnd(s))
  const n = (k: StepKind) => steps.filter((s) => s.kind === k).length
  const files = new Set(steps.flatMap((s) => s.files ?? [])).size,
    skills = new Set(steps.filter((s) => s.kind === 'skill').map((s) => s.title)).size,
    instructions = new Set(steps.flatMap((s) => (s.instruction ? [s.instruction] : []))).size,
    cmds = n('shell'),
    agents = n('agent'),
    reports = all.filter((s) => isEnd(s) && s.kind === 'agent').length,
    saw = [...new Set(steps.flatMap((s) => s.saw ?? []))],
    did = new Map<TicketDid['as'], Set<string>>(),
    other =
      steps.length
      - n('read')
      - n('skill')
      - n('search')
      - n('edit')
      - n('think')
      - cmds
      - agents
      - steps.filter((s) => s.saw || s.did).length // a failed read or write counts as a tool
  for (const s of steps) if (s.did) did.set(s.did.as, new Set([...(did.get(s.did.as) ?? []), ...s.did.keys]))
  return (
    [
      ...[...did].map(([as, keys]) =>
        keys.size > MAX_KEYS ? tn(`fold.${as}Tickets`, keys.size) : `${t(`act.${as}`)} ${[...keys].join(', ')}`,
      ),
      saw.length
        ? t('fold.readOf', { what: [...saw, files && tn('count.files', files)].filter(Boolean).join(', ') })
        : files && tn('fold.read', files),
      skills && tn('fold.skill', skills),
      instructions && tn('fold.instruction', instructions),
      n('search') && tn('fold.search', n('search')),
      n('edit') && tn('fold.edit', n('edit')),
      other && tn('chat.tools', other),
      agents && tn('fold.agent', agents),
      cmds && tn('fold.cmd', cmds),
      reports && tn('fold.report', reports),
    ]
      .filter(Boolean)
      .join(', ') || t(all.some(isEnd) ? 'step.bg' : 'step.thinking')
  )
}

// A run of back-to-back steps (tool calls and thinking) folds into one row from this many on.
export const FOLD_MIN = 2
// A fold's head, the app's and the TUI's: what its steps did (foldCaption), how many failed and the lines they changed.
export const foldHead = (steps: Step[]) => ({
  text: foldCaption(steps),
  failed: steps.filter((s) => s.isError).length,
  add: steps.reduce((n, s) => n + (s.change?.add ?? 0), 0),
  del: steps.reduce((n, s) => n + (s.change?.del ?? 0), 0),
})

// Who an Agent call (or its task) runs: its name (claude's teammates and named subagents), else its subagent type.
export const agentWho = (input: unknown) => {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  return str(o.name) ?? str(o.subagent_type)
}
// An agent's row and a background task's end: a word of their own, not the tool's raw name ("Agent", "Task").
export const doneTitle = (name: string) => t(isAgentTool(name) ? 'step.agent' : 'step.bg')
// A background command's end (a late result, every agent's) as a step: BG_DONE_GLYPH, its command once; a
// fold counts no step for it (its call counts). A failure keeps its line; a success's output shows only opened.
export const doneStep = (call: CallLike, r: Pick<Result, 'output' | 'isError'>): Step => ({
  kind: isAgentTool(call.name) ? 'agent' : 'shell',
  glyph: BG_DONE_GLYPH,
  title: doneTitle(call.name),
  preview: oneLine(
    str((call.input as { description?: unknown } | null)?.description) ?? toolArg(call.name, call.input),
  ),
  isError: r.isError,
  change: null,
  done: true,
  ...(r.isError && { error: errorLine(r.output, isShell(call)) }),
})
const isEnd = (s: Pick<Step, 'glyph'>) => s.glyph === BG_DONE_GLYPH
// An approval's decision that its step's row shows, in err; any other goes into the row's tooltip (the TUI drops it).
export const denied = (d?: ApprovalDecision): d is 'deny' | 'never' => d === 'deny' || d === 'never'
// A subagent start that duckdock's check denied (hostd's subagentWhy): its reason, from "duckdock: ", as the agent's
// hook error carries it (claude's "PreToolUse:Agent hook error: duckdock: …", codex's "Tool call blocked by PreToolUse
// hook: duckdock: …").
const DENIED = /^(?:<tool_use_error>)?(?:[^\n]*\bhook\b[^\n]*?:\s*)?(duckdock: [\s\S]*?)(?:<\/tool_use_error>)?$/
export const deniedBy = (r?: Pick<Result, 'output' | 'isError'>) =>
  r?.isError ? DENIED.exec(r.output.trim())?.[1]?.trim() : undefined
// "who · what", as an agent's row reads.
export const withWho = (who: string | undefined, text: string) => (who ? `${who} · ${text}` : text)

// A running subagent's latest step, as its Agent row shows it (Claude Code's "⎿ Read(src/x.ts)").
const stepLine = (c: CallLike) => {
  const s = stepOf(c)
  return s.preview ? `${s.title} ${s.preview}` : s.title
}
type Progress = Extract<SessionEvent, { type: 'progress' }>
// What a subagent does now: its latest step, a tool call of its own (last) or a progress report; and how many tools it used.
export const agentNow = (step?: Progress, last?: Call) =>
  step && !(last && last.seq > step.seq) ? step.text : last ? stepLine(last) : ''
export const agentUses = (calls: number, step?: Progress) => Math.max(calls, step?.tools ?? 0)
// An Agent call's report that its sub-agent's last text already shows in its card (codex's, claude's forwarded text):
// an open card shows it once.
export const saidBySub = (last: string | undefined, out: string) => !!out && last?.trim() === out.trim()
// An event too large to send left part of it out (`omitted`): session.dump writes that part on the host, for its pager.
export const omittedOf = (...es: (SessionEvent | undefined)[]) => es.filter((e): e is SessionEvent => !!e?.omitted)
// The dump goes once read: hostd only wipes its tmp at start.
export const pagerCmd = (path: string) => [
  'sh',
  '-lc',
  'trap \'rm -f "$1"\' EXIT HUP INT TERM; ${PAGER:-less} "$1"',
  'sh',
  path,
]
export const thinkStep = (text: string): Step => ({
  kind: 'think',
  title: t('step.thinking'),
  preview: oneLine(text),
  isError: false,
  change: null,
  done: true,
})

// A command's end: its time ("3.2s"), a failure's with its mark ("✕ exit 1 · 41.0s"); code null: killed; undefined: a
// failure without one ("✕ 41s").
export const runEnd = (ms: number, ok: boolean, code?: number | null) =>
  ok
    ? timer(ms)
    : `✕ ${code === null ? `${t('shell.killed')} · ` : code !== undefined ? `${t('shell.exit', { code })} · ` : ''}${timer(ms)}`
// A failure's reason as its row shows it: none when it is only the exit code that its end mark shows (code: the mark's;
// undefined: no mark); a line with more text ("Exit code 1: connection refused") stays. errorLine still picks that
// line: the row drops it, not the step.
const ONLY_EXIT = /^\s*exit(?:ed)?(?: with)? code:? (\d+)\s*\.?\s*$/i
export const failReason = (error: string | undefined, code?: number | null) => {
  const m = error === undefined ? null : ONLY_EXIT.exec(error)
  return m && code != null && +m[1]! === code ? undefined : error
}
// A result's output on its row: a success's on demand (the app: hover or focus; the TUI: its row open), a failure's
// always, in err.
export const quietOut = (r: { isError: boolean } | undefined) => !r?.isError
// A failed command's exit code, as its agent words it ("Exit code 1", "exited with code 2").
export const exitCode = (out: string) => {
  const m = /\bexit(?:ed)?(?: with)? code:? (\d+)/i.exec(out)
  return m ? +m[1]! : undefined
}
// A call still running: no result yet in the chat's live turn (live: mid-turn, the latest turn), or carried on by a
// running background task (bg: store.ts taskRuns), its result or not (opencode's background shell has one), and no
// approval still unanswered. A turn_end without the result (an interrupt) ends any other. The app's and the TUI's
// rows: spinner, age, output.
export const callRuns = (
  result: unknown,
  live: boolean,
  { asking = false, bg = false }: { asking?: boolean; bg?: boolean } = {},
) => (bg || (!result && live)) && !asking
// The last n lines of a running command's output (store.ts outputOf), trailing blank ones dropped.
export const liveLines = (tail: string, n: number) => tail.replace(/\s+$/, '').split('\n').slice(-n)
