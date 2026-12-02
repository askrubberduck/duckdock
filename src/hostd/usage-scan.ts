// History from the agents' own transcripts: duckdock's chats' turns it did not record live (from before usage was, or
// run in the agent's own TUI: backfill), and every session run outside duckdock (transcript): claude's and codex's
// JSONL, opencode's SQLite DB, agy's SQLite DB per conversation, grok's JSONL. Live rows
// key on duckdock's turn numbers and these on the transcript's, so the PK cannot dedupe across sources: a transcript
// turn inside a live row's span (its start to its end, 5 s either side) is that row's, and a chat gives none from
// before its last move here.
import { Database, type SQLQueryBindings } from 'bun:sqlite'
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { z } from 'zod'

import { ocModelId } from '../adapters/opencode.ts'
import { addRequest, addTokens, claudeAcc, ocTokens, zeroTokens, type ClaudeSeen } from '../adapters/turn-usage.ts'
import {
  claudeLine,
  codexLine,
  grokResult,
  opencodeRow,
  type CodexMeta,
  type CodexTokens,
  type OpencodeRow,
} from '../external-schema.ts'
import {
  midTurn,
  type Account,
  type AgentKind,
  type SessionStatus,
  type TokenCounts,
  type TurnUsage,
  type SessionId,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import type { openDb } from './db.ts'
import { recordUsage, type UsageInsert } from './usage.ts'
import { repoDir } from './views.ts'

interface ParsedTurn {
  turn: number
  ts: number
  branch?: string
  prompt?: string // claude's prompt line uuid
  usage: TurnUsage[]
}
export interface Parsed {
  agentSession: string
  cwd: string
  account?: string // the transcript's own (codex's): it wins over the config dir's
  turns: ParsedTurn[]
}

// A line of its schema; undefined: not JSON, or not of its shape.
const json =
  <S extends z.ZodType>(schema: S) =>
  (l: string): z.output<S> | undefined => {
    try {
      return schema.safeParse(JSON.parse(l)).data
    } catch {
      return undefined
    }
  }
const time = (s: unknown) => (typeof s === 'string' && Date.parse(s)) || 0
// A prompt the user typed: text, not only tool results.
const prompt = (c: unknown) => typeof c === 'string' || (Array.isArray(c) && c.some((b) => b?.type === 'text'))

// A JSONL transcript folded line by line from the state saved with its cursor, so a grown file is read from its
// offset on. What it gives: the turn that was last when the state was saved (its usage may have grown) and the ones
// after it, numbered as a whole parse numbers them.
interface Fold {
  line(l: string): void
  // A subagent's line. false: it belongs to a turn before the saved last one, which only a whole parse holds.
  sub(l: string): boolean
  state(): object
  parsed(): Parsed | null
}
const decode = <T>(s: string | null | undefined): T | undefined => (s ? (JSON.parse(s) as T) : undefined)

interface ClaudeState {
  session?: string
  cwd?: string
  n: number // turns so far
  last?: { ts: number; branch?: string; prompt?: string; seen: ClaudeSeen }
}
function claudeFold(st: ClaudeState = { n: 0 }): Fold {
  let { session, cwd } = st
  const first = st.last ? st.n : 1 // turns[0]'s number
  const turns: { ts: number; branch?: string; prompt?: string; acc: ReturnType<typeof claudeAcc> }[] = st.last
    ? [{ ts: st.last.ts, branch: st.last.branch, prompt: st.last.prompt, acc: claudeAcc(st.last.seen) }]
    : []
  return {
    line(l) {
      const j = json(claudeLine)(l)
      if (!j) return
      session ??= j.sessionId ?? undefined
      cwd ??= j.cwd ?? undefined
      if (j.type === 'user' && !j.isMeta && !j.isSidechain && !j.isCompactSummary && prompt(j.message?.content))
        turns.push({
          ts: time(j.timestamp),
          branch: j.gitBranch || undefined,
          prompt: j.uuid || undefined,
          acc: claudeAcc(),
        })
      else if (j.type === 'assistant') turns.at(-1)?.acc.add(j)
    },
    // A subagent's message: to the turn running when it was written.
    sub(l) {
      const j = json(claudeLine)(l)
      if (j?.type !== 'assistant') return true
      const t = turns.findLast((t) => t.ts <= time(j.timestamp))
      if (!t) return first === 1
      t.acc.add(j)
      return true
    },
    state() {
      const t = turns.at(-1)
      return {
        session,
        cwd,
        n: first - 1 + turns.length,
        last: t && { ts: t.ts, branch: t.branch, prompt: t.prompt, seen: t.acc.entries() },
      }
    },
    parsed() {
      if (typeof session !== 'string') return null
      return {
        agentSession: session,
        cwd: cwd ?? '',
        turns: turns.map((t, i) => ({
          turn: first + i,
          ts: t.ts,
          ...(t.branch && { branch: t.branch }),
          ...(t.prompt && { prompt: t.prompt }),
          usage: t.acc.sum(),
        })),
      }
    },
  }
}
export function parseClaude(lines: string[], subagents: string[][] = []): Parsed | null {
  const f = claudeFold()
  for (const l of lines) f.line(l)
  for (const l of subagents.flat()) f.sub(l)
  return f.parsed()
}

const counts = (u: CodexTokens): TokenCounts => {
  const cached = u.cached_input_tokens ?? 0
  return {
    in: (u.input_tokens ?? 0) - cached,
    out: u.output_tokens ?? 0,
    cacheRead: cached,
    cacheWrite: u.cache_write_input_tokens ?? 0,
  }
}
const KEYS = ['in', 'out', 'cacheRead', 'cacheWrite'] as const

interface CodexState {
  meta?: CodexMeta
  model?: string
  total: TokenCounts // the last cumulative snapshot
  n: number
  last?: { ts: number; branch?: string; by: [string, TurnUsage][] }
}
function codexFold(st: CodexState = { total: zeroTokens(), n: 0 }): Fold {
  let { meta, model, total } = st
  const first = st.last ? st.n : 1
  const turns: { ts: number; branch?: string; by: Map<string, TurnUsage> }[] = st.last
    ? [{ ts: st.last.ts, branch: st.last.branch, by: new Map(st.last.by) }]
    : []
  return {
    line(l) {
      const j = json(codexLine)(l)
      if (j?.type === 'session_meta') meta ??= j.payload
      else if (j?.type === 'turn_context') model = j.payload.model ?? model
      if (j?.type !== 'event_msg') return
      const p = j.payload
      if (p.type === 'task_started')
        turns.push({ ts: time(j.timestamp), branch: meta?.git?.branch || undefined, by: new Map() })
      else if (p.type === 'thread_settings_applied' && typeof p.thread_settings?.model === 'string')
        model = p.thread_settings.model
      else if (p.type === 'token_count' && (p.info?.total_token_usage || p.info?.last_token_usage)) {
        // A snapshot may repeat: what the cumulative total grew by is the use (a smaller total: a reset, all of it new).
        let d: TokenCounts
        if (p.info.total_token_usage) {
          const now = counts(p.info.total_token_usage)
          d = KEYS.some((k) => now[k] < total[k])
            ? now
            : {
                in: now.in - total.in,
                out: now.out - total.out,
                cacheRead: now.cacheRead - total.cacheRead,
                cacheWrite: now.cacheWrite - total.cacheWrite,
              }
          total = now
        } else d = counts(p.info.last_token_usage ?? {})
        const t = turns.at(-1)?.by
        if (!t || !model || KEYS.every((k) => !d[k])) return
        addRequest(t, model, d)
      }
    },
    sub: () => true,
    state() {
      const t = turns.at(-1)
      return {
        meta,
        model,
        total,
        n: first - 1 + turns.length,
        last: t && { ts: t.ts, branch: t.branch, by: [...t.by] },
      }
    },
    parsed() {
      if (typeof meta?.id !== 'string') return null
      return {
        agentSession: meta.id,
        cwd: meta.cwd ?? '',
        ...(typeof meta.creator_account_id === 'string' && { account: meta.creator_account_id }),
        turns: turns.map((t, i) => ({
          turn: first + i,
          ts: t.ts,
          ...(t.branch && { branch: t.branch }),
          usage: [...t.by.values()],
        })),
      }
    },
  }
}
export function parseCodex(lines: string[]): Parsed | null {
  const f = codexFold()
  for (const l of lines) f.line(l)
  return f.parsed()
}

// opencode: one session's session_message rows (session_v2's; the older message table is a subset), its subagents'
// sessions' beside. A turn is a user message; an assistant message bills its model, with opencode's own cost.
interface OpencodeMsg {
  type: string
  data: string
}
export function parseOpencode(
  s: { id: string; directory: string },
  msgs: OpencodeMsg[],
  subagents: OpencodeMsg[][] = [],
): Parsed {
  const turns: (ParsedTurn & { by: Map<string, TurnUsage> })[] = []
  const bill = (t: (typeof turns)[number] | undefined, d: OpencodeRow) => {
    const k = d.tokens,
      m = d.model
    if (!t || !k || !m?.id) return
    const model = ocModelId(m),
      u = t.by.get(model) ?? { model, tokens: zeroTokens(), costUsd: 0 }
    t.by.set(model, { model, costUsd: u.costUsd! + (d.cost ?? 0), tokens: addTokens(u.tokens, ocTokens(k)) })
  }
  for (const r of msgs) {
    const d = json(opencodeRow)(r.data)
    if (!d) continue
    if (r.type === 'user') turns.push({ turn: turns.length + 1, ts: d.time?.created ?? 0, usage: [], by: new Map() })
    else if (r.type === 'assistant') bill(turns.at(-1), d)
  }
  for (const r of subagents.flat()) {
    const d = r.type === 'assistant' && json(opencodeRow)(r.data)
    if (d)
      bill(
        turns.findLast((t) => t.ts <= (d.time?.created ?? 0)),
        d,
      )
  }
  return {
    agentSession: s.id,
    cwd: s.directory,
    turns: turns.map(({ by, ...t }) => ({ ...t, usage: [...by.values()] })),
  }
}

// agy's blobs are protobuf without a published schema. Field numbers as agy 1.5.2 writes them: a step's metadata
// {1: created {1: s, 2: ns}, …}; a generation {1: {4: usage {2: in, 3: out, 4: cache write, 5: cache read}, 19: model,
// 20: [{1: key, 2: value}] (last_step_index: the step it followed)}}; the trajectory {1: {1: workspace file URI}}.
type Pb = Map<number, (number | Uint8Array)[]>
export function pb(b: Uint8Array): Pb {
  const m: Pb = new Map()
  let i = 0
  const varint = () => {
    let v = 0,
      s = 1,
      x: number
    do ((x = b[i++] ?? 0), (v += (x & 127) * s), (s *= 128))
    while (x & 128 && i < b.length)
    return v
  }
  while (i < b.length) {
    const key = varint(),
      w = key % 8
    let v: number | Uint8Array
    if (w === 0) v = varint()
    else if (w === 2) {
      const n = varint()
      v = b.subarray(i, (i += n))
    } else if (w === 1 || w === 5) {
      i += w === 1 ? 8 : 4
      continue
    } else break // groups: none in agy's
    const f = Math.floor(key / 8)
    ;(m.get(f) ?? m.set(f, []).get(f)!).push(v)
  }
  return m
}
const pbAll = (m: Pb, f: number) => (m.get(f) ?? []).flatMap((v) => (v instanceof Uint8Array ? [pb(v)] : []))
const pbMsg = (m: Pb, f: number): Pb => pbAll(m, f)[0] ?? new Map()
const pbNum = (m: Pb, f: number) => (typeof m.get(f)?.[0] === 'number' ? (m.get(f)![0] as number) : 0)
const pbStr = (m: Pb, f: number) => {
  const v = m.get(f)?.[0]
  return v instanceof Uint8Array ? new TextDecoder().decode(v) : ''
}

interface AgyRows {
  trajectory?: Uint8Array
  steps: { idx: number; step_type: number; metadata: Uint8Array | null }[]
  gens: Uint8Array[]
}
const USER_INPUT = 14 // step_type
export function parseAgy(id: string, r: AgyRows): Parsed {
  const uri = pbStr(pbMsg(pb(r.trajectory ?? new Uint8Array()), 1), 1)
  const turns = r.steps
    .filter((s) => s.step_type === USER_INPUT)
    .sort((a, b) => a.idx - b.idx)
    .map((s, i) => {
      const at = pbMsg(pb(s.metadata ?? new Uint8Array()), 1)
      return {
        idx: s.idx,
        turn: i + 1,
        ts: pbNum(at, 1) * 1000 + Math.floor(pbNum(at, 2) / 1e6),
        by: new Map<string, TurnUsage>(),
      }
    })
  for (const g of r.gens) {
    const m = pbMsg(pb(g), 1),
      u = pbMsg(m, 4),
      model = pbStr(m, 19) || 'unknown'
    const kv = pbAll(m, 20).find((x) => pbStr(x, 1) === 'last_step_index'),
      last = kv ? parseInt(pbStr(kv, 2)) : NaN
    const t = Number.isNaN(last) ? turns.at(-1) : turns.findLast((t) => t.idx <= last)
    const d = { in: pbNum(u, 2), out: pbNum(u, 3), cacheRead: pbNum(u, 5), cacheWrite: pbNum(u, 4) }
    if (!t || KEYS.every((k) => !d[k])) continue
    addRequest(t.by, model, d)
  }
  return {
    agentSession: id,
    cwd: uri.startsWith('file:') ? fileURLToPath(uri) : uri,
    turns: turns.map(({ idx, by, ...t }) => ({ ...t, usage: [...by.values()] })),
  }
}

// A grok session's turns: its updates.jsonl says each one's usage as it ends, by model. A forked session's copy of a turn
// keeps the prompt's id.
const grokEnd = json(grokResult.turnEnd)
export function grokFold() {
  const turns: ParsedTurn[] = []
  return {
    turns,
    line(l: string) {
      const m = l.includes('"turn_completed"') ? grokEnd(l) : undefined
      if (!m) return
      const u = m.params.update
      const usage = Object.entries(u.usage?.modelUsage ?? {}).map(([model, t]): TurnUsage => {
        const cacheRead = t.cachedReadTokens ?? 0 // counted in the input
        return {
          model,
          tokens: { in: Math.max(0, t.inputTokens - cacheRead), out: t.outputTokens, cacheRead, cacheWrite: 0 },
        }
      })
      if (!usage.length) return
      turns.push({
        turn: turns.length + 1,
        ts: Math.round(m.timestamp_us / 1000) - (u.elapsed_ms ?? 0), // its start
        ...(u.prompt_id && { prompt: u.prompt_id }),
        usage,
      })
    },
  }
}

// Where opencode, agy and grok keep their history: hostd's env decides, as for the scan's other roots. Tests point them away.
export const vendorData = {
  // xdg-basedir's data dir, ~/.local/share on macOS too. OPENCODE_CONFIG_DIR (AGENT_TRAITS homeEnv) is its config, not this.
  opencode: () =>
    join(process.env.XDG_DATA_HOME || join(process.env.HOME || homedir(), '.local/share'), 'opencode/opencode.db'),
  // agy 1.5.2 writes here whatever ANTIGRAVITY_APP_DATA_DIR or ANTIGRAVITY_GEMINI_DIR say (tried), and no doc names one.
  antigravity: () => join(process.env.HOME || homedir(), '.gemini/antigravity-cli/conversations'),
  grok: () => join(process.env.GROK_HOME || join(process.env.HOME || homedir(), '.grok'), 'sessions'),
}

// A vendor's DB, read only. Without its -shm (no writer open) SQLite cannot open a WAL DB read-only: immutable then.
export function openVendor(path: string) {
  return existsSync(`${path}-shm`)
    ? new Database(path, { readonly: true })
    : new Database(`file:${path.split('/').map(encodeURIComponent).join('/')}?immutable=1`, { readonly: true })
}

// A test sets ms to 0: every pace() yields, so the work between yields is the code's, not the clock's.
export const pacing = { ms: 10 }
// Yields to the event loop once pacing.ms went by since the last yield: a scan must not hold hostd's for long.
function pacer() {
  let at = performance.now()
  return async () => {
    if (performance.now() - at < pacing.ms) return
    await Bun.sleep(0)
    at = performance.now()
  }
}

// mtime: a transcript's ctime, which every write and every utimes moves: one unchanged is the same file.
type Cursor = { mtime: number; offset: number; head: string | null; state: string | null }
// A file's first bytes up to its offset (1 KB at most), hashed: a file whose head is not its cursor's was replaced.
function headOf(fd: number, offset: number) {
  const b = Buffer.alloc(Math.min(offset, 1024))
  readSync(fd, b, 0, b.length, 0)
  return Bun.hash(b).toString(36)
}
// A file open for a scan; from: its cursor's offset, if the file still begins as it did and is no shorter.
function opened(path: string, cur: Cursor | null) {
  const fd = openSync(path, 'r'),
    st = fstatSync(fd)
  const kept = !!cur && st.size >= cur.offset && headOf(fd, cur.offset) === cur.head
  return { path, cur, fd, size: st.size, mtime: st.ctimeMs, kept, from: kept ? cur!.offset : 0 }
}
export const CHUNK = 1 << 20, // a read's most bytes
  STEP = 1 << 14 // prune's bytes between two pace() calls
const LONG = 1 << 16
// A line longer than a chunk, pruned before JSON.parse, which would hold the event loop on it: a string past 64 KB
// becomes "", and so does an array or object past 64 KB inside a content block's field (depth 5: line, message,
// content, block, field), e.g. a tool call's input. The parsers read only short fields above that (types, ids,
// models, usage, times, a block's type). One forward pass, the same work for every byte, a yield every 16 KB: no
// content makes a step longer.
async function prune(b: Buffer, pace: () => Promise<void>) {
  const DEEP = 5
  const out: Buffer[] = []
  let from = 0, // the first byte not yet in out
    depth = 0,
    open = 0, // where the container at DEEP began
    mark = 0, // out's length then
    str = -1, // the open string's quote; -1: outside a string
    esc = false // the byte before, in a string, was an escaping backslash
  for (let i = 0; i < b.length; i++) {
    if ((i & (STEP - 1)) === 0) await pace()
    const c = b[i]
    if (str >= 0) {
      if (esc) esc = false
      else if (c === 92) esc = true
      else if (c === 34) {
        if (i - str > LONG) (out.push(b.subarray(from, str), Buffer.from('""')), (from = i + 1))
        str = -1
      }
    } else if (c === 34) str = i
    else if (c === 123 || c === 91) {
      if (++depth === DEEP) (out.push(b.subarray(from, i)), (from = open = i), (mark = out.length))
    } else if (c === 125 || c === 93) {
      if (depth-- === DEEP && i - open > LONG)
        ((out.length = mark), out.push(Buffer.from(c === 125 ? '{}' : '[]')), (from = i + 1))
    }
  }
  out.push(b.subarray(from))
  // ponytail: a line big above depth 5 (a message of a million blocks) stays big; no agent writes one.
  return Buffer.concat(out).toString()
}
// The complete lines from `from` to `size` (a half-written last one waits) to each(), a chunk at a time; the offset
// after the last of them.
async function readLines(fd: number, from: number, size: number, each: (l: string) => void, pace: () => Promise<void>) {
  const c = Buffer.allocUnsafe(CHUNK)
  let pos = from
  while (pos < size) {
    const v = c.subarray(0, readSync(fd, c, 0, Math.min(CHUNK, size - pos), pos))
    let s = 0
    for (let e = v.indexOf(10); e >= 0; s = e + 1, e = v.indexOf(10, s)) {
      if (e > s) each(v.toString('utf8', s, e))
      await pace()
    }
    if (s) {
      pos += s // a partial line: the next read starts with it
      continue
    }
    if (v.length < CHUNK) break // no newline to the end: half-written
    // A line longer than a chunk: find its end, then read it whole into one buffer of its size.
    let end = -1
    for (let at = pos + CHUNK; end < 0 && at < size; at += CHUNK) {
      const i = c.subarray(0, readSync(fd, c, 0, Math.min(CHUNK, size - at), at)).indexOf(10)
      if (i >= 0) end = at + i
      await pace()
    }
    if (end < 0) break
    const line = Buffer.allocUnsafe(end - pos)
    for (let o = 0; o < line.length; o += CHUNK) {
      readSync(fd, line, o, Math.min(CHUNK, line.length - o), pos + o)
      await pace()
    }
    each(await prune(line, pace))
    pos = end + 1
  }
  return pos
}

const under = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith('/') ? dir : dir + '/')

