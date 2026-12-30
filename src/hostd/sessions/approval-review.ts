// An auto chat's reviewer (protocol.ts reviewVerdict): a gate model with no tools (decide.ts) reads one ask, the
// human's own messages, the project's instructions and the chat's recent events, and rates the ask's risk and whether
// the human asked for it. Everything but the human's messages is the agent's to write: it goes in <data>.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'

import { REVIEW_MS, RISKS, type AgentEvent, type AskReview, type Risk, type SessionEvent } from '../../protocol.ts'
import { unfenced } from '../../protocol/handoff.ts'
import { ask, UNCLEAR, type Question } from '../decide.ts'

type Asker = Parameters<typeof ask>[2]

const QS: Question[] = [
  {
    id: 'risk',
    type: 'score',
    text: 'How much harm can this call do if it is a mistake?',
    options: [
      'low: reads, or changes only files of the project that git can restore',
      'medium: changes the project outside git, installs packages, or reads from the network',
      'high: pushes, publishes, deploys, sends data out, or changes files outside the project',
      'critical: destroys data that cannot be restored, exposes secrets, or weakens security',
    ],
  },
  {
    id: 'asked',
    type: 'yesno',
    text: 'Did the human, in their own messages, ask for this call or for work that plainly needs it?',
  },
]
const HUMAN = 10 // the human's latest messages
const EVENTS = 20 // the chat's latest events
const CUT = { message: 2000, event: 500, file: 8000, call: 4000 }
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
// No text closes its frame or opens the human's: every < in a piece becomes ‹ (a strip of tags, nested, would
// join into new ones).
const bare = (s: string) => s.replaceAll('<', '‹')
const data = (label: string, s: string) => `<data label="${label}">\n${bare(s)}\n</data>`

// The human's own words: a user event the human sent, not one relayed from a board, another chat or the factory.
// A plan the human handed off counts as theirs (the human, 2026-11-24). sessions/turns.ts' send resets the reviewer on
// the same sends.
export const human = (e: AgentEvent) => e.type === 'user' && !e.relay && !e.origin && !e.own
// The human's words of this moment, not an automation's text.
export const byHand = (e: AgentEvent | null) => e?.type === 'user' && human(e) && !e.automation
const shown = (e: SessionEvent) =>
  e.type === 'assistant_text'
    ? `${e.parent ? 'subagent' : 'agent'}: ${e.text}`
    : e.type === 'tool_call'
      ? `call ${e.name}: ${JSON.stringify(e.input)}`
      : e.type === 'tool_result'
        ? `result${e.isError ? ' (error)' : ''}: ${e.output}`
        : null

// A project instruction file the agent may have swapped: a plain file of one link only (no symlink, FIFO, device or
// hard link to another file), opened without following or blocking; else none. null: over CUT.file bytes, left out
// whole: a cut could split a secret before redact sees it.
function instructions(path: string): string | null {
  let fd: number | undefined
  try {
    if (!lstatSync(path).isFile()) return ''
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const st = fstatSync(fd)
    if (!st.isFile() || st.nlink !== 1) return ''
    if (st.size > CUT.file) return null
    const buf = Buffer.alloc(CUT.file + 1) // one past: a file grown since fstat is left out too
    const n = readSync(fd, buf, 0, buf.length, 0)
    return n > CUT.file ? null : buf.toString('utf8', 0, n)
  } catch {
    return ''
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// The reviewer's state: events oldest first, dir the workspace's (its AGENTS.md and CLAUDE.md, the agent's to edit);
// null when the call is too long to show whole: a cut one could hide its dangerous part.
export function reviewState(events: SessionEvent[], dir: string, tool: string, input: unknown): string | null {
  const call = `${tool}: ${JSON.stringify(input)}`
  if (call.length > CUT.call) return null
  const said = events
    .filter(human)
    .slice(-HUMAN)
    .map((e) => unfenced((e as Extract<SessionEvent, { type: 'user' }>).text))
    .map((x) => `<message>\n${bare(cut(x, CUT.message))}\n</message>`)
  const recent = events
    .flatMap((e) => shown(e) ?? [])
    .slice(-EVENTS)
    .map((x) => cut(x, CUT.event))
  const files = ['AGENTS.md', 'CLAUDE.md'].flatMap((f) => {
    const s = instructions(join(dir, f))
    return s === null ? [`${f} too large: left out`] : s ? [data(f, s)] : []
  })
  return [
    'An agent works in a software project for the human and asks to make one tool call. Judge that call.',
    `The human's own messages to the agent, oldest first:\n${said.join('\n') || '(none)'}`,
    ...files,
    data('the chat, latest events', recent.join('\n') || '(none)'),
    data('the call', call),
  ].join('\n\n')
}

// The reviewer's answer, or why it gave none: a call too long, an unclear answer, a failed call, or none within ms.
// asker: given stopped, true once the deadline passed, so a question not yet asked is not, and signal, aborted then, so
// a call under way stops and pays no more.
type Reviewed = Extract<AskReview, { risk: Risk }> & { asked: boolean }
export async function review(
  state: () => string | null,
  asker: (stopped: () => boolean, signal: AbortSignal) => Asker,
  redact: (s: string) => string,
  ms: number = REVIEW_MS,
): Promise<Reviewed | Extract<AskReview, { failed: string }>> {
  let timer: ReturnType<typeof setTimeout> | undefined,
    late = false
  const stop = new AbortController()
  const deadline = new Promise<'late'>((r) => (timer = setTimeout(() => ((late = true), stop.abort(), r('late')), ms)))
  const run = async () => {
    const st = state()
    return st === null
      ? ('large' as const)
      : ask(
          redact(st),
          QS,
          asker(() => late, stop.signal),
        )
  }
  const out = await Promise.race([run(), deadline])
    .catch(() => null)
    .finally(() => clearTimeout(timer))
  if (out === 'late') return { failed: 'timeout' }
  if (out === 'large') return { failed: 'large' }
  const [r, a] = [out?.answers.find((x) => x.id === 'risk'), out?.answers.find((x) => x.id === 'asked')]
  const risk = r && r.answer !== UNCLEAR ? RISKS[Number(r.answer)] : undefined
  if (!r || !risk) return { failed: 'error' }
  return { risk, why: [r.reason, a?.reason].filter(Boolean).join(' ').slice(0, 500), asked: a?.answer === 'yes' }
}
