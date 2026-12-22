import type { SQLQueryBindings } from 'bun:sqlite'

import {
  atGate,
  hasPr,
  hasWindow,
  isBegun,
  isOffLine,
  LINE,
  isEnd,
  takesWip,
  type FactoryEvent,
  type EndId,
  type Place,
  baseOf,
  placeOf,
  type Standing,
  type FactoryReviewer,
  type FactoryVerdict,
  type FactoryLogCode,
  type FactoryLogWhy,
  type FactoryWhy,
  type FactoryWrite,
  type ViewState,
  type ProjectId,
  type SessionId,
  whyText,
  loggedAs,
} from '../protocol.ts'
import { DEAD_BLOCKER } from './factory-policy-merge.ts'
import { unready } from './factory-policy.ts'
import {
  type ItemRow,
  type RunRow,
  type LogRow,
  type By,
  type Charge,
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
  fastSql,
} from './factory-store-rows.ts'
import { type Bind, sqlIn } from './schema.ts'

// An item's builder binding's chat (factory_chats), the item aliased i.
const BUILDER = `SELECT session FROM factory_chats c
  WHERE c.project = i.project AND c.key = i.key AND c.run = i.run AND c.role = 'builder'`
// A charge's columns, its binds ?1-?4 (Charge's usd, in, out, cacheRead).
const CHARGE = `spent = spent + ?1, tokens_in = IFNULL(tokens_in, 0) + ?2, tokens_out = IFNULL(tokens_out, 0) + ?3,
  cache_read = IFNULL(cache_read, 0) + ?4`

const PLACE = placeSql()
// A journal's move that landed its work: into the window, or into the first step after the merge.
const LANDED = `${baseSql('to_state')} = 'window' AND ${baseSql('from_state')} IS NOT 'window'`
// What the week cap counts: a go that is not the human's, and an item that the product or a race put on.
const GONE = sqlIn(['goByRule', 'goBy', 'goByNote'] satisfies FactoryLogCode[])
const PUT_ON = sqlIn(['productResearch', 'race'] satisfies FactoryLogCode[])
type Stood = Pick<ItemRow, keyof Standing | 'hold'>

// The states of 0.10 (before 0.11.0) as places: each open and finished row, and the journal, converted one time, then
// the state columns dropped. A parked item stands at the step whose outcome parked it: where its last move before the
// park left it, a claim's at review, a failed check's at check; one with no such move, at build if it has a worktree,
// else queued. A claimed one stands at its first judging step, its round not open: step opens it (openRound), or passes a
// check that its project does not have.
const WAS: Record<string, Place> = {
  planning: 'plan',
  working: 'build',
  claimed: 'check',
  reviewing: 'review',
  'waiting-human': 'hold',
  delivered: 'accept',
  merged: 'window',
}
const placeWas = (c: string) =>
  `CASE ${c} ${Object.entries(WAS)
    .map(([a, b]) => `WHEN '${a}' THEN '${b}'`)
    .join(' ')} ELSE ${c} END`
export function standingFromState(raw: StoreCtx['raw']) {
  const has = raw.query<{ n: number }, Bind>(
    "SELECT count(*) AS n FROM pragma_table_info('factory_items') WHERE name = 'state'",
  )
  if (!has.get()!.n) return
  raw.transaction(() => {
    raw.run("UPDATE factory_items SET criteria = NULL, check_out = NULL WHERE state = 'claimed'")
    raw.run(`
      UPDATE factory_items SET hold = 1, state = coalesce((
        SELECT CASE from_state
          WHEN 'claimed' THEN 'reviewing'
          WHEN 'reviewing' THEN CASE WHEN why LIKE '%"code":"checkFailed"%' THEN 'check' ELSE 'reviewing' END
          ELSE from_state
        END
        FROM factory_log l
        WHERE l.key = factory_items.key AND l.project = factory_items.project AND l.run = factory_items.run
          AND l.to_state = 'waiting-human' AND l.from_state != 'waiting-human'
        ORDER BY l.rowid DESC
        LIMIT 1
      ), CASE WHEN workspace IS NULL THEN 'queued' ELSE 'working' END)
      WHERE state = 'waiting-human'
    `)
    const steps = sqlIn(LINE.map((s) => s.id)),
      ends = inPlaces(isEnd)
    for (const t of ['factory_items', 'factory_runs']) {
      raw.run(`UPDATE ${t} SET state = ${placeWas('state')}`)
      raw.run(`
        UPDATE ${t} SET
          phase = CASE WHEN state IN (${steps}) THEN 'running' WHEN state IN (${ends}) THEN 'ended' ELSE state END,
          step = CASE WHEN state IN (${steps}) THEN state END,
          end = CASE WHEN state IN (${ends}) THEN state END
      `)
      raw.run(`ALTER TABLE ${t} DROP COLUMN state`)
    }
    raw.run(`UPDATE factory_log SET from_state = ${placeWas('from_state')}, to_state = ${placeWas('to_state')}`)
  })()
}

