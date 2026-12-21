import type { Database } from 'bun:sqlite'

import { zeroTokens } from '../adapters/turn-usage.ts'
import type {
  Account,
  AgentUsage,
  AgentKind,
  HostSettings,
  ProjectId,
  Result,
  TokenCounts,
  TurnUsage,
  UsageAgent,
  UsageReport,
  UsageRow,
  UsageState,
} from '../protocol.ts'
import { PENDING_ACCOUNT, periodOf } from '../protocol.ts'
import { priceOf } from './prices.ts'
import { type Bind, table } from './schema.ts'

export function usageTables(db: Database): void {
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT,
      agent TEXT,
      kind TEXT NOT NULL,
      label TEXT,
      email TEXT,
      PRIMARY KEY (id, agent)
    )
  `,
  )
  // Append-only, one row per turn x model (claude's subagents run other models). Context is copied into the row so a
  // report needs no JOIN and survives session, workspace and project removal. branch: the workspace's at that turn.
  // started: a live turn's turn_start; its span tells the transcript turns it covers (usage-scan).
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS usage (
      agent TEXT NOT NULL,
      agent_session TEXT NOT NULL,
      turn INTEGER NOT NULL,
      ts INTEGER NOT NULL,
      session_id TEXT,
      project_id TEXT,
      project_name TEXT,
      project_path TEXT,
      workspace_name TEXT,
      title TEXT,
      cwd TEXT,
      branch TEXT,
      account TEXT NOT NULL,
      model TEXT NOT NULL,
      tokens_in INTEGER,
      tokens_out INTEGER,
      cache_read INTEGER,
      cache_write INTEGER,
      cost_usd REAL,
      cost_estimated INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL,
      account_assumed INTEGER NOT NULL DEFAULT 0,
      started INTEGER,
      PRIMARY KEY (agent, agent_session, turn, model)
    )
  `,
  )
  db.run('CREATE INDEX IF NOT EXISTS usage_ts ON usage (ts)')
  // A claude transcript turn's prompt line uuid and the agent session (and its usage turn) that gave it first.
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS usage_prompt (
      agent TEXT NOT NULL,
      prompt TEXT NOT NULL,
      agent_session TEXT NOT NULL,
      turn INTEGER NOT NULL,
      PRIMARY KEY (agent, prompt)
    )
  `,
  )
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS usage_cursor (
      path TEXT PRIMARY KEY,
      mtime INTEGER NOT NULL,
      offset INTEGER NOT NULL,
      head TEXT,
      state TEXT
    )
  `,
  )
}

// before 0.12.0: a grok account's id was its xAI user id; now it is its email (accounts.ts byEmail). Its usage and the
// human's facts of it (HostSettings.accounts) move to the new id. An account with no email stays.
export function grokByEmail(db: Database): void {
  const old = db
    .query<{ id: string; email: string }, []>(`
      SELECT id, lower(email) AS email FROM accounts
      WHERE agent = 'grok' AND kind = 'subscription' AND email IS NOT NULL AND id <> lower(email)
    `)
    .all()
  if (!old.length) return
  db.transaction(() => {
    const row = db.query<{ json: string }, []>("SELECT json FROM settings WHERE scope = 'host'").get()
    const host: HostSettings = row ? JSON.parse(row.json) : {}
    for (const { id, email } of old) {
      db.query(`
        INSERT OR IGNORE INTO accounts
        SELECT ?, agent, kind, label, email FROM accounts WHERE agent = 'grok' AND id = ?
      `).run(email, id)
      db.query("UPDATE usage SET account = ? WHERE agent = 'grok' AND account = ?").run(email, id)
      db.query("DELETE FROM accounts WHERE agent = 'grok' AND id = ?").run(id)
      const { [`grok:${id}`]: own, ...rest } = host.accounts ?? {}
      if (own) host.accounts = { [`grok:${email}`]: own, ...rest }
    }
    if (row) db.query("UPDATE settings SET json = ? WHERE scope = 'host'").run(JSON.stringify(host))
  })()
}

