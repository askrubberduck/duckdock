// The store of the line itself: items, runs, the log, events, verdicts, results and providers.
import type { SQLQueryBindings } from 'bun:sqlite'

import {
  type FactoryLogCode,
  hasPr,
  type HelperId,
  isBegun,
  isOffLine,
  takesWip,
  type FactoryEvent,
  type EndId,
  atGate,
  baseOf,
  placeOf,
  queueOf,
  type Standing,
  type FactoryVerdict,
  type FactoryLogWhy,
  type FactoryWhy,
  FOREMAN_BY,
  type FactoryWrite,
  type ProjectId,
  type SessionId,
  whyText,
  loggedAs,
  HUMAN_BY,
} from '../../../protocol.ts'
import type { Bind } from '../../schema.ts'
import { unready } from '../policy/policy.ts'
import {
  type ItemRow,
  type RunRow,
  type LogRow,
  type By,
  type VerdictRow,
  type ResultRow,
  type Out,
  type ProviderRow,
  type ProviderWas,
  type Run,
  type StoreCtx,
  inPlaces,
  outOf,
  baseSql,
  placeSql,
  RUN_PLACE,
  STANDING,
  whyOf,
  type ItemPatch,
  fastSql,
} from './rows.ts'

// An item's builder binding's chat (factory_chats), the item aliased i.
const BUILDER = `SELECT session FROM factory_chats c
  WHERE c.project = i.project AND c.key = i.key AND c.run = i.run AND c.role = 'builder'`

const PLACE = placeSql()
// A journal's move that landed its work: into the window, or into the first step after the merge.
const LANDED = `${baseSql('to_state')} = 'window' AND ${baseSql('from_state')} IS NOT 'window'`
// A run in its held window, where a revert still escapes it.
const HOLDS = `${baseSql('step')} = 'window'`
const sameRun = (t: string) => `${t}.project = l.project AND ${t}.key = l.key AND ${t}.run = l.run`
// The place in column c is a PR's.
const inPr = (c: string) => `coalesce(${baseSql(c)}, '') IN (${inPlaces(hasPr)})`
type Stood = Pick<ItemRow, keyof Standing | 'hold'>

