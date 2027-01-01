// Claude Code's tool rows: an MCP tool's display name, and a file change's lines; what an approval would do.
import { t, tn, type MsgKey } from '../../i18n/index.ts'
import { applyPatch, content, hunk, lineOf as hunkLine, unified } from '../../lib/diff.ts'
import {
  bareToolName,
  canAutoAnswerApproval,
  CODEX_PLAN,
  createdKeys,
  isGated,
  MCP_LAYERS,
  proposedKey,
  type ApprovalDecision,
  type Disputed,
  type FactoryItem,
  type FactoryWrite,
  type FileDiff,
  type Hunk,
  type McpLayer,
  type Session,
  type SessionEvent,
  type SessionId,
  type TicketBefore,
  type UserOrigin,
  waitOf,
} from '../../protocol.ts'
import { summary } from '../format.ts'
import type { Role } from '../look.ts'
import { rows } from '../store.ts'
import { trackerLabel } from '../tickets/links.ts'
import type { Client } from '../types.ts'
import { uploaded } from './attach.ts'

// mcp__server__tool → "server - tool (MCP)".
export const toolLabel = (name: string) => {
  const m = /^mcp__(.+?)__(.+)$/.exec(name)
  return m ? `${m[1]} - ${m[2]} (MCP)` : name
}

// A table by a duckdock tool's bare name (bareToolName, any agent's spelling): its entry, undefined for any other tool.
const byBare =
  <T>(table: Record<string, T>) =>
  (name: string) => {
    const n = bareToolName(name)
    return n !== undefined && Object.hasOwn(table, n) ? table[n] : undefined
  }
// The approval question of duckdock's own dispatcher tools (mcp/mcp.ts), in app and TUI alike.
export const duckdockAsk = byBare({
  factory_enqueue: 'ap.factoryEnqueue',
  ticket_edit: 'ap.ticketEdit',
  kit_save: 'ap.kitSave',
  mcp_relay_put: 'ap.mcpRelay',
  device_open: 'ap.device',
  device_act: 'ap.device',
} as const)
// An approval's question, its head in every place it shows (DD-55): the app's card and strip, the TUI's transcript block.
const QUESTION: Record<string, 'ap.bash' | 'ap.edit' | 'ap.web' | 'ap.plan'> = {
  ExitPlanMode: 'ap.plan',
  [CODEX_PLAN]: 'ap.plan',
  Bash: 'ap.bash',
  run_command: 'ap.bash',
  Write: 'ap.edit',
  Edit: 'ap.edit',
  MultiEdit: 'ap.edit',
  NotebookEdit: 'ap.edit',
  WebFetch: 'ap.web',
  WebSearch: 'ap.web',
}
// A ticket_edit read for its question names its ticket and sums up the edit: "Edit DD-74? description · Jira +1 −0";
// the tracker only after a field (an edit that changes nothing: "Edit DD-74?").
export const approvalQuestion = (a: { tool: string; input: unknown; before?: TicketBefore }) => {
  const ed = ticketEditOf(a)
  if (ed) {
    const fields = [ed.title !== undefined && t('ap.ticketTitleField'), ed.body && t('ap.ticketBodyField')].filter(
        Boolean,
      ),
      what = fields.length && ed.tracker ? [...fields, trackerLabel(ed.tracker)] : fields
    return [t('ap.ticketEditOf', { key: ed.key }), what.join(' · '), ed.body && `+${ed.body.add} −${ed.body.del}`]
      .filter(Boolean)
      .join(' ')
  }
  const { tool } = a,
    k = duckdockAsk(tool) ?? (Object.hasOwn(QUESTION, tool) ? QUESTION[tool] : undefined)
  if (k === 'ap.device') return t(k, { name: String((a.input as Record<string, unknown> | null)?.device ?? '') })
  if (k === 'ap.mcpRelay') {
    // hostd knows no name of its own host: the chat's host is the one the card stands in
    const o = (a.input && typeof a.input === 'object' ? a.input : {}) as Record<string, unknown>,
      name = String(o.name ?? ''),
      was = wasOf(o)
    if (o.remove === true) return t('ap.mcpRelayRemove', { name })
    return was ? t('ap.mcpRelayReplace', { name, layer: t(LAYER[was.layer]) }) : t('ap.mcpRelay', { name })
  }
  return k ? t(k) : t('ap.tool', { tool })
}

