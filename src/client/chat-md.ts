import { t, tn } from '../i18n/index.ts'
// A chat as one Markdown file (the app's and the TUI's export): its turns as the transcript groups them, rewound
// events left out, thinking left out. chatMarkdown is pure; exportChat reads the events, the caller writes the file.
// hostd sends events redacted, so nothing here redacts.
import { liveEvents } from '../protocol.ts'
import type { ApprovalDecision, Session, SessionEvent, SessionId } from '../protocol.ts'
import { artName } from './artifacts.ts'
import { AGENT_NAME } from './look.ts'
import { allEvents, switchLine } from './store.ts'
import { toolArg, toolLabel } from './tools.ts'
import { callOf, groupTurns, omittedIn, toolName, type Ev, type Item } from './transcript.ts'
import type { HostState } from './types.ts'

interface ChatMeta {
  title: string
  agent: string
  model?: string
  host: string
  workspace?: string
  branch?: string
  at: number // the export's time, ms
  titleOf?: (id: SessionId) => string | undefined // a chat's title, for a handoff's and a fork's line
}

// A fence longer than any run of backticks in s.
const fence = (s: string) => '`'.repeat(Math.max(3, ...(s.match(/`+/g) ?? []).map((x) => x.length + 1)))
const code = (s: string) => {
  const f = '`'.repeat(Math.max(1, ...(s.match(/`+/g) ?? []).map((x) => x.length + 1)))
  return f.length > 1 || s.startsWith('`') || s.endsWith('`') ? `${f} ${s} ${f}` : `${f}${s}${f}`
}
const quote = (s: string) => s.split('\n').map((l) => `> ${l}`.trimEnd())
const output = (out: string) => {
  const f = fence(out)
  return ['<details><summary>' + t('export.output') + '</summary>', '', f, out.trimEnd(), f, '', '</details>']
}
// The local day, as the human's clock says it.
const isoDay = (at: number) => {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
// The file's name: the title's slug and the day.
export const chatFile = (title: string, at: number) =>
  `${
    title
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'chat'
  }-${isoDay(at)}.md`

// A call as one list line: its tool, its argument, the approval's decision.
const callLine = (c: { name: string; input: unknown }, d?: ApprovalDecision) => {
  const arg = toolArg(c.name, c.input).replace(/\s*\n\s*/g, ' ') // a newline in a code span would break the list
  return `- ${code(toolLabel(c.name))}${arg ? ` ${code(arg)}` : ''}${d ? ` · ${t(`decision.${d}`)}` : ''}`
}

// Where a forked chat came from: its own row, or over the first message, which took it (groupTurns).
const forkedFrom = (e: Ev<'forked'>, m: ChatMeta) =>
  quote(
    `↪ ${
      e.fromHost
        ? t('fork.fromHost', { title: e.title ?? e.from, host: e.fromHost })
        : t('fork.from', { title: m.titleOf?.(e.from) || e.from })
    }`,
  )

// An item's lines, a subagent's steps under their call, indented.
function itemLines(i: Item, m: ChatMeta): string[] {
  switch (i.k) {
    case 'user': {
      const e = i.e
      return [
        ...(i.ctx?.fork ? [...forkedFrom(i.ctx.fork, m), ''] : []),
        (e.origin?.body ?? e.text).trimEnd(),
        ...(e.images ?? []).map((x) => t('export.image', { name: x.name ?? x.id })),
        ...(e.files ?? []).map((x) => t('export.file', { name: x.name })),
      ]
    }
    case 'text':
      return [i.e.text.trimEnd()]
    case 'think':
    case 'review':
      return []
    case 'error':
      return quote(`✕ ${i.e.message}`)
    case 'usage_limit':
      return quote(i.e.message)
    case 'notice':
      return quote(i.e.text)
    case 'open':
      return quote(`${t(i.e.by === 'cli' ? 'chat.openAskCli' : 'chat.openAsk')}: ${i.e.url}`)
    case 'artifact':
      return quote(`${t(i.e.doc ? 'chat.artifactDoc' : 'chat.artifact')} ${artName(i.e)} (${i.e.path})`)
    case 'handoff': {
      const e = i.e
      return e.type === 'forked'
        ? forkedFrom(e, m)
        : quote(`↪ ${t('handoff.to', { title: m.titleOf?.(e.to) || e.to, agent: AGENT_NAME[e.agent] })}`)
    }
    case 'switch': {
      const e = i.e
      return quote(
        e.type === 'branch_switch'
          ? switchLine(e)
          : e.type === 'moved'
            ? t('move.line', { host: e.fromHost })
            : e.type === 'cleared'
              ? t('chat.cleared')
              : e.type === 'rewound'
                ? t('fork.line')
                : tn('stop.line', e.tasks, { why: t(`stop.${e.reason}`) }),
      )
    }
    case 'msg':
      return quote(i.e.type === 'message' ? `✉ ${i.e.fromTitle}: ${i.e.text}` : `✉ → ${i.e.toTitle}: ${i.e.text}`)
    case 'q':
      return i.e.questions.flatMap((q, n) => {
        const a = i.end?.answers?.[n]
        return quote(`? ${q.text}${a?.length ? `\n${a.join(', ')}` : ''}`)
      })
    case 'todos':
      return i.fold ? [] : i.e.items.map((x) => `- [${x.status === 'done' ? 'x' : ' '}] ${x.text}`)
    case 'shell':
      return [
        // a command of several lines (a heredoc) as a block under its line: a code span cannot hold a newline
        ...(i.e.command.includes('\n')
          ? [`- ${code('$')}`, ...indent([fence(i.e.command), i.e.command, fence(i.e.command)])]
          : [`- ${code(`$ ${i.e.command}`)}`]),
        ...(i.end ? indent(output(i.end.output)) : []),
      ]
    case 'done':
      return [
        callLine(i.call ?? { name: i.e.id, input: undefined }),
        ...indent(i.e.omitted ? [t('export.notKept')] : output(i.e.output)),
      ]
    case 'tool': {
      const head = callLine({ ...callOf(i), name: toolName(i) }, i.decision)
      const out = omittedIn(i).length ? [t('export.notKept')] : i.result?.output.trim() ? output(i.result.output) : []
      const inner = [...block(i.sub ?? [], m), ...out]
      // a paragraph right under the item's line would join it: a blank line between
      return [head, ...(inner[0] && !/^(- |<)/.test(inner[0]) ? [''] : []), ...indent(inner)]
    }
  }
}
const indent = (ls: string[]) => ls.flatMap((l) => l.split('\n')).map((l) => (l ? `  ${l}` : l))
// Items as paragraphs: list lines (tools) run together, anything else gets a blank line around it.
function block(items: Item[], m: ChatMeta): string[] {
  const out: string[] = []
  let list = false
  for (const i of items) {
    const ls = itemLines(i, m)
    if (!ls.length) continue
    const isList = i.k === 'tool' || i.k === 'shell' || i.k === 'done'
    if (out.length && !(list && isList)) out.push('')
    out.push(...ls)
    list = isList
  }
  return out
}

// Who wrote a user event: the human, else the chat, the feed post's author or the factory hostd relayed it from.
function whoOf(e: Ev<'user'>) {
  const o = e.origin
  if (!o) return t('export.you')
  if (o.kind === 'chat') return o.title
  if (o.kind === 'factory') return t('msg.factory')
  if (o.kind === 'review') return t('export.review')
  const a = o.author
  return a.kind === 'chat'
    ? a.title
    : a.kind === 'remote'
      ? (a.title ?? a.host)
      : a.kind === 'human'
        ? t('export.you')
        : t('msg.factory')
}

export function chatMarkdown(m: ChatMeta, events: SessionEvent[]): string {
  const out = [
    `# ${m.title}`,
    '',
    [m.agent, m.model, m.host, m.workspace, m.branch, isoDay(m.at)].filter(Boolean).join(' · '),
  ]
  for (const turn of groupTurns(liveEvents(events))) {
    let who: string | undefined,
      run: Item[] = []
    const flush = () => {
      const b = block(run, m)
      if (b.length) out.push('', `### ${who}`, '', ...b)
      run = []
    }
    for (const i of turn.items) {
      const w = i.k === 'user' ? whoOf(i.e) : m.agent
      if (w !== who) (flush(), (who = w))
      run.push(i)
    }
    flush()
  }
  return out.join('\n') + '\n'
}

// A chat's export as both frontends save it: its file name and its Markdown, every event read.
export async function exportChat(host: Pick<HostState, 'name' | 'sessions'>, s: Session) {
  const at = Date.now()
  const md = chatMarkdown(
    {
      title: s.title,
      agent: AGENT_NAME[s.agent],
      model: s.model,
      host: host.name,
      workspace: s.workspace.name,
      branch: s.workspace.branch ?? undefined,
      at,
      titleOf: (id) => host.sessions.find((x) => x.id === id)?.title,
    },
    await allEvents(host.name, s.id),
  )
  return { name: chatFile(s.title, at), md }
}