export interface UsageInsert {
  agent: UsageAgent
  agentSession: string
  turn: number
  ts: number
  sessionId: string | null
  project: { id: string | null; name: string; path: string | null }
  workspaceName?: string
  title?: string
  cwd?: string
  branch?: string | null
  account: Account
  assumed: boolean
  source: 'live' | 'backfill' | 'transcript'
  usage: TurnUsage[]
  started?: number // live: the turn's start
}

const saveAccount = (db: Database, a: Account) =>
  db
    .query(`
      INSERT INTO accounts VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (id, agent) DO UPDATE
      SET kind = excluded.kind, label = coalesce(excluded.label, label), email = coalesce(excluded.email, email)
    `)
    .run(a.id, a.agent, a.kind, a.label ?? null, a.email ?? null)

// The resolved account to an agent's PENDING_ACCOUNT live rows: one turn's, or at start those a stopped hostd left (before then).
export function settleAccount(
  db: Database,
  a: Account,
  which: { agentSession: string; turn: number } | { before: number },
): void {
  saveAccount(db, a)
  if ('before' in which)
    db.query("UPDATE usage SET account = ? WHERE agent = ? AND account = ? AND source = 'live' AND ts < ?").run(
      a.id,
      a.agent,
      PENDING_ACCOUNT,
      which.before,
    )
  else
    db.query(`
      UPDATE usage
      SET account = ?
      WHERE agent = ? AND account = ? AND source = 'live' AND agent_session = ? AND turn = ?
    `).run(a.id, a.agent, PENDING_ACCOUNT, which.agentSession, which.turn)
}

// Each agent's PENDING_ACCOUNT live rows from before now, with the account resolve gives (best effort: a failure leaves them).
export async function settlePending(db: Database, resolve: (agent: AgentKind) => Promise<Account>): Promise<void> {
  const before = Date.now()
  for (const { agent } of db
    .query("SELECT DISTINCT agent FROM usage WHERE account = ? AND source = 'live'")
    .all(PENDING_ACCOUNT) as { agent: AgentKind }[]) {
    try {
      const a = await resolve(agent)
      if (a.id !== 'unknown') settleAccount(db, a, { before }) // an unresolved lookup leaves them pending for the next start
    } catch {}
  }
}

export function recordUsage(db: Database, u: UsageInsert): void {
  const a = u.account
  saveAccount(db, a)
  // Live rows are final; a transcript's turn may have been read half-written, so a re-parse updates its accounting (its
  // negative turn numbers never meet a live row's). Provenance and context stay the first read's: a removed chat's
  // backfilled rows stay its own.
  const onConflict =
    u.source === 'live'
      ? 'NOTHING'
      : `
        UPDATE
        SET tokens_in = excluded.tokens_in, tokens_out = excluded.tokens_out, cache_read = excluded.cache_read,
          cache_write = excluded.cache_write, cost_usd = excluded.cost_usd, cost_estimated = excluded.cost_estimated
      `
  const ins = db.query(`
    INSERT INTO usage (
      agent, agent_session, turn, ts, session_id, project_id, project_name, project_path, workspace_name, title, cwd,
      branch, account, model, tokens_in, tokens_out, cache_read, cache_write, cost_usd, cost_estimated, source,
      account_assumed, started
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (agent, agent_session, turn, model) DO ${onConflict}
  `)
  for (const m of u.usage) {
    const t = m.tokens
    const priced = m.costUsd === undefined
    ins.run(
      u.agent,
      u.agentSession,
      u.turn,
      u.ts,
      u.sessionId,
      u.project.id,
      u.project.name,
      u.project.path,
      u.workspaceName ?? null,
      u.title ?? null,
      u.cwd ?? null,
      u.branch ?? null,
      a.id,
      m.model,
      t.in,
      t.out,
      t.cacheRead,
      t.cacheWrite,
      m.costUsd ?? priceOf(m.model, t, m.long, m),
      priced ? 1 : 0,
      u.source,
      u.assumed ? 1 : 0,
      u.started ?? null,
    )
  }
}