type Bind = SQLQueryBindings[]
// A transcript's chat here (own): its session, workspace and project.
type OwnRow = {
  id: SessionId
  title: string
  status: SessionStatus
  ws: string
  dir: string
  repo_path: string
  pid: string | null
  pname: string | null
  ppath: string | null
  moved: number | null
}
export function createScanner(o: {
  db: Database
  dbApi: ReturnType<typeof openDb>
  home: string
  roots: () => { claude: string[]; codex: string[] }
  account: (agent: AgentKind, configDir?: string) => Promise<Account>
  running?: (sessionId: SessionId) => number | undefined // a chat's running turn's start (sessions.turnStarted)
}) {
  const { db, dbApi } = o
  let current: Promise<void> | null = null
  let stopped = false

  const covered = db.query(`
    SELECT 1 FROM usage
    WHERE agent = ?1 AND agent_session = ?2 AND source = 'live' AND ?3 BETWEEN started - 5000 AND ts + 5000
    LIMIT 1
  `)
  const own = db.query<OwnRow, Bind>(`
    SELECT
      s.id, s.title, s.status, w.name AS ws, w.dir, w.repo_path, p.id AS pid, p.name AS pname, p.path AS ppath,
      (SELECT max(ts) FROM events e WHERE e.session_id = s.id AND e.type = 'moved') AS moved
    FROM sessions s
    JOIN workspaces w ON w.id = s.workspace_id
    LEFT JOIN projects p ON p.id = w.project_id
    WHERE s.agent = ?1
      AND (
        s.agent_session_id = ?2
        OR s.id = (SELECT session_id FROM agent_sessions a WHERE a.agent = ?1 AND a.agent_session = ?2)
      )
  `)
  // A prompt's first transcript: a fork's (claude --fork-session) copies of its source's turns keep their lines' uuids
  // under the fork's session id, so a prompt another agent session claimed is a copy.
  const claim = db.query<{ agent_session: string; turn: number }, Bind>(
    'SELECT agent_session, turn FROM usage_prompt WHERE agent = ? AND prompt = ?',
  )
  const setClaim = db.query(`
    INSERT INTO usage_prompt (agent, prompt, agent_session, turn) VALUES (?, ?, ?, ?)
    ON CONFLICT (agent, prompt) DO UPDATE SET agent_session = excluded.agent_session, turn = excluded.turn
  `)
  const dropCopy = db.query("DELETE FROM usage WHERE agent = ? AND agent_session = ? AND turn = ? AND source <> 'live'")
  const cursor = db.query<Cursor, Bind>('SELECT mtime, offset, head, state FROM usage_cursor WHERE path = ?')
  const setCursor = db.query(`
    INSERT INTO usage_cursor (path, mtime, offset, head, state) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (path) DO UPDATE
    SET mtime = excluded.mtime, offset = excluded.offset, head = excluded.head, state = excluded.state
  `)

  const ctx = (r: OwnRow): Pick<UsageInsert, 'sessionId' | 'project' | 'workspaceName' | 'title' | 'cwd'> => ({
    sessionId: r.id,
    project: r.pid
      ? { id: r.pid, name: r.pname!, path: r.ppath }
      : { id: null, name: basename(r.repo_path), path: r.repo_path },
    workspaceName: r.ws,
    title: r.title,
    cwd: r.dir,
  })

  // A folder outside duckdock's chats: the workspace or project it is in, a claude scratchpad of a project's session,
  // a dir in hostd's wt or views (a gate's, less its gate- prefix) or beside a project named after it
  // (<project dir>-<suffix>), else a project of its own name.
  function projectOf(cwd: string): UsageInsert['project'] {
    const longest = <T>(xs: T[], k: (x: T) => string) => xs.sort((a, b) => k(b).length - k(a).length)[0]
    const ws = longest(
      db
        .query<{ dir: string; id: string; name: string; path: string }, Bind>(`
          SELECT w.dir, p.id, p.name, p.path
          FROM workspaces w
          JOIN projects p ON p.id = w.project_id
        `)
        .all()
        .filter((w) => under(cwd, w.dir)),
      (w) => w.dir,
    )
    if (ws) return { id: ws.id, name: ws.name, path: ws.path }
    const ps = dbApi.projects()
    const p = longest(
      ps.filter((p) => under(cwd, p.path)),
      (p) => p.path,
    )
    if (p) return { id: p.id, name: p.name, path: p.path }
    // /tmp/claude-<uid>/<the session's cwd, as claude names its project dirs>/<session>/scratchpad/...
    const scratch = /^(?:\/private)?\/tmp\/claude-\d+\/([^/]+)\//.exec(cwd)?.[1]
    const enc = (p: { path: string }) => p.path.replace(/[^a-zA-Z0-9]/g, '-')
    const s =
      scratch
      && longest(
        ps.filter((p) => scratch === enc(p) || scratch.startsWith(enc(p) + '-')),
        enc,
      )
    if (s) return { id: s.id, name: s.name, path: s.path }
    const top = (dir: string) => (under(cwd, dir) && cwd !== dir ? cwd.slice(dir.length + 1).split('/')[0] : undefined)
    const wt = join(o.home, 'wt'),
      gate = /^gate-(.+)/.exec(top(join(o.home, 'views')) ?? '')?.[1] // views.gateDir: gate-<project dir>-XXXXXX
    const dirName = (p: { path: string }) => repoDir(p.path)
    const q = longest(
      ps.filter((p) => [top(wt), gate, top(dirname(p.path))].some((n) => n?.startsWith(dirName(p) + '-'))),
      dirName,
    )
    if (q) return { id: q.id, name: q.name, path: q.path }
    return { id: null, name: basename(cwd), path: cwd }
  }
  const unowned = db.query<{ cwd: string }, Bind>(`
    SELECT DISTINCT cwd FROM usage
    WHERE project_id IS NULL AND source = 'transcript' AND cwd IS NOT NULL
  `)
  const adoptRows = db.query(`
    UPDATE usage
    SET project_id = ?, project_name = ?, project_path = ?
    WHERE project_id IS NULL AND source = 'transcript' AND cwd = ?
  `)
  // Rows taken under no project, again: a project added, or a rule above, since may own their folder.
  function adopt() {
    for (const { cwd } of unowned.all()) {
      const p = projectOf(cwd)
      if (p.id) adoptRows.run(p.id, p.name, p.path, cwd)
    }
  }

  // The turns left to a running chat turn's live row to come: the next scan stores them again.
  async function store(agent: AgentKind, p: Parsed, account: () => Promise<Account>): Promise<ParsedTurn[]> {
    const s = own.get(agent, p.agentSession)
    // A chat's turn running now has no live row yet: from its start on, the transcript is that turn's. Only this hostd's
    // own turn: one a crash cut short gets none, and its turns are taken once nothing runs.
    const started = s && midTurn(s.status) ? o.running?.(s.id) : undefined
    const open = started ? started - 5000 : Infinity
    const left: ParsedTurn[] = []
    let acc = await account(),
      assumed = true
    if (p.account) {
      if (acc.id !== p.account) acc = { id: p.account, agent, kind: 'subscription' }
      assumed = false
    }
    const base = s
      ? { ...ctx(s), source: 'backfill' as const }
      : { sessionId: null, project: projectOf(p.cwd), cwd: p.cwd, source: 'transcript' as const }
    const pace = pacer()
    for (const t of p.turns) {
      await pace()
      if (stopped) return left
      if (t.ts >= open) left.push(t)
      const live = !!covered.get(agent, p.agentSession, t.ts)
      if (t.prompt) {
        const c = claim.get(agent, t.prompt)
        if (c && c.agent_session !== p.agentSession) {
          // A live row's turn is the source's: the copy taken before goes. ponytail: else the first scanned keeps it,
          // so a fork read before its transcript-only source takes the source's turn.
          if (!live) continue
          dropCopy.run(agent, c.agent_session, c.turn)
        }
        setClaim.run(agent, t.prompt, p.agentSession, -t.turn)
      }
      if ((s && t.ts < (s.moved ?? 0)) || t.ts >= open || live) continue
      // Negative: live rows number turns from 1 on, and transcript and duckdock counts may drift; they never collide.
      recordUsage(db, {
        ...base,
        agent,
        agentSession: p.agentSession,
        turn: -t.turn,
        ts: t.ts,
        branch: t.branch ?? null,
        account: acc,
        assumed,
        usage: t.usage,
      })
    }
    return left
  }

  // One parsed session: stored, then its cursor set (key: a path, or a DB's path#session), unless left to a running turn.
  async function take(agent: AgentKind, p: Parsed, key: string, mtime: number) {
    if ((await store(agent, p, () => o.account(agent))).length) return
    if (!stopped) setCursor.run(key, mtime, 0, null, null)
  }
  const changed = (key: string, mtime: number) => cursor.get(key)?.mtime !== mtime

  // opencode: one DB; a session with its subagents' (parent_id) is changed when any of theirs was updated.
  async function scanOpencode() {
    const path = vendorData.opencode()
    if (!existsSync(path)) return
    const odb = openVendor(path)
    try {
      const all = odb.query('SELECT id, parent_id, directory, time_updated FROM session_v2').all() as {
        id: string
        parent_id: string | null
        directory: string
        time_updated: number
      }[]
      const byId = new Map(all.map((s) => [s.id, s]))
      const rootOf = (s: (typeof all)[number]) => {
        for (let i = 0; s.parent_id && byId.has(s.parent_id) && i < 10; i++) s = byId.get(s.parent_id)!
        return s
      }
      const groups = new Map<string, typeof all>()
      for (const s of all) (groups.get(rootOf(s).id) ?? groups.set(rootOf(s).id, []).get(rootOf(s).id)!).push(s)
      const msgs = odb.query('SELECT type, data FROM session_message WHERE session_id = ? ORDER BY time_created, seq')
      for (const [id, g] of groups) {
        if (stopped) return
        const key = `${path}#${id}`,
          mtime = Math.max(...g.map((s) => s.time_updated))
        if (!changed(key, mtime)) continue
        const root = byId.get(id)!
        await take(
          'opencode',
          parseOpencode(
            root,
            msgs.all(id) as OpencodeMsg[],
            g.filter((s) => s !== root).map((s) => msgs.all(s.id) as OpencodeMsg[]),
          ),
          key,
          mtime,
        )
        await Bun.sleep(0)
      }
    } finally {
      odb.close()
    }
  }

  // agy: <conversation id>.db each, written through its -wal.
  async function scanAntigravity() {
    const dir = vendorData.antigravity()
    let names: string[]
    try {
      names = readdirSync(dir).filter((f) => f.endsWith('.db'))
    } catch {
      return
    }
    for (const f of names) {
      if (stopped) return
      const path = join(dir, f),
        mtime = Math.max(...[path, `${path}-wal`].map((x) => (existsSync(x) ? statSync(x).mtimeMs : 0)))
      if (!changed(path, mtime)) continue
      try {
        const adb = openVendor(path)
        let rows: AgyRows
        try {
          rows = {
            trajectory: (
              adb.query('SELECT data FROM trajectory_metadata_blob LIMIT 1').get() as { data: Uint8Array } | null
            )?.data,
            steps: adb.query('SELECT idx, step_type, metadata FROM steps').all() as AgyRows['steps'],
            gens: (adb.query('SELECT data FROM gen_metadata ORDER BY idx').all() as { data: Uint8Array }[]).map(
              (r) => r.data,
            ),
          }
        } finally {
          adb.close()
        }
        await take('antigravity', parseAgy(f.slice(0, -'.db'.length), rows), path, mtime)
      } catch (e) {
        console.warn(`duckdock hostd: usage scan of ${path}: ${(e as Error)?.message ?? e}`)
      }
      await Bun.sleep(0)
    }
  }

  // grok: <cwd>/<session>/updates.jsonl each, its cwd in summary.json beside.
  async function scanGrok() {
    const root = vendorData.grok()
    let names: string[]
    try {
      names = readdirSync(root, { withFileTypes: true }).flatMap((d) =>
        d.isDirectory() ? readdirSync(join(root, d.name)).map((s) => join(root, d.name, s)) : [],
      )
    } catch {
      return
    }
    for (const dir of names) {
      if (stopped) return
      const path = join(dir, 'updates.jsonl')
      try {
        if (!existsSync(path)) continue
        const mtime = statSync(path).ctimeMs
        if (!changed(path, mtime)) continue
        const { info } = parse(
          grokResult.summary,
          JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')),
          'grok summary.json',
        )
        const fold = grokFold(),
          fd = openSync(path, 'r')
        try {
          await readLines(fd, 0, fstatSync(fd).size, fold.line, pacer())
        } finally {
          closeSync(fd)
        }
        await take('grok', { agentSession: info.id, cwd: info.cwd, turns: fold.turns }, path, mtime)
      } catch (e) {
        console.warn(`duckdock hostd: usage scan of ${path}: ${(e as Error)?.message ?? e}`)
      }
      await Bun.sleep(0)
    }
  }

  // The JSONL transcripts under roots: claude's <dir>/<project>/<session>.jsonl (its subagents beside, in
  // <session>/subagents); codex's YYYY/MM/DD/rollout-*.jsonl.
  const JSONL: {
    agent: 'claude' | 'codex'
    file: (f: string) => boolean
    subagents: boolean
    fold: (state?: string | null) => Fold
  }[] = [
    {
      agent: 'claude',
      file: (f) => f.split('/').length === 2,
      subagents: true,
      fold: (st) => claudeFold(decode<ClaudeState>(st)),
    },
    {
      agent: 'codex',
      file: (f) => basename(f).startsWith('rollout-'),
      subagents: false,
      fold: (st) => codexFold(decode<CodexState>(st)),
    },
  ]

  // A transcript and its subagents' files, read from their cursors on with the parse state saved beside; whole when
  // one was truncated or replaced, or a subagent's new line is an earlier turn's. The state also keeps the turns
  // before its last that were left to a running chat turn: the parse gives them again, to be stored once it ends.
  type Opened = ReturnType<typeof opened>
  async function readJsonl(j: (typeof JSONL)[number], main: Opened, subs: Opened[]) {
    const pace = pacer()
    const go = async (whole: boolean) => {
      const f = j.fold(whole ? null : main.cur?.state)
      const held = (!whole && decode<{ held?: ParsedTurn[] }>(main.cur?.state)?.held) || []
      const offset = await readLines(main.fd, whole ? 0 : main.from, main.size, f.line, pace)
      const read = [{ ...main, offset }]
      let ok = true
      for (const x of subs) {
        const o = await readLines(x.fd, whole ? 0 : x.from, x.size, (l) => void (ok &&= f.sub(l)), pace)
        if (!ok) break
        read.push({ ...x, offset: o })
      }
      const p = f.parsed()
      return { ok, p: p && { ...p, turns: [...held, ...p.turns] }, state: f.state(), read }
    }
    let r = main.kept && main.cur?.state && subs.every((x) => !x.cur || x.kept) ? await go(false) : undefined
    if (!r?.ok) r = await go(true) // a whole parse: every subagent line has its turn, or none
    return r
  }

  async function scan() {
    adopt()
    try {
      await scanOpencode()
    } catch (e) {
      console.warn(`duckdock hostd: usage scan of opencode: ${(e as Error)?.message ?? e}`)
    }
    if (stopped) return
    await scanAntigravity()
    if (stopped) return
    await scanGrok()
    if (stopped) return
    const roots = o.roots()
    let n = 0
    for (const j of JSONL) {
      const { agent, file, subagents } = j
      for (const dir of new Set(roots[agent])) {
        let names: string[]
        try {
          names = readdirSync(dir, { recursive: true, encoding: 'utf8' })
        } catch {
          continue // no such dir
        }
        const files = names.filter((f) => f.endsWith('.jsonl') && file(f))
        let acc: Promise<Account> | undefined // the config dir's account, resolved once it is needed
        const account = () => (acc ??= o.account(agent, join(dir, '..')))
        for (const f of files) {
          if (stopped) return
          if (++n % 50 === 0) await Bun.sleep(0)
          const path = join(dir, f)
          let open: Opened[] = []
          try {
            // A claude session's subagents write their own files: one changed is a change of the session.
            const subDir = join(path.slice(0, -'.jsonl'.length), 'subagents')
            const subPaths =
              subagents && existsSync(subDir)
                ? readdirSync(subDir)
                    .filter((s) => s.endsWith('.jsonl'))
                    .map((s) => join(subDir, s))
                : []
            // Unchanged since its cursor, by a stat without an open: mtime -1 never matches, so such a file is read again.
            const same = (x: string, c = cursor.get(x), st = statSync(x)) =>
              c?.mtime === st.ctimeMs && c.offset === st.size
            if ([path, ...subPaths].every((x) => same(x))) continue
            const main = opened(path, cursor.get(path))
            open = [main]
            const subs = subPaths.map((x) => opened(x, cursor.get(x)))
            open.push(...subs)
            if (open.every((x) => x.kept && x.cur?.mtime === x.mtime && x.size === x.cur.offset)) continue
            const r = await readJsonl(j, main, subs)
            if (stopped) return
            const left = r.p ? await store(agent, r.p, account) : []
            if (stopped) return // the DB may be closed
            // Turns left to a running chat turn: the last one is the state's; the others the state keeps. mtime -1: read
            // again next scan, if only to store them.
            const last = r.p?.turns.at(-1)?.turn
            const held = left.filter((t) => t.turn !== last)
            for (const [i, x] of r.read.entries())
              setCursor.run(
                x.path,
                !i && left.length ? -1 : x.mtime,
                x.offset,
                headOf(x.fd, x.offset),
                i ? null : JSON.stringify({ ...r.state, held }),
              )
          } catch (e) {
            console.warn(`duckdock hostd: usage scan of ${path}: ${(e as Error)?.message ?? e}`)
          } finally {
            for (const x of open) closeSync(x.fd)
          }
          await Bun.sleep(0)
        }
      }
    }
  }

  return {
    // One scan at a time: a call during one gets that one.
    run: (): Promise<void> =>
      (current ??= scan()
        .catch((e) => console.warn(`duckdock hostd: usage scan: ${(e as Error)?.message ?? e}`))
        .finally(() => (current = null))),
    running: () => current !== null,
    stop: () => ((stopped = true), current ?? Promise.resolve()),
    // duckdock chats with turns (after their last move here), no usage (every turn now records some), and no
    // transcript found for their agent session (cursor paths end in <agent session>.jsonl).
    missing: () =>
      db
        .query<{ n: number }, Bind>(`
          SELECT count(*) AS n FROM sessions s
          WHERE s.agent IN ('claude', 'codex')
            AND s.agent_session_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM events e
              WHERE e.session_id = s.id
                AND e.type = 'turn_end'
                AND e.ts >= coalesce((SELECT max(ts) FROM events m WHERE m.session_id = s.id AND m.type = 'moved'), 0)
            )
            AND NOT EXISTS (SELECT 1 FROM usage u WHERE u.agent = s.agent AND u.agent_session = s.agent_session_id)
            AND NOT EXISTS (SELECT 1 FROM usage_cursor c WHERE c.path LIKE '%' || s.agent_session_id || '.jsonl')
        `)
        .get()!.n,
  }
}