// The matters that the product had (before 0.12.0), one time: each is the human's now, its question as it was.
export function productGone(raw: StoreCtx['raw']) {
  if (!raw.query("SELECT 1 FROM sqlite_master WHERE name = 'factory_product'").get()) return
  raw.transaction(() => {
    raw.run("UPDATE factory_decisions SET outcome = 'void' WHERE outcome IN ('asked', 'watching')")
    raw.run('UPDATE factory_decisions SET pending = 0 WHERE pending = 1')
    raw.run("UPDATE factory_items SET asked = 'human' WHERE asked GLOB 'product:*'")
    // an answer of its own not told to the builder yet: the human answers instead
    raw.run("UPDATE factory_items SET answer = NULL WHERE json_extract(asking, '$.by') IS NOT NULL")
    raw.run("UPDATE factory_items SET asking = json_remove(asking, '$.product', '$.by') WHERE asking IS NOT NULL")
    // the steps that a run began with, and the acceptor of a document that waits at one
    raw.run(`
      UPDATE factory_items SET acceptor = 'human'
      WHERE accepted_by IS NULL AND EXISTS (
        SELECT 1 FROM json_each(line) s
        WHERE json_extract(s.value, '$.id') = 'accept' AND json_extract(s.value, '$.ask') = 'product'
      )
    `)
    raw.run(`UPDATE factory_items SET line = replace(line, '"ask":"product"', '"ask":"human"') WHERE line IS NOT NULL`)
    raw.run("UPDATE factory_items SET dispute = json_remove(dispute, '$.product') WHERE dispute IS NOT NULL")
    raw.run('DROP TABLE factory_product')
  })()
}

// The journal's codes (FactoryLog.code) of the rows before them (before 0.11.0), one time: each from the text that its
// reader matched. A row that no reader asked about keeps none.
const CODE_WAS: [FactoryLogCode, string][] = [
  ['goByRule', "reason GLOB 'go by rule *'"],
  ['goBy', "reason GLOB 'go by product:*' OR reason GLOB 'go by decide:*'"],
  ['productResearch', "reason GLOB 'research for * by product:*'"],
  ['race', "from_state IS NULL AND reason GLOB 'race of *'"],
  ['pr', "to_state = 'pr' AND reason GLOB 'https://*'"],
  ['released', "reason GLOB 'released in *'"],
  ['settled', "reason = 'settled by the human'"],
  ['turns', "reason GLOB '[0-9]* turns'"],
  ['usd', "reason GLOB 'over $*'"],
  ['stall', "reason GLOB '* turns without a file change'"],
  ['retry', "reason GLOB 'retry:*'"],
  ['toHuman', "reason GLOB 'to human: *' OR reason GLOB 'asked human[: ]*'"],
  ['humanAnswered', "reason GLOB 'answered by human *'"],
  ['askClosed', "reason GLOB 'ask closed *'"],
  ['questionAsked', "reason = 'question asked'"],
  ['questionOver', "reason GLOB 'question * after [0-9]*'"],
  ['questionDropped', "reason GLOB 'question dropped*'"],
  ['after', "reason GLOB 'after FP-[0-9]*' AND reason NOT GLOB 'after * *'"],
  ['clarify', "reason GLOB 'clarify*' AND from_state = to_state"],
  ['split', "reason GLOB 'split into its tickets: *'"],
]
export function codesFromReasons(raw: StoreCtx['raw']) {
  const cols = raw.query<{ name: string }, Bind>("SELECT name FROM pragma_table_info('factory_log')").all()
  if (!cols.length || cols.some((c) => c.name === 'code')) return
  raw.transaction(() => {
    raw.run('ALTER TABLE factory_log ADD COLUMN code TEXT')
    raw.run(`UPDATE factory_log SET code = CASE ${CODE_WAS.map(([c, w]) => `WHEN ${w} THEN '${c}'`).join(' ')} END`)
  })()
}

