import { applyPatch, content, hunk, lineOf as hunkLine, unified } from '../diff.ts'
import { t, tn, type MsgKey } from '../i18n/index.ts'
// Claude Code's tool rows: an MCP tool's display name, and a file change's lines; what an approval would do.
import {
  bareToolName,
  CODEX_PLAN,
  createdKeys,
  proposedKey,
  implementPlan,
  planOf,
  type ApprovalDecision,
  type Disputed,
  type FactoryItem,
  type FactoryWrite,
  type FileDiff,
  type ProjectId,
  type Hunk,
  type Session,
  type SessionEvent,
  type SessionId,
  type TicketBefore,
  type UserOrigin,
} from '../protocol.ts'
import { TRACKER_NAME } from '../tickets-shared.ts'
import { uploaded } from './attach.ts'
import { rows, summary } from './store.ts'
import type { Client } from './types.ts'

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
// The approval question of duckdock's own dispatcher tools (mcp.ts), in app and TUI alike.
export const duckdockAsk = byBare({
  session_start: 'ap.sessionStart',
  factory_enqueue: 'ap.factoryEnqueue',
  ticket_edit: 'ap.ticketEdit',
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
      what = fields.length && ed.tracker ? [...fields, TRACKER_NAME[ed.tracker]] : fields
    return [t('ap.ticketEditOf', { key: ed.key }), what.join(' · '), ed.body && `+${ed.body.add} −${ed.body.del}`]
      .filter(Boolean)
      .join(' ')
  }
  const { tool } = a,
    k = duckdockAsk(tool) ?? (Object.hasOwn(QUESTION, tool) ? QUESTION[tool] : undefined)
  return k ? t(k) : t('ap.tool', { tool })
}

// duckdock's own tools (mcp.ts) by what a call does, in the app and the TUI alike (DD-171, DD-172). say: words to other
// chats (#, the board: board.ts boardSayOf) or to the factory (⚡: factorySayOf), an outgoing bubble; effect: a write
// outside the chat, a verb row with its key that never folds; read: a verb row that folds. factory_ask and
// factory_verdict are not here: they keep their cards. glyph: its row's mark, the app's and the TUI's.
export type DuckAct = 'say' | 'effect' | 'read'
const DUCK = byBare<{ act: DuckAct; glyph: string }>({
  feed_post: { act: 'say', glyph: '#' },
  ticket_create: { act: 'effect', glyph: '＋' },
  ticket_edit: { act: 'effect', glyph: '✎' },
  ticket_move: { act: 'effect', glyph: '→' },
  ticket_comment: { act: 'effect', glyph: '✎' },
  ticket_link: { act: 'effect', glyph: '⇄' },
  session_start: { act: 'effect', glyph: '↗' },
  feed_read: { act: 'read', glyph: '≡' },
  ticket_get: { act: 'read', glyph: '≡' },
  ticket_search: { act: 'read', glyph: '≡' },
  session_list: { act: 'read', glyph: '≡' },
  session_read: { act: 'read', glyph: '≡' },
  review_read: { act: 'read', glyph: '≡' },
  factory_result: { act: 'say', glyph: '⚡' },
  factory_answer: { act: 'say', glyph: '⚡' },
  factory_dispute: { act: 'say', glyph: '⚡' },
  factory_propose: { act: 'say', glyph: '⚡' },
  factory_revise: { act: 'say', glyph: '⚡' },
  factory_already: { act: 'effect', glyph: '≡' },
  factory_accept_verdict: { act: 'effect', glyph: '✓' },
  factory_enqueue: { act: 'effect', glyph: '⚙' },
  factory_decide: { act: 'effect', glyph: '◇' },
})
export const duckActOf = (name: string) => DUCK(name)?.act
export const duckGlyph = (name: string) => DUCK(name)?.glyph