// duckdock's own tools (mcp/mcp.ts) by what a call does, in the app and the TUI alike (DD-171, DD-172). say: words to other
// chats (#, the board: board/board.ts boardSayOf) or to the factory (⚡: factorySayOf), an outgoing bubble; effect: a write
// outside the chat, a verb row with its key that never folds; ticket: a write to tickets, a verb row that folds, its
// keys in the fold's head (did); read: a verb row that folds. factory_ask and
// factory_verdict are not here: they keep their cards. glyph: its row's mark, the app's and the TUI's.
export type DuckAct = 'say' | 'effect' | 'ticket' | 'read'
const DUCK = byBare<{ act: DuckAct; glyph: string }>({
  feed_post: { act: 'say', glyph: '#' },
  ticket_create: { act: 'ticket', glyph: '＋' },
  ticket_edit: { act: 'ticket', glyph: '✎' },
  ticket_move: { act: 'ticket', glyph: '→' },
  ticket_comment: { act: 'ticket', glyph: '✎' },
  ticket_link: { act: 'ticket', glyph: '⇄' },
  session_start: { act: 'effect', glyph: '↗' },
  feed_read: { act: 'read', glyph: '≡' },
  ticket_get: { act: 'read', glyph: '≡' },
  ticket_search: { act: 'read', glyph: '≡' },
  session_list: { act: 'read', glyph: '≡' },
  session_read: { act: 'read', glyph: '≡' },
  review_read: { act: 'read', glyph: '≡' },
  factory_result: { act: 'say', glyph: '⚡' },
  factory_dispute: { act: 'say', glyph: '⚡' },
  factory_propose: { act: 'say', glyph: '⚡' },
  factory_already: { act: 'effect', glyph: '≡' },
  factory_blocked: { act: 'effect', glyph: '‖' },
  factory_enqueue: { act: 'effect', glyph: '⚙' },
  mcp_relay_put: { act: 'effect', glyph: '⚙' },
  memory_save: { act: 'effect', glyph: '✎' },
  memory_forget: { act: 'effect', glyph: '✎' },
  chat_find: { act: 'read', glyph: '≡' },
  bot_look: { act: 'read', glyph: '≡' },
  bot_say: { act: 'effect', glyph: '↗' },
  bot_answer: { act: 'effect', glyph: '↗' },
  mcp_relay_list: { act: 'read', glyph: '≡' },
})
// What a call wrote to tickets (none yet: it waits at the factory gate): the act (act.<as>, fold.<as>Tickets) and their keys.
export type TicketDid = { as: 'create' | 'edit' | 'move' | 'comment' | 'link'; keys: string[] }
export const duckActOf = (name: string) => DUCK(name)?.act
export const duckGlyph = (name: string) => DUCK(name)?.glyph