// The line's rows: items, runs, log, events, verdicts, results and the providers out.
export function lineStore({ raw, whereOf, PENDING, HOLDS }: StoreCtx) {
  return {
    itemsIn: (project: string) =>
      raw.query<ItemRow, Bind>('SELECT * FROM factory_items WHERE project = ?').all(project),
    withAsk: () => raw.query<ItemRow, Bind>('SELECT * FROM factory_items WHERE ask IS NOT NULL').all(),
    dropAsk: (r: Pick<ItemRow, 'project' | 'key'>) =>
      raw.query('UPDATE factory_items SET ask = NULL WHERE project = ? AND key = ?').run(r.project, r.key),
    building: () =>
      raw
        .query<Pick<ItemRow, 'project' | 'key' | 'views'>, Bind>(
          `SELECT project, key, views FROM factory_items WHERE views LIKE '%"building"%'`,
        )
        .all(),
    // The columns set without updated_at: the item did not move.
    setViews: (project: string, key: string, vs: ViewState[]) =>
      raw
        .query('UPDATE factory_items SET views = ? WHERE project = ? AND key = ?')
        .run(JSON.stringify(vs), project, key),
    setViewDir: (project: string, key: string, dir: string) =>
      raw.query('UPDATE factory_items SET view_dir = ? WHERE project = ? AND key = ?').run(dir, project, key),
    dropViewDir: (project: string, key: string) =>
      raw.query('UPDATE factory_items SET view_dir = NULL WHERE project = ? AND key = ?').run(project, key),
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
    setMergeStep: (project: string, key: string, s: string) =>
      raw.query('UPDATE factory_items SET merge_step = ? WHERE project = ? AND key = ?').run(s, project, key),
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
            key, agent, account, label, until, reason, waits, project, back_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
        `)
        .run(e.key, e.agent, e.account, e.label ?? null, e.until, e.reason, e.waits, e.project),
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
    spawnTree: (project: string) =>
      raw
        .query<Pick<ItemRow, 'key' | 'spawned_from' | 'max_usd'> & Stood, Bind>(
          `SELECT key, spawned_from, max_usd, ${STANDING} FROM factory_items WHERE project = ?`,
        )
        .all(project),
    // The project's other items, newest first (the gate's open tasks).
    othersOf: (project: string, key: string) =>
      raw
        .query<Pick<ItemRow, 'key' | 'prompt'> & Stood, Bind>(`
          SELECT key, prompt, ${STANDING} FROM factory_items
          WHERE project = ? AND key != ?
          ORDER BY created_at DESC
        `)
        .all(project, key),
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
    humanClass: (project: string, key: string) =>
      raw
        .query<Pick<ItemRow, 'class'>, Bind>(`
          SELECT class FROM factory_items
          WHERE project = ? AND key = ? AND class_by = 'human'
        `)
        .get(project, key)?.class,
    // The act rank's: a project's queued items (protocol.ts queueOf orders them), and a new place among them.
    queuedRanks: (project: string) =>
      raw
        .query<Pick<ItemRow, 'key' | 'rank' | 'blocked' | 'created_at'> & Stood, Bind>(
          `SELECT key, rank, ${STANDING}, blocked, created_at FROM factory_items WHERE project = ? AND ${PLACE} = 'queued'`,
        )
        .all(project),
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
    owingComment: () =>
      raw
        .query<ItemRow, Bind>(
          `SELECT * FROM factory_items WHERE ${PLACE} IN (${inPlaces(hasPr)}) AND comment IS NOT NULL`,
        )
        .all(),
    roleAccepts: () =>
      raw.query<ItemRow, Bind>(`SELECT * FROM factory_items WHERE ${PLACE} = 'accept' AND acceptor LIKE 'role%'`).all(),
    // Proposals a fact or the gate's clarify holds (factory-policy unready): prPoll reads their tickets again.
    unready: () =>
      raw
        .query<ItemRow, Bind>(`SELECT * FROM factory_items WHERE ${PLACE} = 'proposed'`)
        .all()
        .filter((r) => unready(r, whyOf(r.why))),
    // Parked for a blocker that will never land (blocks): prPoll looks again whether it still holds.
    deadBlocked: () =>
      raw
        .query<ItemRow, Bind>(`SELECT * FROM factory_items WHERE ${PLACE} = 'hold' AND blocked = 1`)
        .all()
        .filter((r) => DEAD_BLOCKER.includes(whyOf(r.why)?.code ?? '')),
    queuedBlocked: () =>
      raw.query<ItemRow, Bind>(`SELECT * FROM factory_items WHERE ${PLACE} = 'queued' AND blocked = 1`).all(),
    // The merged runs held, the items' then the runs' rows.
    held: () => [
      ...raw
        .query<ItemRow, Bind>(`SELECT * FROM factory_items WHERE ${PLACE} = 'window' AND held_until IS NOT NULL`)
        .all(),
      ...raw
        .query<RunRow, Bind>(`SELECT * FROM factory_runs WHERE ${RUN_PLACE} = 'window' AND held_until IS NOT NULL`)
        .all(),
    ],
    keptSince: (since: number) =>
      raw
        .query<ItemRow, Bind>(
          `SELECT * FROM factory_items WHERE ${PLACE} = 'kept' AND release IS NULL AND merged_at > ?`,
        )
        .all(since),
    inPr: () => raw.query<ItemRow, Bind>(`SELECT * FROM factory_items WHERE ${PLACE} IN (${inPlaces(hasPr)})`).all(),
    // A held window's end moved by heldDays' change (prPoll's): daysOf, each project's heldDays now.
    reholdAll: (daysOf: (project: ProjectId) => number) => {
      for (const t of ['factory_items', 'factory_runs']) {
        for (const { project } of raw
          .query<{ project: ProjectId }, Bind>(`
            SELECT DISTINCT project FROM ${t}
            WHERE ${RUN_PLACE} IN (${inPlaces(hasWindow)}) AND held_days IS NOT NULL
          `)
          .all()) {
          const d = daysOf(project)
          raw
            .query(`
              UPDATE ${t}
              SET held_until = held_until + (? - held_days) * 86400000, held_days = ?
              WHERE project = ? AND ${RUN_PLACE} IN (${inPlaces(hasWindow)}) AND held_days IS NOT NULL AND held_days != ?
            `)
            .run(d, d, project, d)
        }
      }
    },
    // A new item at the gate (a ticket's, its draft; f: more columns), replacing its key's row. Its ver goes on from
    // the replaced row's: a decision made on that row never matches the new one (factory-machine.ts apply).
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
    // A race's twin of r (raceOf), queued: its ticket's columns as r's, its builder pick (agent, model) its own.
    putTwin: (r: Run, key: string, agent: string, model: string | null, now: number) =>
      raw
        .query(`
          INSERT INTO factory_items (
            project, key, phase, prompt, url, run, source, spawned_from, acceptor, max_usd, max_turns, reviewers, kind, done,
            class, class_by, acceptance, ticket_at, spec, desc, parent, parent_title, dropped_criteria, amended, rank,
            ticket_tracker, labels, priority, line, rules, created_at, updated_at, race, pick_agent, pick_model
          )
          SELECT
            project, ?1, 'queued', prompt, url, run, source, spawned_from, acceptor, max_usd, max_turns, reviewers, kind, done,
            class, class_by, acceptance, ticket_at, spec, desc, parent, parent_title, dropped_criteria, amended, rank,
            ticket_tracker, labels, priority, line, rules, created_at, ?2, key, ?3, ?4
          FROM factory_items
          WHERE project = ?5 AND key = ?6
        `)
        .run(key, now, agent, model, r.project, r.key),
    // A twin won its race: the run's verdicts, flakes and chats of the two keys trade places, as its build's columns do.
    // factory_chats' key is in its primary key, checked row by row: its rows trade through a key no item has.
    swapRun: (r: Run, other: string) => {
      for (const t of ['factory_verdicts', 'factory_flakes'])
        raw
          .query(
            `UPDATE ${t} SET key = CASE key WHEN ?1 THEN ?2 ELSE ?1 END WHERE project = ?3 AND run = ?4 AND key IN (?1, ?2)`,
          )
          .run(r.key, other, r.project, r.run)
      // Its item (r) takes the twin's words and keeps its own but its builder's: those go with that build.
      raw
        .query(`
          UPDATE factory_talk SET key = CASE key WHEN ?1 THEN ?2 ELSE ?1 END
          WHERE project = ?3 AND run = ?4 AND (key = ?2 OR (key = ?1 AND kind = 'done'))
        `)
        .run(r.key, other, r.project, r.run)
      for (const [from, to] of [
        [r.key, '\n'],
        [other, r.key],
        ['\n', other],
      ])
        raw
          .query('UPDATE factory_chats SET key = ? WHERE project = ? AND run = ? AND key = ?')
          .run(to!, r.project, r.run, from!)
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
      now: number,
      f: Record<string, SQLQueryBindings> = {},
    ) => {
      const ks = Object.keys(f)
      raw
        .query(`
          INSERT INTO factory_items (
            project, key, phase, prompt, run, source, spawned_from, kind, done, created_at, updated_at${ks.map((k) => `, ${k}`).join('')}
          )
          VALUES (?, ?, 'proposed', ?, 1, 'agent', ?, ?, ?, ?, ?${ks.map(() => ', ?').join('')})
        `)
        .run(project, key, prompt, from, kind, done, now, now, ...Object.values(f))
    },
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
    // An FP-<n>'s run under its ticket's key: its rows, and who waits for it, take the new key.
    rename: (r: Run, key: string) => {
      for (const t of [
        'factory_items',
        'factory_log',
        'factory_verdicts',
        'factory_talk',
        'factory_advice',
        'factory_results',
        'factory_decisions',
        'factory_chats',
      ])
        raw.query(`UPDATE ${t} SET key = ? WHERE project = ? AND key = ? AND run = ?`).run(key, r.project, r.key, r.run)
      for (const c of ['blocked_by', 'gate_by'])
        raw
          .query(`UPDATE factory_items SET ${c} = replace(${c}, ?, ?) WHERE project = ? AND ${c} IS NOT NULL`)
          .run(JSON.stringify(r.key), JSON.stringify(key), r.project) // who waits for it waits for its new key
      raw.query('UPDATE factory_items SET file = 0 WHERE project = ? AND key = ?').run(r.project, key)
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
    chargeRunOf: (r: Run, c: Charge) =>
      raw
        .query(`UPDATE factory_runs SET ${CHARGE} WHERE project = ?5 AND key = ?6 AND run = ?7`)
        .run(c.usd, c.in, c.out, c.cacheRead, r.project, r.key, r.run),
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
            project, key, run, phase, step, end, spent, ts, reason, workspace, pr_base, merged_at, held_until, kind,
            accepted_by, lessons, prompt, done, builder_agent, builder_model, builder_asked, ticket_at, spec,
            held_days, prompt_ver, tokens_in, tokens_out, cache_read
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          old.held_until,
          old.kind,
          old.accepted_by,
          old.lessons,
          old.prompt,
          old.done,
          old.builder_agent,
          old.builder_model,
          old.builder_asked,
          old.ticket_at,
          old.spec,
          old.held_days,
          old.prompt_ver,
          old.tokens_in,
          old.tokens_out,
          old.cache_read,
        ),

    // factory_log: each move and note of an item's run.
    log: (r: Run, from: string | null, to: string, why: FactoryLogWhy, w: By = {}) => {
      const { code, reason } = loggedAs(why)
      raw
        .query(`
          INSERT INTO factory_log (project, key, ts, from_state, to_state, reason, run, by, p, code)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(r.project, r.key, Date.now(), from, to, reason, r.run, w.by ?? null, w.p ?? null, code)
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
    // Whether the run is at its build because the human sent it back there from a park.
    sentBack: (r: Run) => {
      const m = raw
        .query<Pick<LogRow, 'by' | 'from_state'>, Bind>(`
          SELECT by, from_state FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND ${baseSql('to_state')} = 'build'
            AND ${baseSql('from_state')} IS NOT ${baseSql('to_state')}
          ORDER BY rowid DESC
          LIMIT 1
        `)
        .get(r.project, r.key, r.run)
      return m?.by === 'the human' && m.from_state === 'hold'
    },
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
    // The rowid of the item's last move: what tells a send it moved meanwhile.
    lastMove: (r: Pick<ItemRow, 'project' | 'key'>) =>
      raw
        .query<{ n: number | null }, Bind>(`
          SELECT max(rowid) AS n FROM factory_log
          WHERE project = ? AND key = ? AND from_state IS NOT to_state
        `)
        .get(r.project, r.key)!.n,
    startedRun: (r: Run) =>
      raw
        .query(`
          SELECT 1 FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND ${baseSql('to_state')} IN (${inPlaces(isBegun)})
        `)
        .get(r.project, r.key, r.run),
    movedSince: (r: Run, to: (p: Place) => boolean, ts: number) =>
      !!raw
        .query(`
          SELECT 1 FROM factory_log
          WHERE project = ? AND key = ? AND run = ? AND ${baseSql('to_state')} IN (${inPlaces(to)}) AND ts > ?
        `)
        .get(r.project, r.key, r.run, ts),
    // The week cap's runs: those a rule, the product or the decide model let go since, the research the product made and
    // the races' twins.
    // NOT INDEXED: the DISTINCT would walk factory_log_item and read each row through it, 3 times slower than a scan.
    goesSince: (project: string, since: number) =>
      raw
        .query<Pick<LogRow, 'key' | 'run'>, Bind>(`
          SELECT DISTINCT key, run FROM factory_log NOT INDEXED
          WHERE project = ?
            AND ts >= ?
            AND to_state = 'queued'
            AND (
              (from_state IN (${inPlaces((p) => atGate(p) || p === 'dropped')}) AND code IN (${GONE}))
              OR (from_state IS NULL AND code IN (${PUT_ON}))
            )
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
          WHERE project = ? AND from_state IS NULL AND to_state = 'proposed' AND reason = ?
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
    // The run's verdicts of the rounds after from, in round order (divergeOf).
    verdictsAfter: (r: Run, from: number) =>
      raw
        .query<Pick<VerdictRow, 'round' | 'seat' | 'sha' | 'agent' | 'criteria'>, Bind>(`
          SELECT round, seat, sha, agent, criteria FROM factory_verdicts
          WHERE project = ? AND key = ? AND run = ? AND round > ?
          ORDER BY round, rowid
        `)
        .all(r.project, r.key, r.run, from)
        .map((v) => ({ ...v, criteria: JSON.parse(v.criteria) as FactoryVerdict['criteria'] })),
    // Each review model's verdicts since then (FactoryReviewer); a verdict from before its agent was kept counts for none.
    reviewersSince: (project: string, since: number) =>
      raw
        .query<FactoryReviewer, Bind>(`
          SELECT agent, model, count(*) AS judged, sum(pass) AS passed, sum(
            pass AND round = (
              SELECT max(round) FROM factory_verdicts l WHERE l.project = v.project AND l.key = v.key AND l.run = v.run
            ) AND EXISTS (
              SELECT 1 FROM factory_defects d
              WHERE d.project = v.project AND d.key = v.key AND d.run = v.run AND d.state = 'defect'
            )
          ) AS missed
          FROM factory_verdicts v
          WHERE project = ? AND ts > ? AND agent IS NOT NULL
          GROUP BY agent, model
          ORDER BY judged DESC, agent, model
        `)
        .all(project, since),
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