export const firstLine = (s: string) => (s.split('\n').find((l) => l.trim()) ?? '').trim()
const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
// A duckdock call's verb row: its verb, what it names (its keys link, ticket-links.ts) and, a read's, what a fold says
// it read (saw). A create's keys are its result's (createdKeys). No output yet: a running call's (runs) verb in its live
// form, an asking or cut one's (runs false) its tool's label; runs undefined (not known): the done verb.
export function duckRow(
  name: string,
  input: unknown,
  output?: string,
  runs?: boolean,
): { verb: string; what: string; saw?: string } | undefined {
  const tool = DUCK(name) && bareToolName(name)
  if (!tool) return undefined
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const s = (k: string) => (typeof o[k] === 'string' ? (o[k] as string).trim() : '')
  const v = (done: MsgKey, live: MsgKey) =>
    output !== undefined || runs === undefined ? t(done) : runs ? t(live) : toolLabel(name)
  const key = s('key'),
    at = (...xs: string[]) => xs.filter(Boolean).join(' ')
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
      }
    }
    case 'ticket_edit':
      return { verb: v('act.edit', 'act.editLive'), what: at(key, s('title')) }
    case 'ticket_move':
      return {
        verb: v('act.move', 'act.moveLive'),
        what: at(key, s('state') && `→ ${t(`act.state.${s('state') === 'done' ? 'done' : 'started'}`)}`),
      }
    case 'ticket_comment':
      return { verb: v('act.comment', 'act.commentLive'), what: at(key, firstLine(s('text'))) }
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
      }
    }
    case 'session_start':
      return { verb: v('act.start', 'act.startLive'), what: at(s('ticket'), s('agent') && `· ${s('agent')}`) }
    case 'factory_already':
      return {
        verb: v('act.already', 'act.alreadyLive'),
        what: at(s('ref'), firstLine(s('evidence')) && `· ${firstLine(s('evidence'))}`),
      }
    case 'factory_accept_verdict':
      return {
        verb:
          o.revert === true
            ? v('act.revert', 'act.revertLive')
            : o.accept === false
              ? v('act.sendBack', 'act.sendBackLive')
              : v('act.accept', 'act.acceptLive'),
        what: firstLine(s('note')),
      }
    case 'factory_enqueue':
      return { verb: v('act.enqueue', 'act.enqueueLive'), what: key }
    case 'factory_decide':
      return {
        verb: v('act.decide', 'act.decideLive'),
        what: at(s('subject'), s('verdict'), firstLine(s('reason')) && `· ${firstLine(s('reason'))}`),
      }
    case 'feed_post': // its own row, while it waits for its approval
      return { verb: v('act.post', 'act.postLive'), what: firstLine(s('text')) }
    default: // words to the factory, the same
      return { verb: t('fsay.to'), what: '' }
  }
}

// What a line chat says to the factory (factorySayOf, DD-172), as its bubble: what it is (label), the chat's ticket or
// the one it proposed (key), a title, its text's first FOLD_LINES lines up to FOLD_CHARS (more: the rest folds) and,
// a dispute's, its criterion and the verdict the factory told the chat (UserOrigin's dispute).
const FOLD_LINES = 3,
  FOLD_CHARS = 400,
  TITLE_CHARS = 160