export const firstLine = (s: string) => (s.split('\n').find((l) => l.trim()) ?? '').trim()
const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
// A duckdock call's verb row: its verb, what it names (its keys link, tickets/links.ts) and, a read's, what a fold says
// it read (saw). A create's keys are its result's (createdKeys). No output yet: a running call's (runs) verb in its live
// form, an asking or cut one's (runs false) its tool's label; runs undefined (not known): the done verb.
export function duckRow(
  name: string,
  input: unknown,
  output?: string,
  runs?: boolean,
): { verb: string; what: string; saw?: string; did?: TicketDid } | undefined {
  const tool = DUCK(name) && bareToolName(name)
  if (!tool) return undefined
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const s = (k: string) => (typeof o[k] === 'string' ? (o[k] as string).trim() : '')
  const v = (done: MsgKey, live: MsgKey) =>
    output !== undefined || runs === undefined ? t(done) : runs ? t(live) : toolLabel(name)
  const key = s('key'),
    at = (...xs: string[]) => xs.filter(Boolean).join(' '),
    did = (as: TicketDid['as'], keys = key ? [key] : []) =>
      keys.length && output !== undefined && !isGated(output) ? { did: { as, keys } } : {}
  switch (tool) {
    case 'ticket_get':
      return { verb: v('act.read', 'act.readLive'), what: key, saw: key || t('act.saw.ticket') }
    case 'ticket_search':
      return { verb: v('act.search', 'act.searchLive'), what: s('query'), saw: t('act.saw.tickets') }
    case 'feed_read':
      return { verb: v('act.boardRead', 'act.boardReadLive'), what: s('ticket'), saw: t('act.saw.board') }
    case 'session_list':
      return { verb: v('act.sessionList', 'act.sessionListLive'), what: '', saw: t('act.saw.chats') }
    case 'session_read': {
      const id = s('session')
      return {
        verb: v('act.sessionRead', 'act.sessionReadLive'),
        what: rows().find((r) => r.session.id === id)?.session.title || id,
        saw: t('act.saw.chat'),
      }
    }
    case 'review_read':
      return { verb: v('act.reviewRead', 'act.reviewReadLive'), what: '', saw: t('act.saw.review') }
    case 'ticket_create': {
      const keys = createdKeys(output ?? '')
      const items = Array.isArray(o.items) ? (o.items as { ref?: unknown; title?: unknown }[]) : []
      return {
        verb: v('act.create', 'act.createLive'),
        what: items
          .map((x) => at(keys.get(String(x?.ref)) ?? '', typeof x?.title === 'string' ? x.title : ''))
          .join(' · '),
        ...did('create', [...keys.values()]),
      }
    }
    case 'ticket_edit':
      return { verb: v('act.edit', 'act.editLive'), what: at(key, s('title')), ...did('edit') }
    case 'ticket_move':
      return {
        verb: v('act.move', 'act.moveLive'),
        what: at(key, s('state') && `→ ${t(`act.state.${s('state') === 'done' ? 'done' : 'started'}`)}`),
        ...did('move'),
      }
    case 'ticket_comment':
      return { verb: v('act.comment', 'act.commentLive'), what: at(key, firstLine(s('text'))), ...did('comment') }
    case 'ticket_link': {
      const by = list(o.blockedBy),
        rel = list(o.relates),
        un = list(o.unlink)
      return {
        verb: v('act.link', 'act.linkLive'),
        what: [
          key,
          by.length && t('act.blockedBy', { keys: by.join(', ') }),
          rel.length && t('act.relates', { keys: rel.join(', ') }),
          un.length && t('act.unlink', { keys: un.join(', ') }),
        ]
          .filter(Boolean)
          .join(' · '),
        ...((by.length > 0 || rel.length > 0) && did('link')),
      }
    }
    case 'session_start':
      return { verb: v('act.start', 'act.startLive'), what: at(s('ticket'), s('agent') && `· ${s('agent')}`) }
    case 'factory_already':
      return {
        verb: v('act.already', 'act.alreadyLive'),
        what: at(s('ref'), firstLine(s('evidence')) && `· ${firstLine(s('evidence'))}`),
      }
    case 'factory_blocked':
      return { verb: v('act.blocked', 'act.blockedLive'), what: firstLine(s('why')) }
    case 'factory_enqueue':
      return { verb: v('act.enqueue', 'act.enqueueLive'), what: key }
    case 'mcp_relay_list':
      return { verb: v('act.relayList', 'act.relayListLive'), what: '', saw: t('act.saw.relay') }
    case 'mcp_relay_put':
      return {
        verb: o.remove === true ? v('act.relayRemove', 'act.relayRemoveLive') : v('act.relayPut', 'act.relayPutLive'),
        what: s('name'),
      }
    case 'memory_save':
      return { verb: v('act.remember', 'act.rememberLive'), what: firstLine(s('text')) }
    case 'memory_forget':
      return { verb: v('act.forget', 'act.forgetLive'), what: `#${String(o.id ?? '')}` }
    case 'chat_find':
      return { verb: v('act.find', 'act.findLive'), what: s('query'), saw: t('act.saw.own') }
    case 'bot_look':
      return { verb: v('act.look', 'act.lookLive'), what: '', saw: t('act.saw.projects') }
    case 'bot_say':
    case 'bot_answer': {
      const id = s('chat'),
        answers = tool === 'bot_answer'
      return {
        verb: answers ? v('act.answer', 'act.answerLive') : v('act.tell', 'act.tellLive'),
        what: at(
          rows().find((r) => r.session.id === id)?.session.title || id,
          `· ${firstLine(answers ? (Array.isArray(o.answers) ? o.answers.flat().join(', ') : '') : s('text'))}`,
        ),
      }
    }
    case 'feed_post': // its own row, while it waits for its approval
      return { verb: v('act.post', 'act.postLive'), what: firstLine(s('text')) }
    default: // words to the factory, the same
      return { verb: t('fsay.to'), what: '' }
  }
}