// usage's row (recordUsage writes every token count) with the report's state; accounts' row.
type UsageDbRow = {
  agent: UsageAgent
  agent_session: string
  turn: number
  ts: number
  session_id: string | null
  project_id: ProjectId | null
  project_name: string
  project_path: string | null
  workspace_name: string | null
  title: string | null
  cwd: string | null
  branch: string | null
  account: string
  model: string
  tokens_in: number
  tokens_out: number
  cache_read: number
  cache_write: number
  cost_usd: number | null
  cost_estimated: number
  source: string
  account_assumed: number
  started: number | null
  state: UsageState
  project_state: UsageRow['projectState']
}
type AccountRow = { id: string; agent: UsageAgent; kind: Account['kind']; label: string | null; email: string | null }
// A row's cwd under hostd's own worktree or gate dirs (?3, ?4), and under a live workspace's dir: a hand-run agent there
// is outside duckdock, not a chat gone.
const OWN_DIR = '(substr(u.cwd, 1, length(?3)) = ?3 OR substr(u.cwd, 1, length(?4)) = ?4)'
const LIVE_DIR = `EXISTS (
  SELECT 1 FROM workspaces lw
  WHERE lw.archived_at IS NULL AND (u.cwd = lw.dir OR substr(u.cwd, 1, length(lw.dir) + 1) = lw.dir || '/')
)`
export function usageReport(
  db: Database,
  p: { from: number; to: number; by: 'day' | 'week'; tz: string },
  home: string,
  names?: Record<string, { name?: string }>,
): Omit<UsageReport, 'missing' | 'scanning'> {
  // State is read now: session gone → removed, it or its workspace archived → archived. No session in hostd's own
  // worktree or gate dirs, outside a live workspace: a chat or factory run whose session row is gone → removed.
  // Project state: the project's own.
  const rows = db
    .query<UsageDbRow, Bind>(`
      SELECT
        u.*,
        CASE
          WHEN u.session_id IS NULL AND ${OWN_DIR} AND NOT ${LIVE_DIR} THEN 'removed'
          WHEN u.session_id IS NULL THEN 'external'
          WHEN s.id IS NULL THEN 'removed'
          WHEN w.archived_at IS NOT NULL OR s.chat_archived_at IS NOT NULL THEN 'archived'
          ELSE 'live'
        END AS state,
        CASE WHEN u.project_id IS NULL THEN 'external' WHEN p.id IS NULL THEN 'removed' ELSE 'live' END AS project_state
      FROM usage u
      LEFT JOIN sessions s ON s.id = u.session_id
      LEFT JOIN workspaces w ON w.id = s.workspace_id
      LEFT JOIN projects p ON p.id = u.project_id
      WHERE u.ts >= ?1 AND u.ts < ?2
      ORDER BY u.ts
    `)
    .all(p.from, p.to, `${home}/wt/`, `${home}/views/`) // no node:path: the app bundles this module
  // An account is assumed only where the agent has more than one real account to choose from.
  const choice = new Set(
    db
      .query<{ agent: UsageAgent }, Bind>(`
        SELECT agent FROM accounts
        WHERE kind <> 'other' AND id <> 'unknown'
        GROUP BY agent
        HAVING count(*) > 1
      `)
      .all()
      .map((a) => a.agent),
  )
  // A turn's message goes to its primary model's row: most output tokens, a tie to the first name.
  const primary = new Map<string, UsageDbRow>()
  for (const r of rows) {
    const k = `${r.agent} ${r.agent_session}:${r.turn}`,
      p = primary.get(k)
    if (!p || r.tokens_out > p.tokens_out || (r.tokens_out === p.tokens_out && r.model < p.model)) primary.set(k, r)
  }
  // ponytail: groups in JS (SQLite has no IANA tz); a SQL GROUP BY on precomputed local days if reports get slow.
  const groups = new Map<string, { row: UsageRow; sessions: Set<string>; messages: Set<string> }>()
  for (const r of rows) {
    const period = periodOf(r.ts, p.by, p.tz)
    const key = JSON.stringify([period, r.project_id ?? r.project_name, r.agent, r.account, r.model, r.state])
    let g = groups.get(key)
    if (!g) {
      g = {
        row: {
          period,
          project: { id: r.project_id, name: r.project_name, path: r.project_path },
          agent: r.agent,
          account: r.account,
          model: r.model,
          state: r.state,
          projectState: r.project_state,
          sessions: 0,
          sessionIds: [],
          messages: 0,
          tokens: zeroTokens(),
          costUsd: 0,
          unpriced: false,
          estimated: false,
          assumed: false,
        },
        sessions: new Set(),
        messages: new Set(),
      }
      groups.set(key, g)
    }
    const t: TokenCounts = g.row.tokens
    t.in += r.tokens_in
    t.out += r.tokens_out
    t.cacheRead += r.cache_read
    t.cacheWrite += r.cache_write
    if (r.cost_usd === null) g.row.unpriced = true
    else g.row.costUsd += r.cost_usd
    g.row.estimated ||= !!r.cost_estimated
    g.row.assumed ||= !!r.account_assumed && choice.has(r.agent)
    g.sessions.add(r.agent_session)
    if (primary.get(`${r.agent} ${r.agent_session}:${r.turn}`) === r) g.messages.add(`${r.agent_session}:${r.turn}`)
  }
  const out = [...groups.values()].map((g) => ({
    ...g.row,
    sessions: g.sessions.size,
    sessionIds: [...g.sessions],
    messages: g.messages.size,
  }))
  const seen = new Set(out.map((r) => `${r.agent}:${r.account}`))
  const accounts = db
    .query<AccountRow, Bind>('SELECT * FROM accounts')
    .all()
    .filter((a) => seen.has(`${a.agent}:${a.id}`))
    .map((a): Account => {
      const name = names?.[`${a.agent}:${a.id}`]?.name
      return {
        id: a.id,
        agent: a.agent,
        kind: a.kind,
        ...(a.label && { label: a.label }),
        ...(a.email && { email: a.email }),
        ...(name && { name }),
      }
    })
  return { rows: out, accounts }
}