export interface FactorySay {
  label: string
  key?: string
  title?: string
  text: string
  lines: string[]
  more: boolean
  criterion?: string
  verdict?: Disputed['verdict']
}
const capped = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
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
  const body = (text: string, title?: string) => {
    const ls = text.split('\n').filter((l) => l.trim()),
      head = ls.slice(0, FOLD_LINES).join('\n'),
      cut = head.length > FOLD_CHARS
    return {
      text,
      lines: (cut ? capped(head, FOLD_CHARS) : head).split('\n').filter(Boolean),
      more: cut || ls.length > FOLD_LINES || (!!title && title.length > TITLE_CHARS),
      ...(title && { title: capped(title, TITLE_CHARS) }),
    }
  }
  if (tool === 'factory_result') {
    const [head = '', ...rest] = s('text').trim().split('\n')
    return { label: t('fsay.result'), ...(key && { key }), ...body(rest.join('\n'), head.replace(/^#+\s*/, '').trim()) }
  }
  if (tool === 'factory_answer') return { label: t('fsay.answer'), ...(key && { key }), ...body(s('text')) }
  if (tool === 'factory_propose') {
    const k = proposedKey(output)
    return { label: t('fsay.propose'), ...(k && { key: k }), ...body(s('prompt'), s('title').trim()) }
  }
  if (tool === 'factory_revise')
    return { label: t('fsay.revise', { n: String(o.decision ?? '?'), verdict: s('verdict') }), ...body(s('why')) }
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
// item (the lane's, hostd's FactoryItem.dispute) has it open; else none (a dispute a move cleared, or lost).
export const disputeState = (p: FactorySay, item?: Pick<FactoryItem, 'dispute'>) =>
  p.criterion === undefined
    ? undefined
    : p.verdict
      ? p.verdict === 'keep'
        ? ('kept' as const)
        : ('dropped' as const)
      : item?.dispute?.criterion === p.criterion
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

// A factory builder's factory_ask call (claude's mcp__duckdock__ name, codex's duckdock.): whom it asks, and what (the
// agent's text: untrusted), its options too.
export const lineAskOf = (name: string, input: unknown) => {
  const x =
    bareToolName(name) === 'factory_ask' && input && typeof input === 'object'
      ? (input as { to?: unknown; question?: unknown; options?: unknown })
      : undefined
  const options = Array.isArray(x?.options)
    ? (x.options as { label?: unknown; description?: unknown }[])
        .filter((o) => typeof o?.label === 'string')
        .map((o) => ({
          label: o.label as string,
          ...(typeof o.description === 'string' && { description: o.description }),
        }))
    : []
  return x && typeof x.question === 'string'
    ? { to: typeof x.to === 'string' ? x.to : 'human', question: x.question, ...(options.length && { options }) }
    : undefined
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
// Its answer, the line's next message to the builder (UserOrigin's reply): by "human", a role or the product (an
// agent's text then: untrusted; product: the product's, on a question to the human).
export const lineReplyOf = (o: UserOrigin | undefined) =>
  o?.kind === 'factory' && o.reply ? { ...o.reply, text: o.body } : undefined

// n: the file's line number (the new one for + and context, the old one for -), 0 when unknown.
export interface DiffLine {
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
const FOLD = 3 // unchanged lines kept either side of a change, as diff.ts's context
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
export function askWhat(input: unknown) {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const files = Array.isArray(o.files) ? o.files.filter((f): f is string => typeof f === 'string') : []
  return (
    str(o.command)
    ?? str(o.CommandLine)
    ?? (typeof input === 'string' ? input : files.length ? files.join('\n') : JSON.stringify(input, null, 2))
  )
}

export { implementPlan, planOf } from '../protocol.ts'
// A plan's steps: its top-level numbered items, else its top-level bullets.
export const planSteps = (plan: string) => plan.match(/^\d+[.)]\s/gm)?.length ?? plan.match(/^[-*+]\s/gm)?.length ?? 0
// A plan block's head: "Plan · 3 steps", once answered with its outcome: "· approved" (this chat runs it), "· handed
// off" (the chat of the approval_resolved's to runs it) or "· denied".
export function planHead(plan: string, ans?: { decision: ApprovalDecision; to?: SessionId; by?: string }) {
  const n = planSteps(plan),
    deny = ans?.decision === 'deny',
    how =
      ans
      && t(
        ans.to
          ? 'ap.planHanded'
          : deny && ans.by === 'agent'
            ? 'perm.withdrawn'
            : deny
              ? 'ap.planDenied'
              : 'ap.planApproved',
      )
  return `${t('ap.planTitle')}${n ? ` · ${tn('count.steps', n)}` : ''}${how ? ` · ${how}` : ''}`
}
// The chats this one's plans were handed off to: their handoff events show on the plan's block, not as rows.
export const handedTo = (es: readonly SessionEvent[]) =>
  new Set(es.flatMap((e) => (e.type === 'approval_resolved' && e.to ? [e.to] : [])))
// Whether a chat that continues chat `from` began as its plan's hand-off: its mirror block says so, not a "continued
// from" row.
export const planMirror = (es: readonly SessionEvent[], from?: SessionId) =>
  !!from && es.some((e) => e.type === 'user' && e.planFrom === from)
// A plan mirror's text split: the plan, and the human's words after it (a copy's send, answerPlan), when the chat's own
// history has the plan (its copied ask) and the text starts with it; else all of it is the plan.
export function planComment(text: string, events: readonly SessionEvent[]): { plan: string; comment?: string } {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!
    const plan = e.type === 'approval_request' ? planOf(e) : undefined
    if (plan === undefined) continue
    const head = implementPlan(plan),
      rest = text.startsWith(head) ? text.slice(head.length) : ''
    return rest.startsWith('\n\n') && rest.trim() ? { plan: head, comment: rest.trim() } : { plan: text }
  }
  return { plan: text }
}
// A hand-off to another host: to that host's project of this one's origin (look.ts copyHosts).
export type PlanAct = 'approve' | 'deny' | 'toChat' | 'toWorkspace' | { host: string; project: ProjectId }
// An approval's answer as both frontends offer it: a decision, or stop (deny, and the turn stops: session.approve's
// stop), and the params it sends.
export type Answer = ApprovalDecision | 'stop'
export const answerParams = (a: Answer) =>
  a === 'stop' ? { decision: 'deny' as const, stop: true as const } : { decision: a }
// Each answer's key, in the app's strip and the TUI's prompt (N: never, where the agent names always's scope).
export const ANSWER_KEY: Record<Answer, string> = { allow: 'y', always: 'a', deny: 'n', stop: 's', never: 'N' }
// What its one "Always" offers: session, what the agent grants until its session ends (hostd names it); rule, a rule
// for the host (any request but a plan or a ticket_edit, which are always the human's).
export const alwaysOf = (ask: { tool: string; input: unknown; always?: string }) => ({
  session: !!ask.always,
  rule: planOf(ask) === undefined && bareToolName(ask.tool) !== 'ticket_edit',
})
// An approval's answers in order (the TUI's digits): always where it offers one, never only with the agent's scope.
export const answersOf = (ask?: { tool: string; input: unknown; always?: string }): Answer[] => {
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
// reason (a message sent while the plan waits is such a deny: planning goes on), its attachments (atts) the next
// message, uploaded first so a failed upload leaves the plan waiting; a hand-off starts a chat implementing
// the plan, here, in a worktree of this one's tree, or in a copy of this chat on another host, linked from this one,
// the text its own next message (a copy's: after the plan in its one send, planFrom its mirror; planComment), then
// denies and stops this one (to: the agent alone reads why): that chat and its host.
// copy: this chat up to its plan copied to another host's project (move.ts copyChat), the copy as it lands.
export async function answerPlan(
  call: Client['call'],
  host: string,
  s: Session,
  id: string,
  plan: string,
  act: PlanAct,
  text: string,
  atts: Parameters<typeof uploaded>[2] = {},
  copy?: (host: string, project: ProjectId) => Promise<Session>,
): Promise<{ host: string; s: Session } | undefined> {
  const answer = (decision: ApprovalDecision, message: string, to?: SessionId, at?: string) =>
    call(host, 'session.approve', {
      session: s.id,
      id,
      decision,
      ...(message && { message }),
      ...(to && { to }),
      ...(at && { host: at }),
    })
  const handed = 'The plan was handed off to another chat to implement; stop here.'
  if (act === 'approve') return void (await answer('allow', text))
  if (act === 'deny') {
    const up = await uploaded(call, host, atts)
    await answer('deny', text)
    if (up.images || up.files)
      await call(host, 'session.send', { session: s.id, text: 'Attachments for my comment on the plan.', ...up })
    return
  }
  if (typeof act === 'object') {
    if (!copy) throw new Error('no copy to another host here')
    const to = await copy(act.host, act.project)
    if (to.plan) await call(act.host, 'session.configure', { session: to.id, plan: false })
    await call(act.host, 'session.send', {
      session: to.id,
      text: [implementPlan(plan), text].filter(Boolean).join('\n\n'),
      planFrom: s.id,
    })
    await answer('deny', handed, to.id, act.host)
    return { host: act.host, s: to }
  }
  const ws =
    act === 'toChat'
      ? s.workspace.id
      : (
          await call(host, 'workspace.create', {
            project: s.workspace.projectId,
            mode: 'worktree',
            from: s.workspace.id,
          })
        ).id
  const to = await call(host, 'session.create', {
    workspace: ws,
    agent: s.agent,
    permission: s.permission,
    ...(s.model && { model: s.model }),
    ...(s.effort && { effort: s.effort }),
    ...(s.fast && { fast: true }),
    plan: false,
    prompt: implementPlan(plan),
    from: s.id,
  })
  if (text) await call(host, 'session.send', { session: to.id, text })
  await answer('deny', handed, to.id)
  return { host, s: to }
}