// What a line chat says to the factory (factorySayOf, DD-172): what it is (label), the chat's ticket or the one it
// proposed (key), a title, its text and, a dispute's, its criterion and the verdict the factory told the chat
// (UserOrigin's dispute).
export interface FactorySay {
  label: string
  key?: string
  title?: string
  text: string
  criterion?: string
  verdict?: Disputed['verdict']
}
export function factorySayOf(
  c: { name: string; input: unknown; seq: number },
  evs: readonly SessionEvent[],
  output = '',
): FactorySay | undefined {
  const tool = DUCK(c.name)?.act === 'say' ? bareToolName(c.name) : undefined
  if (!tool?.startsWith('factory_')) return undefined
  const o = (c.input && typeof c.input === 'object' ? c.input : {}) as Record<string, unknown>
  const s = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : '')
  const origins = evs.flatMap((e) =>
    e.type === 'user' && e.origin?.kind === 'factory' ? [{ seq: e.seq, o: e.origin }] : [],
  )
  const key = origins.findLast((x) => x.seq < c.seq && x.o.ticket)?.o.ticket
  const body = (text: string, title?: string) => ({ text: text.trim(), ...(title && { title }) })
  if (tool === 'factory_result') {
    const [head = '', ...rest] = s('text').trim().split('\n')
    return { label: t('fsay.result'), ...(key && { key }), ...body(rest.join('\n'), head.replace(/^#+\s*/, '').trim()) }
  }
  if (tool === 'factory_propose') {
    const k = proposedKey(output)
    return { label: t('fsay.propose'), ...(k && { key: k }), ...body(s('prompt'), s('title').trim()) }
  }
  const criterion = s('criterion'),
    verdict = origins.find((x) => x.seq > c.seq && x.o.dispute?.criterion === criterion)?.o.dispute?.verdict
  return {
    label: t('fsay.dispute', { id: criterion }),
    ...(key && { key }),
    ...body(s('why')),
    criterion,
    ...(verdict && { verdict }),
  }
}
// Where a dispute stands, as its bubble's pill: its verdict once the factory told the chat; waits only while the chat's
// item (the lane's, hostd's dispute wait) has it open; else none (a dispute a move cleared, or lost).
export const disputeState = (p: FactorySay, item?: Pick<FactoryItem, 'waits'>) =>
  p.criterion === undefined
    ? undefined
    : p.verdict
      ? p.verdict === 'keep'
        ? ('kept' as const)
        : ('dropped' as const)
      : item && waitOf(item, 'dispute')?.criterion === p.criterion
        ? ('waits' as const)
        : undefined

// An MCP call's arguments as Claude Code shows them: key: value, ….
export const toolArg = (name: string, input: unknown) =>
  name.startsWith('mcp__') && input && typeof input === 'object'
    ? Object.entries(input)
        .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
        .join(', ')
        .replace(/^(.{60}).+/s, '$1…')
    : summary(input)

// A factory builder's factory_ask call (claude's mcp__duckdock__ name, codex's duckdock.): what it asks (the
// agent's text: untrusted), its options too.
export const lineAskOf = (name: string, input: unknown) => {
  const x =
    bareToolName(name) === 'factory_ask' && input && typeof input === 'object'
      ? (input as { question?: unknown; options?: unknown })
      : undefined
  const options = Array.isArray(x?.options)
    ? (x.options as { label?: unknown; description?: unknown }[])
        .filter((o) => typeof o?.label === 'string')
        .map((o) => ({
          label: o.label as string,
          ...(typeof o.description === 'string' && { description: o.description }),
        }))
    : []
  return x && typeof x.question === 'string' ? { question: x.question, ...(options.length && { options }) } : undefined
}
// A reviewer's factory_verdict call: each criterion's id, pass and evidence, and its notes (the agent's: untrusted).
export const verdictCallOf = (name: string, input: unknown) => {
  const x =
    bareToolName(name) === 'factory_verdict' && input && typeof input === 'object'
      ? (input as { criteria?: unknown; notes?: unknown })
      : undefined
  const cs = Array.isArray(x?.criteria)
    ? (x.criteria as { id?: unknown; pass?: unknown; evidence?: unknown }[])
    : undefined
  return cs?.length && cs.every((c) => c && typeof c.id === 'string' && typeof c.pass === 'boolean')
    ? {
        criteria: cs.map((c) => ({
          id: c.id as string,
          pass: c.pass as boolean,
          evidence: typeof c.evidence === 'string' ? c.evidence : '',
        })),
        notes: typeof x!.notes === 'string' ? x!.notes : '',
      }
    : undefined
}
// A builder's factory_dispute call: the criterion's id and why (the agent's: untrusted).
export const disputeCallOf = (name: string, input: unknown) => {
  const x =
    bareToolName(name) === 'factory_dispute' && input && typeof input === 'object'
      ? (input as { criterion?: unknown; why?: unknown })
      : undefined
  return x && typeof x.criterion === 'string' && typeof x.why === 'string'
    ? { criterion: x.criterion, why: x.why }
    : undefined
}
// A chat's open factory_ask, if it asks: its latest call not refused (an error result: one was open already).
// One with no result yet only when none succeeded.
export const lineCall = (events: SessionEvent[]) => {
  const failed = new Map(events.flatMap((e) => (e.type === 'tool_result' ? [[e.id, e.isError] as const] : [])))
  const asks = events.filter(
    (e): e is Extract<SessionEvent, { type: 'tool_call' }> => e.type === 'tool_call' && !!lineAskOf(e.name, e.input),
  )
  return asks.findLast((e) => failed.get(e.id) === false) ?? asks.findLast((e) => !failed.has(e.id))
}
// Its answer, the line's next message to the builder (UserOrigin's reply): the human's text.
export const lineReplyOf = (o: UserOrigin | undefined) => (o?.kind === 'factory' && o.reply ? o.body : undefined)

// n: the file's line number (the new one for + and context, the old one for -), 0 when unknown.
interface DiffLine {
  k: '+' | '-' | ' '
  n: number
  s: string
}
// capped: lines is the start of a longer patch (add/del still count all of it). line: where its first change is.
// files: a change of several files, each its own (lines and the counts are all of them together). part: a file of
// those cut short: its add/del count only the lines shown, its whole totals unknown.
export interface Change {
  path: string
  line?: number
  write: boolean
  capped: boolean
  part?: true
  add: number
  del: number
  lines: DiffLine[]
  files?: Change[]
}
// A change's file as its header names it: "src/x.ts:42".
export const changeAt = (ch: Change) => (ch.line ? `${ch.path}:${ch.line}` : ch.path)

// An older Edit result quotes the edited file with `cat -n`: the line holding the new text's first line.
function lineOf(out: string, first: string) {
  for (const l of out.split('\n')) {
    const m = /^\s*(\d+)[\t→](.*)$/.exec(l)
    if (m && m[2] === first) return +m[1]!
  }
  return 0
}

// Hunks' +/-/context lines, numbered from their starts (0: a hunk that numbers none).
const walk = (hs: Hunk[]): DiffLine[] =>
  hs.flatMap((h) => {
    let o = h.oldStart,
      n = h.newStart
    const known = !!(o || n),
      at = (x: number) => (known ? x : 0)
    return h.lines.flatMap((l): DiffLine[] => {
      const s = l.slice(1)
      return l[0] === '+'
        ? [{ k: '+', n: at(n++), s }]
        : l[0] === '-'
          ? [{ k: '-', n: at(o++), s }]
          : l[0] === ' '
            ? [{ k: ' ', n: at((o++, n++)), s }]
            : []
    })
  })

// A tool_result's diff as one change: its files' lines in turn, their paths joined; several files each as its own
// too (files). cut: the whole diff's totals, when the hunks are only its start. A file cut short is capped, its
// add/del what is shown of it (only the whole diff's totals are known).
export function diffChange(ds: FileDiff[], cut?: { add: number; del: number }): Change {
  const lines = walk(ds.flatMap((d) => d.hunks)),
    add = lines.filter((l) => l.k === '+').length,
    del = lines.filter((l) => l.k === '-').length
  const capped = (!!cut && (cut.add !== add || cut.del !== del)) || ds.some((d) => d.cut),
    line = ds.length === 1 ? hunkLine(ds[0]!.hunks[0]) : undefined
  return {
    path: ds.map((d) => d.path).join(', '),
    ...(line && { line }),
    write: ds.every((d) => d.write),
    capped,
    add: cut && capped ? cut.add : add,
    del: cut && capped ? cut.del : del,
    lines,
    ...(ds.length > 1 && { files: ds.map((d) => ({ ...diffChange([d]), ...(d.cut && { part: true as const }) })) }),
  }
}

// A change worked out from the call alone (an older log's, an import's, an approval's), for a result with no diff:
// Claude's Edit/MultiEdit/Write, codex's changes with a unified diff as the result, a codex-style patch (apply_patch).
// opencode spells them edit/write { filePath, oldString, newString, content }, and apply_patch { patchText }.
const SPELLED: Record<string, string> = { edit: 'Edit', write: 'Write', multiedit: 'MultiEdit' }
export function changeOf(name: string, input: unknown, output = ''): Change | null {
  const raw = (input ?? {}) as Record<string, unknown>
  const o: Record<string, unknown> = {
    ...raw,
    file_path: raw.file_path ?? raw.filePath,
    old_string: raw.old_string ?? raw.oldString,
    new_string: raw.new_string ?? raw.newString,
  }
  name = SPELLED[name] ?? name
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
  const text = str(o.patchText) ?? (name === 'apply_patch' ? (str(o.input) ?? str(input)) : undefined)
  if (text !== undefined && /^\*\*\* Begin Patch/m.test(text)) {
    const fs = applyPatch(text)
    return { ...diffChange(fs), path: fs[0]?.path ?? '', write: false }
  }
  const paths = Array.isArray(o.changes) ? (o.changes as { path?: unknown }[]).flatMap((c) => str(c?.path) ?? []) : []
  const path = str(o.file_path) ?? str(o.path) ?? paths.join(', ')
  let hs: Hunk[]
  const write = name === 'Write'
  if (write && str(o.content) !== undefined) {
    const lines = str(o.content)!
      .replace(/\n$/, '')
      .split('\n')
      .map((s, i): DiffLine => ({ k: ' ', n: i + 1, s }))
    return { path, write, capped: false, add: lines.length, del: 0, lines }
  } else if (name === 'Edit' && str(o.old_string) !== undefined)
    hs = [hunk(str(o.old_string)!, str(o.new_string) ?? '', lineOf(output, (str(o.new_string) ?? '').split('\n')[0]!))]
  else if (name === 'MultiEdit' && Array.isArray(o.edits))
    hs = (o.edits as Record<string, unknown>[]).map((e) => hunk(str(e.old_string) ?? '', str(e.new_string) ?? ''))
  else if (name === 'Edit' && Array.isArray(o.changes)) {
    hs = unified(output).flatMap((f) => f.hunks)
    // an older log's codex change: an added or deleted file's content, not a diff
    const kind =
      (o.changes as { kind?: unknown }[]).length === 1
        ? (o.changes as { kind?: { type?: unknown } | string }[])[0]!.kind
        : undefined
    const k = typeof kind === 'string' ? kind : kind?.type
    if (!hs.length && output && !output.startsWith('--- ') && (k === 'add' || k === 'delete'))
      hs = content(output, k === 'add' ? '+' : '-')
  } else return null
  return { ...diffChange([{ path, hunks: hs }]), write: false }
}

// Read's result numbers its lines ("    12→text"); the count of those, else of all lines.
export const readLines = (out: string) => {
  if (!out) return 0
  const ls = out.replace(/\n$/, '').split('\n')
  return ls.filter((l) => /^\s*\d+[\t→]/.test(l)).length || ls.length
}

// Approvals (the app's card, the TUI's prompt): what the request would do.
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
// A codex rename: the path it leaves, then the one it takes.
const renamed = (c: Record<string, unknown>, path: string) => {
  const to = str((c.kind as { move_path?: unknown } | undefined)?.move_path)
  return to ? `${path} → ${to}` : path
}
// A codex command approval's network ask: input.network { host, protocol }, as a URL.
export function askNetwork(input: unknown): string | undefined {
  const n = (input as { network?: { host?: unknown; protocol?: unknown } } | null)?.network
  return str(n?.host) && `${str(n?.protocol) ?? 'https'}://${str(n?.host)}`
}
// The file changes an approval would make, each as a diff: codex's changes [{ path, kind, diff }] (a unified diff; an
// added or deleted file's diff is its content), one input.diff for them all, or claude's Edit/Write/MultiEdit input.
export function askChanges(tool: string, input: unknown): Change[] {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  // A change with no diff (cut whole for transport) still shows its path, unless one input.diff covers them all.
  const cs = Array.isArray(o.changes)
    ? (o.changes as Record<string, unknown>[]).filter((c) => c && (str(c.diff) || (!str(o.diff) && str(c.path))))
    : []
  if (cs.length)
    return cs.map((c) => {
      const diff = str(c.diff) ?? '',
        path = renamed(c, str(c.path) ?? '')
      if (!diff) return { path, write: false, capped: false, add: 0, del: 0, lines: [] }
      const ch = changeOf('Edit', { changes: [{ path }] }, diff)
      if (ch?.lines.length) return { ...ch, path }
      const kind = str(c.kind) ?? str((c.kind as { type?: unknown } | undefined)?.type)
      const k = kind === 'delete' ? '-' : '+',
        lines = diff
          .replace(/\n$/, '')
          .split('\n')
          .map((s, i) => ({ k, n: i + 1, s }) as const)
      return {
        path,
        write: false,
        capped: false,
        add: k === '+' ? lines.length : 0,
        del: k === '-' ? lines.length : 0,
        lines,
      }
    })
  const ch = str(o.diff)
    ? changeOf('Edit', { ...o, changes: Array.isArray(o.changes) ? o.changes : [] }, str(o.diff))
    : changeOf(tool, input)
  if (ch && !ch.path) ch.path = /^\+\+\+ b\/(.+)$/m.exec(str(o.diff) ?? '')?.[1] ?? '' // a bare diff names its file in its header
  return ch?.lines.length ? [ch] : []
}
// A ticket_edit's ask with the ticket hostd read for it (approval_request.before): its title before and after when it
// changes, and its description's change, the unchanged lines at either end folded as an Edit's. None without before
// (the read failed): the ask shows its input.
const FOLD = 3 // unchanged lines kept either side of a change, as lib/diff.ts's context
export function ticketEditOf(a: { tool: string; input: unknown; before?: TicketBefore }) {
  const b = a.before,
    o = (a.input ?? {}) as { title?: unknown; body?: unknown }
  if (!b || bareToolName(a.tool) !== 'ticket_edit') return undefined
  const title = typeof o.title === 'string' && o.title.trim() !== b.title ? o.title.trim() : undefined
  const next = typeof o.body === 'string' && o.body !== b.body ? o.body : undefined
  const whole =
    next === undefined
      ? undefined
      : diffChange([{ path: t('ap.ticketBody', { key: b.key }), hunks: [hunk(b.body, next, 1)] }])
  const folded = whole ? next!.split('\n').length - whole.lines.filter((l) => l.k !== '-').length : 0 // the new lines left out at the ends
  // An unchanged run inside, past FOLD lines either side, as one line saying how many it folds (no number, no mark).
  const lines: DiffLine[] = []
  for (let i = 0; whole && i < whole.lines.length;) {
    let j = i
    while (j < whole.lines.length && whole.lines[j]!.k === ' ') j++
    if (j - i > 2 * FOLD + 1)
      lines.push(
        ...whole.lines.slice(i, i + FOLD),
        { k: ' ', n: 0, s: tn('ap.ticketFolded', j - i - 2 * FOLD) },
        ...whole.lines.slice(j - FOLD, j),
      )
    else lines.push(...whole.lines.slice(i, Math.max(j, i + 1)))
    i = Math.max(j, i + 1)
  }
  const body: Change | undefined = whole && { ...whole, lines, line: undefined, write: false }
  return { key: b.key, tracker: b.tracker, was: b.title, title, body, folded }
}
// A write batch's row (FactoryWrite), in app and TUI alike: an edit as a ticket_edit's question shows it (its ticket as
// read at the proposal), anything else its target and the agent's text (untrusted: shown, never rendered).
export const writeEditOf = (w: FactoryWrite) =>
  w.op === 'edit' && w.was
    ? ticketEditOf({
        tool: 'duckdock_ticket_edit',
        input: w.args,
        before: { key: w.args.key!, title: w.was.title, body: w.was.body },
      })
    : undefined
export function writeText(w: FactoryWrite): { target: string; text: string } {
  const a = w.args
  if (w.op === 'create')
    return {
      target: a.items!.map((x) => x.title).join(' · '),
      text: a
        .items!.map((x) =>
          [`${x.ref}: ${x.title}${x.parent ? ` (${x.parent})` : ''}`, x.body.trim()].filter(Boolean).join('\n'),
        )
        .join('\n\n'),
    }
  const text =
    w.op === 'comment'
      ? a.text!
      : w.op === 'move'
        ? `→ ${a.state}`
        : w.op === 'link'
          ? [
              a.blockedBy?.length && `blocked by ${a.blockedBy.join(', ')}`,
              a.relates?.length && `relates ${a.relates.join(', ')}`,
              a.unlink?.length && `unlink ${a.unlink.join(', ')}`,
            ]
              .filter(Boolean)
              .join('; ')
          : [a.title !== undefined && a.title, a.body].filter((x) => x !== undefined && x !== false).join('\n\n')
  return { target: `${a.key}${w.parts?.length ? ` · ${w.parts.join(', ')}` : ''}`, text }
}
// The request as text when it changes no file: its command, a bare string, its files, else its input as JSON.
export function askWhat(input: unknown, tool = '') {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  if (bareToolName(tool) === 'mcp_relay_put') return relayLines(o)
  if (duckdockAsk(tool) === 'ap.device') return deviceLines(o)
  const files = Array.isArray(o.files) ? o.files.filter((f): f is string => typeof f === 'string') : []
  return (
    str(o.command)
    ?? str(o.CommandLine)
    ?? (typeof input === 'string' ? input : files.length ? files.join('\n') : JSON.stringify(input, null, 2))
  )
}

// An mcp_relay_put's ask, as hostd shows it: its command line, each env line (a secret only by its ${secret:…}: hostd
// refuses a value), its repos.
// A word with a space, a quote or a backslash comes quoted (JSON's), so the line reads as the args go.
const quote = (w: string) => (w && !/[\s"'\\]/.test(w) ? w : JSON.stringify(w))
const cmdLine = (o: Record<string, unknown>) =>
  [typeof o.command === 'string' ? o.command : '', ...list(o.args)].map(quote).join(' ')
// was: the server of that name the put replaces or shadows, in its layer (hostd's ask input)
const LAYER = {
  host: 'ap.mcpLayerHost',
  group: 'ap.mcpLayerGroup',
  kit: 'ap.mcpLayerKit',
} as const satisfies Record<McpLayer, string>
const wasOf = (o: Record<string, unknown>) => {
  const w = o.was && typeof o.was === 'object' ? (o.was as Record<string, unknown>) : undefined,
    layer = MCP_LAYERS.find((l) => l === w?.layer)
  return w && layer ? { ...w, layer } : undefined
}
const relayLines = (o: Record<string, unknown>) => {
  const was = wasOf(o),
    old = was ? [t('ap.mcpRelayWas', { line: cmdLine(was) })] : []
  if (o.remove === true) return old.join('\n')
  const env = o.env && typeof o.env === 'object' ? Object.entries(o.env as Record<string, unknown>) : [],
    repos = list(o.repos)
  return [
    cmdLine(o),
    ...old,
    ...env.map(([k, v]) => `env: ${k} = ${quote(String(v))}`),
    `${t('mcp.repos')}: ${repos.includes('*') ? t('mcp.allShort') : repos.join(', ')}`,
  ].join('\n')
}

// A device call's ask: what hostd knows of it first. The agent's own words are in quotes, on one line each: they cannot
// pass for hostd's.
const deviceLines = ({ device: _, description, element, do: act, ...rest }: Record<string, unknown>) =>
  [
    [act, element].filter(Boolean).join(' '),
    description !== undefined && `${t('ap.deviceWhy')}: ${JSON.stringify(description)}`,
    ...Object.entries(rest).map(([k, v]) => `${k}: ${JSON.stringify(v)}`),
  ]
    .filter(Boolean)
    .join('\n')

export { planOf } from '../../protocol.ts'
// A plan's steps: its top-level numbered items, else its top-level bullets.
const planSteps = (plan: string) => plan.match(/^\d+[.)]\s/gm)?.length ?? plan.match(/^[-*+]\s/gm)?.length ?? 0
// A plan's leading # heading goes to its head (planHead), so the body drops it; its "Plan:" goes, as the head says it.
// A ## or lower heading is a section, and stays.
function planDoc(plan: string): { title?: string; body: string } {
  const m = /^\s*#[ \t]+(.+?)[ \t#]*(?:\r?\n|$)/.exec(plan)
  if (!m) return { body: plan }
  const title = m[1]!
    .replace(/^(plan|план)(?!\p{L})\s*[:—–-]?\s*/iu, '')
    // the head is plain text: code, emphasis and strike marks go, a snake_case word keeps its _
    .replace(/(`+)(.+?)\1|(\*\*?|~~)(.+?)\3|(?<![\p{L}\d])(__?)(.+?)\5(?![\p{L}\d])/gu, (...g) => g[2] ?? g[4] ?? g[6])
  return { ...(title && { title }), body: plan.slice(m[0].length) }
}
// A plan block's head, one for every plan: "Plan" with its step count, and its outcome once answered (approved: this chat
// runs it; handed off: the chat of the approval_resolved's to does; denied). name: the plan's own title, for the second
// line. body: the plan less that title.
interface PlanHead {
  title: string
  name?: string
  outcome?: { glyph: string; text: string; role: Role }
  body: string
}
export function planHead(plan: string, ans?: { decision: ApprovalDecision; to?: SessionId; by?: string }): PlanHead {
  const n = planSteps(plan),
    { title, body } = planDoc(plan)
  const outcome = !ans
    ? undefined
    : ans.to
      ? { glyph: '↗', text: t('ap.planHanded'), role: 'text' as const }
      : ans.decision !== 'deny'
        ? { glyph: '✓', text: t('ap.planApproved'), role: 'ok' as const }
        : {
            glyph: '✕',
            text: t(ans.by === 'agent' ? 'perm.withdrawn' : 'ap.planDenied'),
            role: 'muted' as const,
          }
  return {
    title: [t('ap.planTitle'), n && tn('count.steps', n)].filter(Boolean).join(' · '),
    ...(title && { name: title }),
    ...(outcome && { outcome }),
    body,
  }
}
// The chats this one's plans were handed off to: their handoff events show on the plan's block, not as rows.
export const handedTo = (es: readonly SessionEvent[]) =>
  new Set(es.flatMap((e) => (e.type === 'approval_resolved' && e.to ? [e.to] : [])))
// Whether a chat that continues chat `from` began as its plan's hand-off: its mirror block says so, not a "continued
// from" row.
export const planMirror = (es: readonly SessionEvent[], from?: SessionId) =>
  !!from && es.some((e) => e.type === 'user' && e.planFrom === from)
export type PlanAct = 'approve' | 'deny'
// An approval's answer as both frontends offer it: a decision, or stop (deny, and the turn stops: session.approve's
// stop), and the params it sends.
export type Answer = ApprovalDecision | 'stop'
export const answerParams = (a: Answer) =>
  a === 'stop' ? { decision: 'deny' as const, stop: true as const } : { decision: a }
// Each answer's key, in the app's strip and the TUI's prompt (N: never, where the agent names always's scope).
export const ANSWER_KEY: Record<Answer, string> = { allow: 'y', always: 'a', deny: 'n', stop: 's', never: 'N' }
// What its one "Always" offers: session, what the agent grants until its session ends (hostd names it); rule, a rule
// for the host (any request but a plan, a ticket_edit or a human ask, which are always the human's).
export const alwaysOf = (ask: { tool: string; input: unknown; always?: string; human?: true }) => ({
  session: !!ask.always,
  rule: canAutoAnswerApproval(ask),
})
// An approval's answers in order (the TUI's digits): always where it offers one, never only with the agent's scope.
export const answersOf = (ask?: { tool: string; input: unknown; always?: string; human?: true }): Answer[] => {
  const a = ask && alwaysOf(ask)
  return [
    'allow',
    'deny',
    'stop',
    ...(a && (a.session || a.rule) ? (['always'] as const) : []),
    ...(a?.session ? (['never'] as const) : []),
  ]
}
// A plan's answer with the user's text ("": none). approve with it (hostd steers it in); deny with it as the
// reason (a message sent while the plan waits is such a deny: planning goes on), its attachments (atts) with it
// (hostd steers them into that turn), uploaded first so a failed upload leaves the plan waiting. Its hand-off: chat/handoff.ts.
export async function answerPlan(
  call: Client['call'],
  host: string,
  s: Session,
  id: string,
  act: PlanAct,
  text: string,
  atts: Parameters<typeof uploaded>[2] = {},
): Promise<void> {
  const deny = act === 'deny'
  await call(host, 'session.approve', {
    session: s.id,
    id,
    decision: deny ? 'deny' : 'allow',
    ...(text && { message: text }),
    ...(deny && (await uploaded(call, host, atts))),
  })
}