export function usageByBranch(db: Database, p: { from?: number; to?: number }): Result<'usage.byBranch'> {
  return db
    .query<
      Omit<Result<'usage.byBranch'>[number], 'estimated' | 'unpriced'> & { estimated: number; unpriced: number },
      Bind
    >(`
      SELECT
        branch, coalesce(sum(cost_usd), 0) AS costUsd,
        count(DISTINCT agent || ' ' || agent_session || ':' || turn) AS turns,
        max(cost_estimated) AS estimated, max(cost_usd IS NULL) AS unpriced
      FROM usage
      WHERE branch IS NOT NULL AND ts >= ? AND ts < ?
      GROUP BY branch
      ORDER BY costUsd DESC, branch
    `)
    .all(p.from ?? 0, p.to ?? Number.MAX_SAFE_INTEGER)
    .map((r) => ({ ...r, estimated: !!r.estimated, unpriced: !!r.unpriced }))
}

const DAY_MS = 86_400_000
// An account's USD over the last 24 h and 30 days, rolling (AgentUsage.spent); unpriced: a row of the 30 days has
// no cost.
export function spentOf(
  db: Database,
  agent: UsageAgent,
  account: string,
  now: number,
): NonNullable<AgentUsage['spent']> {
  const r = db
    .query<{ day: number; month: number; unpriced: number }, Bind>(`
      SELECT
        coalesce(sum(CASE WHEN ts >= ? THEN cost_usd END), 0) AS day, coalesce(sum(cost_usd), 0) AS month,
        coalesce(max(cost_usd IS NULL), 0) AS unpriced
      FROM usage
      WHERE agent = ? AND account = ? AND ts >= ? AND ts <= ?
    `)
    .get(now - DAY_MS, agent, account, now - 30 * DAY_MS, now)!
  return { day: r.day, month: r.month, unpriced: !!r.unpriced }
}