// The line's rows: items, runs, log, events, verdicts, results and the providers out.
export function lineStore({ raw, whereOf, PENDING }: StoreCtx) {
  return {
    itemsIn: (project: string) =>
      raw.query<ItemRow, Bind>('SELECT * FROM factory_items WHERE project = ?').all(project),
    withAsk: () => raw.query<ItemRow, Bind>('SELECT * FROM factory_items WHERE ask IS NOT NULL').all(),
    dropAsk: (r: Pick<ItemRow, 'project' | 'key'>) =>
      raw.query('UPDATE factory_items SET ask = NULL WHERE project = ? AND key = ?').run(r.project, r.key),
    // The columns set without updated_at: the item did not move.
    setBuilderModel: (project: string, key: string, model: string) =>
      raw.query('UPDATE factory_items SET builder_model = ? WHERE project = ? AND key = ?').run(model, project, key),
    setPollAt: (r: Pick<ItemRow, 'project' | 'key'>, at: number) =>
      raw.query('UPDATE factory_items SET poll_at = ? WHERE project = ? AND key = ?').run(at, r.project, r.key),
    setStepAt: (r: Pick<ItemRow, 'project' | 'key'>, at: number) =>
      raw.query('UPDATE factory_items SET step_at = ? WHERE project = ? AND key = ?').run(at, r.project, r.key),
    setWatch: (project: string, key: string, note: string | null) =>
      raw.query('UPDATE factory_items SET watch = ? WHERE project = ? AND key = ?').run(note, project, key),
    setReason: (project: string, key: string, w: FactoryWhy) =>
      raw
        .query('UPDATE factory_items SET reason = ?, why = ? WHERE project = ? AND key = ?')
        .run(whyText(w), JSON.stringify(w), project, key),
    setBlockers: (project: string, key: string, w: FactoryWhy, by: string | null) =>
      raw
        .query('UPDATE factory_items SET reason = ?, why = ?, blocked_by = ? WHERE project = ? AND key = ?')
        .run(whyText(w), JSON.stringify(w), by, project, key),
    setMergeWait: (project: string, key: string, w: FactoryWhy | null) =>
      raw
        .query('UPDATE factory_items SET merge_why = ? WHERE project = ? AND key = ?')
        .run(w && JSON.stringify(w), project, key),
    setReleaseWait: (project: string, key: string, w: FactoryWhy) =>
      raw
        .query('UPDATE factory_items SET release_why = ? WHERE project = ? AND key = ?')
        .run(JSON.stringify(w), project, key),
    // A release found once: the rows changed (0: set already, or another run now).
    setRelease: (r: Run, tag: string) =>
      raw
        .query('UPDATE factory_items SET release = ? WHERE project = ? AND key = ? AND run = ? AND release IS NULL')
        .run(tag, r.project, r.key, r.run).changes,
    setReleased: (project: string, key: string, run: number, made: string) =>
      raw
        .query(`
          UPDATE factory_items
          SET release = ?, release_why = NULL
          WHERE project = ? AND key = ? AND run = ? AND release IS NULL
        `)
        .run(made, project, key, run).changes,
    // The keys released in tag (factory.list releases).
    releasedIn: (project: string, tag: string) =>
      raw
        .query<{ n: number }, Bind>(
          'SELECT count(DISTINCT key) AS n FROM factory_items WHERE project = ? AND release = ?',
        )
        .get(project, tag)!.n,
    // factory_providers: the out ones (by until), one's row out or back, put out, back at a time.
    providersOut: () =>
      raw
        .query<ProviderRow, Bind>('SELECT * FROM factory_providers WHERE until IS NOT NULL ORDER BY key')
        .all()
        .map(outOf),
    providerOut: (key: string) =>
      ((r) => (r && r.until !== null ? outOf(r) : null))(
        raw.query<ProviderRow, Bind>('SELECT * FROM factory_providers WHERE key = ?').get(key),
      ),
    providerWas: (key: string) =>
      raw.query<ProviderWas, Bind>('SELECT until, waits, back_at FROM factory_providers WHERE key = ?').get(key)
      ?? null,
    putOut: (e: Out) =>
      raw
        .query(`
          INSERT OR REPLACE INTO factory_providers (
            key, agent, account, label, until, reason, waits, project, reset_at, back_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        `)
        .run(e.key, e.agent, e.account, e.label ?? null, e.until, e.reason, e.waits, e.project, e.reset_at),
    providerBack: (key: string, at: number) =>
      raw.query('UPDATE factory_providers SET until = NULL, back_at = ? WHERE key = ?').run(at, key),
    // The items at work (takesWip): those a provider outage holds.
    running: () =>
      raw.query<ItemRow, Bind>(`SELECT * FROM factory_items WHERE ${PLACE} IN (${inPlaces(takesWip)})`).all(),
    inWorkspace: (workspace: string) =>
      raw.query<Stood, Bind>(`SELECT ${STANDING} FROM factory_items WHERE workspace = ?`).all(workspace),
    // One model in one form: the latest form a builder that asked for it so (agent and model) reported.
    reportedModel: (project: string, agent: string, asked: string | null) =>
      raw
        .query<{ m: string | null }, Bind>(`
          SELECT builder_model AS m
          FROM (
            SELECT builder_model, builder_asked, builder_agent, updated_at AS t FROM factory_items
            WHERE project = ?1
            UNION ALL
            SELECT builder_model, builder_asked, builder_agent, ts FROM factory_runs
            WHERE project = ?1
          )
          WHERE builder_agent = ?2 AND builder_asked IS ?3 AND builder_model IS NOT builder_asked
          ORDER BY t DESC
          LIMIT 1
        `)
        .get(project, agent, asked)?.m,
    // A run's spent, its item's or its row's.
    spentOf: (project: string, key: string, run: number) =>
      raw
        .query<Pick<ItemRow, 'spent'>, Bind>(`
          SELECT spent FROM factory_items
          WHERE project = ?1 AND key = ?2 AND run = ?3
          UNION ALL
          SELECT spent FROM factory_runs
          WHERE project = ?1 AND key = ?2 AND run = ?3
        `)
        .get(project, key, run)?.spent,
    // The project's items with what holds each (the foreman's view of the line).
    linksOf: (project: string) =>
      raw
        .query<
          Pick<ItemRow, 'key' | 'prompt' | 'reason' | 'why' | 'blocked' | 'blocked_by' | 'created_at'> & Stood,
          Bind
        >(`
          SELECT key, prompt, reason, why, blocked, blocked_by, created_at, ${STANDING} FROM factory_items
          WHERE project = ?
          ORDER BY created_at
        `)
        .all(project),
    onLine: (project: string) =>
      raw
        .query<Pick<ItemRow, 'key' | 'prompt'> & Stood, Bind>(`
          SELECT key, prompt, ${STANDING} FROM factory_items
          WHERE project = ? AND ${PLACE} NOT IN (${inPlaces(isOffLine)})
        `)
        .all(project),
    pendingWrites: (project: string) =>
      raw
        .query<ItemRow, Bind>(`
          SELECT * FROM factory_items
          WHERE project = ? AND writes IS NOT NULL AND ${PLACE} IN (${PENDING})
        `)
        .all(project),
    // A project's queue, in its order, and a new place in it.
    queueOf: (project: string) =>
      queueOf(
        raw
          .query<Pick<ItemRow, 'key' | 'rank' | 'blocked' | 'created_at'> & Stood, Bind>(
            `SELECT key, rank, ${STANDING}, blocked, created_at FROM factory_items WHERE project = ? AND ${PLACE} = 'queued'`,
          )
          .all(project),
        (x) => x.created_at,
      ),
    setRank: (project: string, key: string, rank: number) =>
      raw.query('UPDATE factory_items SET rank = ? WHERE project = ? AND key = ?').run(rank, project, key),
    queuedCount: (project: string) =>
      raw
        .query<{ n: number }, Bind>(`SELECT count(*) AS n FROM factory_items WHERE project = ? AND ${PLACE} = 'queued'`)
        .get(project)!.n,
    // tick's and prPoll's: the items each pass acts on.
    // session: its builder binding's chat (factory_chats), if any.
    toTick: () =>
      raw
        .query<ItemRow & { session: SessionId | null }, Bind>(`
          SELECT *, (${BUILDER}) AS session FROM factory_items i
          WHERE ${PLACE} IN (${inPlaces((p) => p === 'queued' || takesWip(p) || p === 'hold')})
          ORDER BY rank, created_at
        `)
        .all(),
    // What may wait for the human's word, for the foreman: the work under way before the gate.
    toAdvise: () =>
      raw
        .query<ItemRow, Bind>(`
          SELECT * FROM factory_items
          WHERE hold = 1 OR asking IS NOT NULL OR dispute IS NOT NULL OR ${PLACE} = 'proposed'
          ORDER BY ${PLACE} = 'proposed', rank, created_at
        `)
        .all(),
    // At a project's step past the PR, not the human's: no wip place.
    pastPr: () =>
      raw
        .query<ItemRow, Bind>(
          `SELECT * FROM factory_items WHERE hold = 0 AND ${fastSql('step')} ORDER BY rank, created_at`,
        )
        .all(),
    owingPr: () =>
      raw
        .query<ItemRow, Bind>(
          `SELECT * FROM factory_items WHERE ${PLACE} IN (${inPlaces(hasPr)}) AND (comment IS NOT NULL OR closes = 1)`,
        )
        .all(),
    // Tickets that an edit may let go (factory-policy unready): prPoll reads them again.
    unready: () =>
      raw
        .query<ItemRow, Bind>(`SELECT * FROM factory_items WHERE ${PLACE} IN (${inPlaces(atGate)})`)
        .all()
        .filter((r) => unready(r, whyOf(r.why))),
    queuedBlocked: () =>
      raw.query<ItemRow, Bind>(`SELECT * FROM factory_items WHERE ${PLACE} = 'queued' AND blocked = 1`).all(),
    // The merged runs held, the items' then the runs' rows.
    held: () => [
      ...raw
        .query<ItemRow, Bind>(`SELECT * FROM factory_items WHERE ${PLACE} = 'window' AND merged_at IS NOT NULL`)
        .all(),
      ...raw
        .query<RunRow, Bind>(`SELECT * FROM factory_runs WHERE ${RUN_PLACE} = 'window' AND merged_at IS NOT NULL`)
        .all(),
    ],
    keptSince: (since: number) =>
      raw
        .query<ItemRow, Bind>(
          `SELECT * FROM factory_items WHERE ${PLACE} = 'kept' AND release IS NULL AND merged_at > ?`,
        )
        .all(since),
    inPr: () => raw.query<ItemRow, Bind>(`SELECT * FROM factory_items WHERE ${PLACE} IN (${inPlaces(hasPr)})`).all(),
    // A new item at the gate (a ticket's, its draft; f: more columns), replacing its key's row. Its ver goes on from
    // the replaced row's: a decision made on that row never matches the new one (factory/machine.ts apply).
    putGate: (
      project: string,
      key: string,
      prompt: string,
      url: string,
      run: number,
      source: string,
      spawned: string | null,
      now: number,
      f: Record<string, SQLQueryBindings>,
    ) => {
      const ks = Object.keys(f)
      raw
        .query(`
          INSERT OR REPLACE INTO factory_items (
            project, key, phase, prompt, url, run, source, spawned_from,
            created_at, updated_at, ver${ks.map((k) => `, ${k}`).join('')}
          )
          VALUES (
            ?1, ?2, 'proposed', ?3, ?4, ?5, ?6, ?7, ?8, ?8,
            coalesce((SELECT ver + 1 FROM factory_items WHERE project = ?1 AND key = ?2), 0)${ks.map((_, i) => `, ?${i + 9}`).join('')}
          )
        `)
        .run(project, key, prompt, url, run, source, spawned, now, ...Object.values(f))
    },
    putResearch: (project: string, key: string, prompt: string, from: string, now: number) =>
      raw
        .query(`
          INSERT INTO factory_items (
            project, key, phase, prompt, run, spawned_from, kind, done, file, created_at, updated_at
          )
          VALUES (?, ?, 'queued', ?, 1, ?, 'research', 'document', 1, ?, ?)
        `)
        .run(project, key, prompt, from, now, now),
    putProposal: (
      project: string,
      key: string,
      prompt: string,
      from: string,
      kind: string,
      done: string,
      at: 'deferred' | 'proposed',
      now: number,
    ) =>
      raw
        .query(`
          INSERT INTO factory_items (
            project, key, phase, prompt, run, source, spawned_from, kind, done, created_at, updated_at
          )
          VALUES (?, ?, ?, ?, 1, 'agent', ?, ?, ?, ?, ?)
        `)
        .run(project, key, at, prompt, from, kind, done, now, now),
    // A line chat's write batch: the open one of its item, a new one.
    openBatch: (project: string, from: string) =>
      raw
        .query<ItemRow, Bind>(`
          SELECT * FROM factory_items
          WHERE project = ? AND spawned_from = ? AND ${PLACE} = 'proposed' AND writes IS NOT NULL
          ORDER BY created_at DESC
          LIMIT 1
        `)
        .get(project, from),
    putBatch: (project: string, key: string, prompt: string, from: string, writes: FactoryWrite[], t: number) =>
      raw
        .query(`
          INSERT INTO factory_items (
            project, key, phase, prompt, run, source, spawned_from, kind, done, writes, created_at, updated_at
          )
          VALUES (?, ?, 'proposed', ?, 1, 'agent', ?, 'code', 'commits', ?, ?, ?)
        `)
        .run(project, key, prompt, from, JSON.stringify(writes), t, t),
    // An FP-<n>'s run under its ticket's key: its rows, and who waits for it, take the new key. Its file stays: the
    // ticket's claim is still owed (factory/gate.ts file).
    rename: (r: Run, key: string) => {
      for (const t of [
        'factory_items',
        'factory_log',
        'factory_verdicts',
        'factory_talk',
        'factory_advice',
        'factory_ruled',
        'factory_results',
        'factory_decisions',
        'factory_chats',
        'factory_failures',
      ])
        raw.query(`UPDATE ${t} SET key = ? WHERE project = ? AND key = ? AND run = ?`).run(key, r.project, r.key, r.run)
      for (const c of ['blocked_by', 'gate_by'])
        raw
          .query(`UPDATE factory_items SET ${c} = replace(${c}, ?, ?) WHERE project = ? AND ${c} IS NOT NULL`)
          .run(JSON.stringify(r.key), JSON.stringify(key), r.project) // who waits for it waits for its new key
      raw.query('UPDATE factory_causes SET item = ? WHERE project = ? AND item = ?').run(key, r.project, r.key)
      for (const f of ['$.key', '$.from'])
        raw
          .query(
            'UPDATE factory_offers SET body = json_set(body, ?, ?) WHERE project = ? AND json_extract(body, ?) = ?',
          )
          .run(f, key, r.project, f, r.key)
    },
    // The key's newest held run: its item's, else one its key was enqueued again over.
    heldOf: (project: string, key: string) =>
      raw
        .query<ItemRow, Bind>(`SELECT * FROM factory_items WHERE project = ?1 AND key = ?2 AND ${HOLDS}`)
        .get(project, key)
      ?? raw
        .query<RunRow, Bind>(`
          SELECT * FROM factory_runs
          WHERE project = ? AND key = ? AND ${HOLDS}
          ORDER BY run DESC
          LIMIT 1
        `)
        .get(project, key),
    listItems: (project: string | undefined) => {
      const w = whereOf(project)
      return raw.query<ItemRow, Bind>(`SELECT * FROM factory_items ${w[0]} ORDER BY rank, created_at`).all(...w[1])
    },

    // factory_runs: a key's earlier runs, kept as it was enqueued again.
    runsIn: (project: string) => raw.query<RunRow, Bind>('SELECT * FROM factory_runs WHERE project = ?').all(project),
    runStates: (project: string, key: string) =>
      raw
        .query<Pick<RunRow, 'run' | keyof Standing>, Bind>(
          'SELECT run, phase, step, end FROM factory_runs WHERE project = ? AND key = ? ORDER BY run',
        )
        .all(project, key),
    runOf: (project: string, key: string, run: number) =>
      raw
        .query<RunRow, Bind>('SELECT * FROM factory_runs WHERE project = ? AND key = ? AND run = ?')
        .get(project, key, run),
    escapedRun: (project: string, key: string) =>
      raw
        .query<RunRow, Bind>(`
          SELECT * FROM factory_runs
          WHERE project = ? AND key = ? AND end = 'escaped'
          ORDER BY run DESC
          LIMIT 1
        `)
        .get(project, key),
    chargeRunOf: (r: Run, usd: number) =>
      raw
        .query('UPDATE factory_runs SET spent = spent + ? WHERE project = ? AND key = ? AND run = ?')
        .run(usd, r.project, r.key, r.run),
    setRunModel: (r: Run, model: string) =>
      raw
        .query('UPDATE factory_runs SET builder_model = ? WHERE project = ? AND key = ? AND run = ?')
        .run(model, r.project, r.key, r.run),
    // A held run's end on its row, if it is still from: the rows changed.
    setRunEnd: (r: Pick<RunRow, 'project' | 'key' | 'run' | keyof Standing>, to: EndId) =>
      raw
        .query(`
          UPDATE factory_runs SET phase = 'ended', step = NULL, end = ?
          WHERE project = ? AND key = ? AND run = ? AND ${RUN_PLACE} = ?
        `)
        .run(to, r.project, r.key, r.run, placeOf(r)).changes,
    // The item's run kept as its key is enqueued again, at the place that setRunEnd ends: its window, also from a step of
    // the project's after its merge.
    keepRun: (old: ItemRow) =>
      raw
        .query(`
          INSERT INTO factory_runs (
            project, key, run, phase, step, end, spent, ts, reason, workspace, pr_base, merged_at, kind,
            accepted_by, prompt, done, builder_agent, builder_model, builder_asked, ticket_at, spec
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          old.project,
          old.key,
          old.run,
          old.phase,
          old.step && baseOf(old.step),
          old.end,
          old.spent,
          Date.now(),
          old.reason,
          old.workspace,
          old.pr_base,
          old.merged_at,
          old.kind,
          old.accepted_by,
          old.prompt,
          old.done,
          old.builder_agent,
          old.builder_model,
          old.builder_asked,
          old.ticket_at,
          old.spec,
        ),

    // factory_log: each move and note of an item's run.
    log: (r: Run, from: string | null, to: string, why: FactoryLogWhy, w: By = {}) => {
      const { code, reason } = loggedAs(why)
      raw
        .query(`
          INSERT INTO factory_log (project, key, ts, from_state, to_state, reason, run, by, code)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(r.project, r.key, Date.now(), from, to, reason, r.run, w.by ?? null, code)
    },
    logOf: (project: string) =>
      raw.query<LogRow, Bind>('SELECT * FROM factory_log WHERE project = ? ORDER BY rowid').all(project),
    movesIn: (project: string) =>
      raw
        .query<Pick<LogRow, 'key' | 'run' | 'to_state' | 'ts'>, Bind>(`
          SELECT key, run, to_state, ts FROM factory_log
          WHERE project = ? AND from_state IS NOT to_state
          ORDER BY rowid
        `)
        .all(project),
    // When the run's journal got its last row (0: none).
    lastLogAt: (r: Run) =>
      raw
        .query<Pick<LogRow, 'ts'>, Bind>(`
          SELECT ts FROM factory_log
          WHERE project = ? AND key = ? AND run = ?
          ORDER BY rowid DESC
          LIMIT 1
        `)
        .get(r.project, r.key, r.run)?.ts ?? 0,
    // The last move to the run's to: its reason.
    movedTo: (r: Run, to: string) =>
      raw
        .query<Pick<LogRow, 'reason'>, Bind>(`
          SELECT reason FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND ${baseSql('to_state')} = ?
            AND ${baseSql('from_state')} IS NOT ${baseSql('to_state')}
          ORDER BY rowid DESC
          LIMIT 1
        `)
        .get(r.project, r.key, r.run, to)?.reason as string | null | undefined,
    // Whether the run is at its build because the human, or the foreman's rule, sent it back there from a park.
    sentBack: (r: Run) => {
      const m = raw
        .query<Pick<LogRow, 'by' | 'from_state'>, Bind>(`
          SELECT by, from_state FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND to_state = 'build' AND from_state IS NOT 'build'
          ORDER BY rowid DESC
          LIMIT 1
        `)
        .get(r.project, r.key, r.run)
      return m?.from_state === 'hold' && (m.by === HUMAN_BY || m.by === FOREMAN_BY)
    },
    // Whether by moved the run since ts.
    movedSince: (r: Run, by: string, ts: number) =>
      !!raw
        .query<{ n: number }, Bind>(`
          SELECT 1 AS n FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND by = ? AND ts >= ? AND from_state IS NOT to_state
          LIMIT 1
        `)
        .get(r.project, r.key, r.run, by, ts),
    // The run's first move to its work (isBegun): when it started (null: never).
    runStart: (r: Run) =>
      raw
        .query<Pick<LogRow, 'ts'>, Bind>(`
          SELECT ts FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND ${baseSql('to_state')} IN (${inPlaces(isBegun)})
            AND from_state IS NOT to_state
          ORDER BY rowid
          LIMIT 1
        `)
        .get(r.project, r.key, r.run)?.ts ?? null,
    // The run's PR, as its log names it: the last move into pr that opened it (no note into pr names a URL).
    prOf: (r: Run) =>
      raw
        .query<Pick<LogRow, 'reason'>, Bind>(`
          SELECT reason FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND to_state = 'pr' AND code = 'pr'
          ORDER BY rowid DESC
          LIMIT 1
        `)
        .get(r.project, r.key, r.run)?.reason as string | undefined,
    reasonsOf: (r: Run) =>
      raw
        .query<Pick<LogRow, 'reason'>, Bind>(`
          SELECT reason FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND reason IS NOT NULL
          ORDER BY rowid
        `)
        .all(r.project, r.key, r.run),
    startedRun: (r: Run) =>
      raw
        .query(`
          SELECT 1 FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND ${baseSql('to_state')} IN (${inPlaces(isBegun)})
        `)
        .get(r.project, r.key, r.run),
    // Whether it was last queued by its ticket alone, with no press of the human's.
    readyAlone: (r: Run) =>
      raw
        .query<Pick<LogRow, 'code'>, Bind>(`
          SELECT code FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND to_state = 'queued' AND from_state IS NOT 'queued'
          ORDER BY rowid DESC LIMIT 1
        `)
        .get(r.project, r.key, r.run)?.code === 'ready',
    // Whether the run was at its build: a project's step before it is done then.
    wasBuilt: (r: Run) =>
      !!raw
        .query(`
          SELECT 1 FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND to_state = 'build'
        `)
        .get(r.project, r.key, r.run),
    // The week cap's runs: those at work since then that started with no press of the human's (the last move to
    // the queue before it says so; counted from their work), and those that the foreman sent back or started again since.
    goesSince: (project: string, since: number) =>
      raw
        .query<Pick<LogRow, 'key' | 'run'>, Bind>(`
          SELECT DISTINCT key, run FROM factory_ruled
          WHERE project = ?1 AND ts >= ?2 AND kind IN ('review', 'fault') AND result IS NOT 'failed'
          UNION
          SELECT DISTINCT key, run FROM factory_log l
          WHERE project = ?1 AND ts >= ?2 AND ${baseSql('to_state')} IN (${inPlaces(isBegun)})
            AND (
              SELECT code FROM factory_log e
              WHERE ${sameRun('e')} AND e.rowid < l.rowid AND e.to_state = 'queued' AND e.from_state IS NOT 'queued'
              ORDER BY e.rowid DESC LIMIT 1
            ) = 'ready'
        `)
        .all(project, since),
    // The project's merges (reason: the landed SHA; from pr, or a run's work landed outside the line), a later run's merge or the human's settle of a run, escapes since.
    merges: (project: string) =>
      raw
        .query<Pick<LogRow, 'key' | 'run' | 'reason'>, Bind>(`
          SELECT key, run, reason FROM factory_log
          WHERE project = ? AND ${LANDED}
        `)
        .all(project),
    // What landed since then, the newest n, by the runs that the line still holds.
    landedLast: (project: string, since: number, n: number) =>
      raw
        .query<Pick<ItemRow, 'key' | 'prompt'> & { ts: number }, Bind>(`
          SELECT i.key, i.prompt, max(l.ts) AS ts FROM factory_log l
          JOIN factory_items i ON i.project = l.project AND i.key = l.key AND i.run = l.run
          WHERE l.project = ? AND l.ts >= ?
            AND l.rowid IN (SELECT rowid FROM factory_log WHERE ${LANDED})
          GROUP BY l.key
          ORDER BY ts DESC LIMIT ?
        `)
        .all(project, since, n),
    // An escape no longer blocks a release (R2) once a later run of its key merged or the human settled it.
    settledRun: (project: string, key: string, run: number) =>
      !!raw
        .query(`
          SELECT 1 FROM factory_log
          WHERE project = ?
            AND key = ?
            AND (
              (run > ? AND ${LANDED})
              OR (run = ? AND code = 'settled')
            )
        `)
        .get(project, key, run, run),
    // How a run of the project that hostd merged as a change of this size, with nobody's accept, ended since; the newest first.
    aloneSince: (project: string, code: FactoryLogCode, since: number) =>
      raw
        .query<{ undone: number | null; kept: number | null }, Bind>(`
          SELECT
            (SELECT max(ts) FROM factory_log e WHERE ${sameRun('e')} AND e.to_state = 'escaped') AS undone,
            (SELECT max(ts) FROM factory_log e WHERE ${sameRun('e')} AND e.to_state = 'kept') AS kept
          FROM factory_log l
          WHERE project = ? AND code = ? AND by = 'rule merge' AND ts >= ?
          ORDER BY l.rowid DESC
        `)
        .all(project, code, since),
    // The small merges of a bot's tasks that the human signed, the newest first, and the tasks that they gave up after
    // the build. taken: they took it, and sent it back to no builder.
    signedOf: (bot: HelperId) =>
      raw
        .query<{ project: ProjectId; ts: number; taken: number; undone: number | null }, Bind>(`
          SELECT l.project, l.ts,
            l.code IS 'mergedSmall' AND NOT EXISTS (
              SELECT 1 FROM factory_log e
              WHERE ${sameRun('e')} AND e.by = '${HUMAN_BY}' AND e.from_state = 'hold' AND e.to_state = 'build'
            ) AS taken,
            (SELECT max(ts) FROM factory_log e WHERE ${sameRun('e')} AND e.to_state = 'escaped') AS undone
          FROM factory_log l
          JOIN factory_items i ON i.project = l.project AND i.key = l.key AND i.run = l.run
          WHERE i.bot = ? AND (
            (l.code = 'mergedSmall' AND l.by = '${HUMAN_BY}')
            OR (l.to_state = 'dropped' AND l.by = '${HUMAN_BY}' AND (l.from_state = 'hold' OR ${inPr('l.from_state')}))
            OR (l.to_state = 'closed' AND ${inPr('l.from_state')})
          )
          ORDER BY l.rowid DESC LIMIT 50
        `)
        .all(bot),
    // hostd merged this run with nobody's accept.
    mergedAlone: (r: Run) =>
      !!raw
        .query(`
          SELECT 1 FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND by = 'rule merge' AND code LIKE 'merged%'
        `)
        .get(r.project, r.key, r.run),
    // What a bot put on the line that has not landed or ended.
    ofBot: (bot: HelperId) =>
      raw
        .query<ItemRow, Bind>(`SELECT * FROM factory_items WHERE bot = ? AND ${PLACE} NOT IN (${inPlaces(isOffLine)})`)
        .all(bot),
    escapesSince: (project: string, since: number) =>
      raw
        .query<Pick<LogRow, 'key' | 'run'>, Bind>(`
          SELECT key, run FROM factory_log
          WHERE project = ? AND to_state = 'escaped' AND from_state IS NOT to_state AND ts > ?
        `)
        .all(project, since),
    proposals: (project: string, by: string) =>
      raw
        .query<{ n: number }, Bind>(`
          SELECT count(*) AS n FROM factory_log
          WHERE project = ? AND from_state IS NULL AND reason = ?
        `)
        .get(project, by)!.n,
    listLog: (project: string | undefined) => {
      const w = whereOf(project)
      return raw
        .query<LogRow, Bind>(`
          SELECT * FROM (SELECT rowid, * FROM factory_log ${w[0]} ORDER BY rowid DESC LIMIT 500)
          ORDER BY rowid
        `)
        .all(...w[1])
    },

    // factory_events: one written, the waits and probes already written, the last 200 (of a project, else all), oldest first.
    putEvent: (project: ProjectId, what: FactoryEvent['what'], text: string | null, by: string | null = null) =>
      raw
        .query('INSERT INTO factory_events (project, ts, what, text, by) VALUES (?, ?, ?, ?, ?)')
        .run(project, Date.now(), what, text, by),
    // The wait last written since the project's latest candidate: a new candidate's first wait is written again.
    candidateWait: (project: ProjectId) =>
      raw
        .query<Pick<FactoryEvent, 'text'>, Bind>(`
          SELECT text FROM factory_events
          WHERE project = ?1
            AND what = 'wait'
            AND rowid > coalesce((SELECT max(rowid) FROM factory_events WHERE project = ?1 AND what = 'candidate'), 0)
          ORDER BY rowid DESC
          LIMIT 1
        `)
        .get(project)?.text,
    // A provider's last probe or back event (any project's): a probe is written once an outage, its first still out.
    providerEvent: (key: string) =>
      raw
        .query<Pick<FactoryEvent, 'what'>, Bind>(`
          SELECT what FROM factory_events
          WHERE what IN ('probe', 'back') AND text = ?
          ORDER BY rowid DESC
          LIMIT 1
        `)
        .get(key)?.what,
    listEvents: (project: string | undefined) => {
      const w = whereOf(project)
      return raw
        .query<FactoryEvent, Bind>(`
          SELECT project, ts, what, text, by
          FROM (SELECT rowid, * FROM factory_events ${w[0]} ORDER BY rowid DESC LIMIT 200)
          ORDER BY rowid
        `)
        .all(...w[1])
    },

    // factory_flakes: a round's flaky test files; a project's since ts, a count by file, most first (metrics).
    putFlake: (r: Run & Pick<ItemRow, 'round'>, file: string) =>
      raw
        .query('INSERT INTO factory_flakes (project, key, run, round, file, ts) VALUES (?, ?, ?, ?, ?, ?)')
        .run(r.project, r.key, r.run, r.round, file, Date.now()),
    dropFlakes: (r: Run & Pick<ItemRow, 'round'>) =>
      raw
        .query('DELETE FROM factory_flakes WHERE project = ? AND key = ? AND run = ? AND round = ?')
        .run(r.project, r.key, r.run, r.round),
    flakesOf: (r: Run & Pick<ItemRow, 'round'>) =>
      raw
        .query<{ file: string }, Bind>(
          'SELECT file FROM factory_flakes WHERE project = ? AND key = ? AND run = ? AND round = ? ORDER BY rowid',
        )
        .all(r.project, r.key, r.run, r.round)
        .map((f) => f.file),

    // factory_verdicts, factory_results: the reviews' verdicts, the documents handed in.
    // The run's latest verdict; round and seat: that round's, that seat's.
    verdict: (r: Run, round?: number, seat?: number) =>
      raw
        .query<VerdictRow, Bind>(`
          SELECT * FROM factory_verdicts
          WHERE project = ? AND key = ? AND run = ?
            ${round === undefined ? '' : 'AND round = ?'}
            ${seat === undefined ? '' : 'AND seat = ?'}
          ORDER BY rowid DESC
          LIMIT 1
        `)
        .get(
          ...[r.project, r.key, r.run, ...(round === undefined ? [] : [round]), ...(seat === undefined ? [] : [seat])],
        ),
    failedVerdicts: (r: Run) =>
      raw
        .query<Pick<VerdictRow, 'criteria' | 'notes'>, Bind>(`
          SELECT criteria, notes FROM factory_verdicts
          WHERE project = ? AND key = ? AND run = ? AND pass = 0
        `)
        .all(r.project, r.key, r.run),
    // A document that a review failed stays while its task is parked, for the human to read and to have judged by new
    // words. Work that goes on drops it, whatever the task was parked on last: its builder hands in another.
    refusedDoc: (r: Run & Pick<ItemRow, 'doc'>): Pick<ItemPatch, 'doc'> =>
      r.doc !== null
      && raw
        .query<object, Bind>(`
          SELECT 1 FROM factory_verdicts
          WHERE project = ? AND key = ? AND run = ? AND pass = 0
            AND round > (SELECT round FROM factory_results WHERE rowid = ?)
        `)
        .get(r.project, r.key, r.run, r.doc)
        ? { doc: null }
        : {},
    // The run's verdicts of the rounds after from, in round order.
    verdictsAfter: (r: Run, from: number) =>
      raw
        .query<Pick<VerdictRow, 'round' | 'seat' | 'sha' | 'agent' | 'criteria' | 'ts'>, Bind>(`
          SELECT round, seat, sha, agent, criteria, ts FROM factory_verdicts
          WHERE project = ? AND key = ? AND run = ? AND round > ?
          ORDER BY round, rowid
        `)
        .all(r.project, r.key, r.run, from)
        .map((v) => ({ ...v, criteria: JSON.parse(v.criteria) as FactoryVerdict['criteria'] })),
    // The run's verdicts of this round at from, moved to to: a base update that left its patch as it was.
    carryVerdicts: (r: Run & Pick<ItemRow, 'round'>, from: string, to: string) =>
      raw
        .query(
          'UPDATE factory_verdicts SET sha = ? WHERE project = ? AND key = ? AND run = ? AND round = ? AND sha = ?',
        )
        .run(to, r.project, r.key, r.run, r.round, from),
    putVerdict: (
      r: Pick<ItemRow, 'project' | 'key' | 'run' | 'round' | 'seat' | 'sha'>,
      pass: number,
      criteria: string,
      notes: string,
      by: Pick<VerdictRow, 'agent' | 'model'>,
    ) =>
      raw
        .query(`
          INSERT INTO factory_verdicts (project, key, run, round, seat, sha, pass, criteria, notes, ts, agent, model)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(r.project, r.key, r.run, r.round, r.seat, r.sha, pass, criteria, notes, Date.now(), by.agent, by.model),
    resultText: (rowid: number) =>
      raw.query<Pick<ResultRow, 'text'>, Bind>('SELECT text FROM factory_results WHERE rowid = ?').get(rowid)?.text
      ?? null,
    // The document's row id.
    putResult: (r: Pick<ItemRow, 'project' | 'key' | 'run' | 'round'>, text: string) =>
      Number(
        raw
          .query('INSERT INTO factory_results (project, key, run, round, text, ts) VALUES (?, ?, ?, ?, ?, ?)')
          .run(r.project, r.key, r.run, r.round, text, Date.now()).lastInsertRowid,
      ),
  }
}
