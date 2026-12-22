import { ANSWERED, TO_CONFIRM, LISTED_OUTCOMES, isOffLine, OPEN_LESSON, talkMove } from '../protocol.ts'
import type { Talk, TalkBody, TalkSaid } from '../protocol.ts'
import {
  type ItemRow,
  type DecisionRow,
  type AdviceRow,
  type DefectRow,
  type WatchEvalRow,
  type ProductRow,
  type LessonRow,
  type TicketRow,
  type SearchRow,
  type SeqRow,
  type LogRow,
  type VerdictRow,
  logOf,
  type Run,
  type StoreCtx,
  inPlaces,
  MATTER,
  placeSql,
} from './factory-store-rows.ts'
import { type Bind, sqlIn } from './schema.ts'

// The line's memory: search, tickets, lessons, the product chat, the decision journal and the watch's evals.
export function journalStore({ raw, whereOf }: StoreCtx) {
  return {
    // factory_talk: what is said on a run, as it is said.
    talk: <K extends TalkSaid>(r: Run, kind: K, body: TalkBody<K>) =>
      raw
        .query('INSERT INTO factory_talk (project, key, run, ts, kind, body) VALUES (?, ?, ?, ?, ?, ?)')
        .run(r.project, r.key, r.run, Date.now(), kind, JSON.stringify(body)),
    // The key's thread, every run's: its words, verdicts and moves (talkMove), oldest first.
    talkOf: (project: string, key: string): Talk[] => {
      const all = <T>(table: string) =>
        raw.query<T, Bind>(`SELECT * FROM ${table} WHERE project = ? AND key = ? ORDER BY rowid`).all(project, key)
      const said = all<{ run: number; ts: number; kind: TalkSaid; body: string }>('factory_talk').map(
        (x) => ({ ...JSON.parse(x.body), kind: x.kind, run: x.run, ts: x.ts }) as Talk,
      )
      const verdicts = all<VerdictRow>('factory_verdicts').map(
        ({ run, ts, round, seat, agent, model, pass, criteria, notes }): Talk => ({
          kind: 'verdict',
          run,
          ts,
          round,
          seat,
          agent,
          model,
          pass: !!pass,
          criteria: JSON.parse(criteria),
          notes,
        }),
      )
      const moves = all<LogRow>('factory_log')
        .map(logOf)
        .filter(talkMove)
        .map((log): Talk => ({ kind: 'move', run: log.run, ts: log.ts, log }))
      const foreman = all<AdviceRow>('factory_advice').flatMap(({ id, run, ts, ask, answer, answered }): Talk[] => [
        ...(ask ? [{ kind: 'foreman' as const, run, ts, by: 'human' as const, text: ask, advice: id }] : []),
        ...(answer
          ? [{ kind: 'foreman' as const, run, ts: answered!, by: 'foreman' as const, text: answer, advice: id }]
          : []),
      ])
      return [...verdicts, ...said, ...foreman, ...moves].sort((a, b) => a.ts - b.ts)
    },
    // factory_search: one row a run that ended, searched for a builder's first message.
    indexRun: (r: Run & { prompt: string | null }, to: string, why: string, more: string) => {
      raw.query('DELETE FROM factory_search WHERE project = ? AND key = ? AND run = ?').run(r.project, r.key, r.run)
      raw
        .query('INSERT INTO factory_search (project, key, run, outcome, text, why, more) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(r.project, r.key, r.run, to, r.prompt ?? '', why, more)
    },
    similar: (match: string, project: string, key: string) =>
      raw
        .query<Pick<SearchRow, 'key' | 'outcome' | 'text' | 'why'>, Bind>(`
          SELECT key, outcome, text, why FROM factory_search
          WHERE factory_search MATCH ? AND project = ? AND key != ?
          ORDER BY bm25(factory_search)
          LIMIT 3
        `)
        .all(match, project, key),

    // factory_tickets: the ticket's status comment, one a key.
    ticket: (project: string, key: string) =>
      raw.query<TicketRow, Bind>('SELECT * FROM factory_tickets WHERE project = ? AND key = ?').get(project, key),
    keepTicket: (project: string, key: string, vs: (string | null)[]) =>
      raw
        .query(`
          INSERT INTO factory_tickets (project, key, comment, text, version)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (project, key) DO UPDATE
          SET comment = excluded.comment, text = excluded.text, version = excluded.version
        `)
        .run(project, key, ...vs),

    // factory_seq: FP-<n>'s last n.
    seq: (project: string) =>
      raw.query<Pick<SeqRow, 'n'>, Bind>('SELECT n FROM factory_seq WHERE project = ?').get(project)?.n,
    setSeq: (project: string, n: number) =>
      raw.query('INSERT OR REPLACE INTO factory_seq (project, n) VALUES (?, ?)').run(project, n),

    // factory_lessons: lessons, their search and their log.
    lesson: (id: number, project: string) =>
      raw.query<LessonRow, Bind>('SELECT * FROM factory_lessons WHERE id = ? AND project = ?').get(id, project),
    lessonsOf: (project: string) =>
      raw.query<LessonRow, Bind>('SELECT * FROM factory_lessons WHERE project = ? ORDER BY id DESC').all(project),
    // The newest n active, in id order.
    activeLessons: (project: string, n: number) =>
      raw
        .query<Pick<LessonRow, 'id' | 'text'>, Bind>(`
          SELECT * FROM (
            SELECT id, text FROM factory_lessons
            WHERE project = ? AND state = 'active'
            ORDER BY id DESC
            LIMIT ?
          )
          ORDER BY id
        `)
        .all(project, n),
    openLessons: (project: string) =>
      raw
        .query<LessonRow, Bind>(`
          SELECT * FROM factory_lessons
          WHERE project = ? AND state IN (${sqlIn(OPEN_LESSON)})
          ORDER BY id
        `)
        .all(project),
    lessonsMatching: (match: string, project: string) =>
      raw
        .query<LessonRow, Bind>(`
          SELECT l.* FROM factory_lessons_fts f
          JOIN factory_lessons l ON l.id = f.rowid
          WHERE factory_lessons_fts MATCH ? AND l.project = ? AND l.state IN (${sqlIn(OPEN_LESSON)})
        `)
        .all(match, project),
    // One a builder named, past proposed.
    namedLesson: (id: number, project: string) =>
      raw
        .query<LessonRow, Bind>("SELECT * FROM factory_lessons WHERE id = ? AND project = ? AND state != 'proposed'")
        .get(id, project),
    // A proposed one and its search row: its id.
    putLesson: (r: Run, text: string, now: number) => {
      const id = Number(
        raw
          .query(`
            INSERT INTO factory_lessons (project, text, state, key, run, ts, updated_at)
            VALUES (?, ?, 'proposed', ?, ?, ?, ?)
          `)
          .run(r.project, text, r.key, r.run, now, now).lastInsertRowid,
      )
      raw.query('INSERT INTO factory_lessons_fts (rowid, text) VALUES (?, ?)').run(id, text)
      return id
    },
    setLessonText: (id: number, text: string) =>
      raw.query('UPDATE factory_lessons_fts SET text = ? WHERE rowid = ?').run(text, id),
    lessonLog: (l: Pick<LessonRow, 'project' | 'id'>, r: Pick<ItemRow, 'key' | 'run'> | null, what: string) =>
      raw
        .query('INSERT INTO factory_lesson_log (project, lesson, key, run, ts, what) VALUES (?, ?, ?, ?, ?, ?)')
        .run(l.project, l.id, r?.key ?? null, r?.run ?? null, Date.now(), what),
    listLessons: (project: string | undefined) => {
      const w = whereOf(project)
      return raw
        .query<LessonRow, Bind>(`
          SELECT * FROM factory_lessons
          ${w[0] ? `${w[0]} AND` : 'WHERE'} state = 'proposed'
          ORDER BY id
        `)
        .all(...w[1])
    },

    // factory_product: the project's product chat.
    product: (project: string) =>
      raw.query<ProductRow, Bind>('SELECT * FROM factory_product WHERE project = ?').get(project),
    productOfChat: (id: string) =>
      raw.query<Pick<ProductRow, 'project'>, Bind>('SELECT project FROM factory_product WHERE session = ?').get(id)
        ?.project,
    setProductWorkspace: (project: string, ws: string) =>
      raw
        .query(`
          INSERT INTO factory_product (project, workspace)
          VALUES (?, ?)
          ON CONFLICT (project) DO UPDATE
          SET workspace = excluded.workspace, session = NULL
        `)
        .run(project, ws),
    setProductChat: (project: string, id: string) =>
      raw.query('UPDATE factory_product SET session = ? WHERE project = ?').run(id, project),
    setProductDecision: (project: string, id: number) =>
      raw.query('UPDATE factory_product SET decision = ? WHERE project = ?').run(id, project),
    dropProductChat: (id: string) => raw.query('UPDATE factory_product SET session = NULL WHERE session = ?').run(id),

    // factory_decisions: the journal.
    decision: (id: number) => raw.query<DecisionRow, Bind>('SELECT * FROM factory_decisions WHERE id = ?').get(id),
    // A matter journaled as asked of the product.
    askProduct: (r: Run, subject: string, at: number, matter: string, by: string, criterion: string, now: number) =>
      raw
        .query(`
          INSERT INTO factory_decisions (
            project, key, run, subject, at, matter, by, outcome, criterion, ts, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, 'asked', ?, ?, ?)
        `)
        .run(r.project, r.key, r.run, subject, at, matter, by, criterion, now, now),
    // The human's own verdict on a matter: whatever the product had on it void, then the human's row.
    journalHuman: (
      r: Run,
      subject: string,
      matter: string,
      verdict: string,
      note: string | null,
      text: string | null,
      criterion: string,
      now: number,
    ) => {
      raw
        .query(`
          UPDATE factory_decisions
          SET pending = 0,
            outcome = CASE WHEN outcome IN (${sqlIn(LISTED_OUTCOMES)}) THEN 'void' ELSE outcome END,
            updated_at = ?
          WHERE project = ?
            AND key = ?
            AND run = ?
            AND subject = ?
            AND criterion = ?
            AND (pending = 1 OR outcome IN (${sqlIn(LISTED_OUTCOMES)}))
        `)
        .run(now, r.project, r.key, r.run, subject, criterion)
      raw
        .query(`
          INSERT INTO factory_decisions (
            project, key, run, subject, at, matter, verdict, reason, text, by, outcome, criterion,
            ts, updated_at
          )
          VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, 'human', 'applied', ?, ?, ?)
        `)
        .run(r.project, r.key, r.run, subject, matter, verdict, note, text, criterion, now, now)
    },
    // A fast decision's answer (by decide:<model>), in its columns' order.
    putFast: (d: {
      project: string
      key: string
      run: number
      subject: string
      at: number
      matter: string
      verdict: string
      reason: string
      by: string
      outcome: string
      criterion: string
      journal: string
      question: string
      p: number
      hash: string
      watch_usd: number
      advice: boolean
      now: number
    }) =>
      raw
        .query(`
          INSERT INTO factory_decisions (
            project, key, run, subject, at, matter, verdict, reason, by, outcome, criterion,
            journal, question, p, hash, watch_usd, advice, ts, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          d.project,
          d.key,
          d.run,
          d.subject,
          d.at,
          d.matter,
          d.verdict,
          d.reason,
          d.by,
          d.outcome,
          d.criterion,
          d.journal,
          d.question,
          d.p,
          d.hash,
          d.watch_usd,
          d.advice ? 1 : 0,
          d.now,
          d.now,
        ),
    // A tracker write a [[factory.writes]] rule applied.
    putWrite: (r: Run, done: string, reason: string, by: string, t: number) =>
      raw
        .query(`
          INSERT INTO factory_decisions (
            project, key, run, subject, at, matter, verdict, reason, by, outcome, criterion, ts, updated_at
          )
          VALUES (?, ?, ?, 'write', 0, ?, 'go', ?, ?, 'applied', '', ?, ?)
        `)
        .run(r.project, r.key, r.run, done, reason, by, t, t),
    // The product's revision of d0, watching: its id.
    putRevision: (
      d0: Pick<DecisionRow, 'project' | 'key' | 'run' | 'subject' | 'at' | 'matter' | 'id' | 'criterion'>,
      verdict: string,
      why: string,
      by: string,
      journal: string,
      now: number,
    ) =>
      Number(
        raw
          .query(`
            INSERT INTO factory_decisions (
              project, key, run, subject, at, matter, verdict, reason, by, outcome, revises,
              journal, criterion, ts, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'watching', ?, ?, ?, ?, ?)
          `)
          .run(
            d0.project,
            d0.key,
            d0.run,
            d0.subject,
            d0.at,
            d0.matter,
            verdict,
            why,
            by,
            d0.id,
            journal,
            d0.criterion,
            now,
            now,
          ).lastInsertRowid,
      ),
    revising: (id: number) =>
      raw.query("SELECT 1 FROM factory_decisions WHERE revises = ? AND (pending = 1 OR outcome = 'watching')").get(id),
    addWatchUsd: (id: number, usd: number) =>
      raw.query('UPDATE factory_decisions SET watch_usd = watch_usd + ? WHERE id = ?').run(usd, id),
    fastOf: (r: Run) =>
      raw
        .query<DecisionRow, Bind>(`
          SELECT * FROM factory_decisions
          WHERE project = ? AND key = ? AND run = ? AND question IS NOT NULL
          ORDER BY id
        `)
        .all(r.project, r.key, r.run),
    askedOf: (project: string) =>
      raw
        .query<DecisionRow, Bind>("SELECT * FROM factory_decisions WHERE project = ? AND outcome = 'asked' ORDER BY id")
        .all(project),
    // The product's and the watch's matters, all projects'.
    openMatters: () =>
      raw
        .query<Pick<DecisionRow, 'id' | 'project' | 'outcome'>, Bind>(`
          SELECT id, project, outcome FROM factory_decisions
          WHERE outcome IN (${sqlIn(LISTED_OUTCOMES)})
        `)
        .all(),
    // The journal's last n verdicts but one, oldest first.
    journal: (project: string, but: number, n: number) =>
      raw
        .query<DecisionRow, Bind>(`
          SELECT * FROM (
            SELECT * FROM factory_decisions
            WHERE project = ? AND verdict IS NOT NULL AND question IS NULL AND id != ?
            ORDER BY id DESC
            LIMIT ?
          )
          ORDER BY id
        `)
        .all(project, but, n),
    // The latest decision in effect on d's matter.
    inEffect: (d: Pick<DecisionRow, 'project' | 'key' | 'run' | 'subject' | 'criterion'>) =>
      raw
        .query<Pick<DecisionRow, 'id'>, Bind>(`
          SELECT id FROM factory_decisions
          WHERE project = ?
            AND key = ?
            AND run = ?
            AND subject = ?
            AND criterion = ?
            AND question IS NULL
            AND outcome IN ('applied', 'confirmed')
          ORDER BY id DESC
          LIMIT 1
        `)
        .get(d.project, d.key, d.run, d.subject, d.criterion),
    // The watch's recorded set: the product's decisions the human answered, the latest 50 (escalations, and questions and steps
    // only confirmed or rejected, left out).
    answered: (project: string) =>
      raw
        .query<DecisionRow, Bind>(`
          SELECT * FROM factory_decisions
          WHERE project = ?
            AND by LIKE 'product:%'
            AND journal IS NOT NULL
            AND verdict IS NOT NULL
            AND verdict != 'escalate'
            AND (
              outcome IN (${sqlIn(ANSWERED)})
              OR (outcome IN (${sqlIn(TO_CONFIRM)}) AND pending = 0 AND subject NOT IN ('question', 'step'))
            )
          ORDER BY id DESC
          LIMIT 50
        `)
        .all(project),
    // The human's first verdict on d's matter after it.
    humanAfter: (d: DecisionRow) =>
      raw
        .query<Pick<DecisionRow, 'subject' | 'verdict' | 'reason'>, Bind>(`
          SELECT subject, verdict, reason FROM factory_decisions
          WHERE project = ? AND key = ? AND run = ? AND subject = ? AND criterion = ? AND by = 'human' AND id > ?
          ORDER BY id
          LIMIT 1
        `)
        .get(d.project, d.key, d.run, d.subject, d.criterion, d.id),
    humanGate: (r: Run) =>
      raw
        .query<Pick<DecisionRow, 'verdict'>, Bind>(`
          SELECT verdict FROM factory_decisions
          WHERE project = ? AND key = ? AND run = ? AND subject = 'gate' AND by = 'human'
          ORDER BY id DESC
          LIMIT 1
        `)
        .get(r.project, r.key, r.run),
    // The decide model's answers on question q (its recorded set), the newest 200.
    fastOn: (project: string, q: string) =>
      raw
        .query<DecisionRow, Bind>(`
          SELECT * FROM factory_decisions
          WHERE project = ? AND question = ?
          ORDER BY id DESC
          LIMIT 200
        `)
        .all(project, q),
    advised: (r: Run) =>
      raw
        .query(`
          SELECT 1 FROM factory_decisions
          WHERE project = ? AND key = ? AND run = ? AND subject = 'gate' AND question IS NOT NULL
        `)
        .get(r.project, r.key, r.run),
    // The decide model's latest answer on question id at the run's gate.
    gateAnswer: (project: string, key: string, run: number, id: string) =>
      raw
        .query<Pick<DecisionRow, 'verdict' | 'p'>, Bind>(`
          SELECT verdict, p FROM factory_decisions
          WHERE project = ? AND key = ? AND run = ? AND subject = 'gate' AND question = ?
          ORDER BY id DESC
          LIMIT 1
        `)
        .get(project, key, run, id),
    listDecisions: (project: string | undefined) => {
      const w = whereOf(project)
      // decide's answers on the current run of an item still on the line: the journal's older ones never read here.
      const fastLive = `question IS NOT NULL AND EXISTS (
            SELECT 1 FROM factory_items i
            WHERE i.project = factory_decisions.project AND i.key = factory_decisions.key
              AND i.run = factory_decisions.run AND ${placeSql('i.')} NOT IN (${inPlaces(isOffLine)})
          )`
      return raw
        .query<DecisionRow, Bind>(`
          SELECT * FROM factory_decisions
          ${w[0] ? `${w[0]} AND` : 'WHERE'} (pending = 1 OR outcome IN (${sqlIn(LISTED_OUTCOMES)}) OR (${fastLive}))
          ORDER BY id
        `)
        .all(...w[1])
    },
    // The product's decisions on the run that listDecisions gives, the latest first.
    decisionsOn: (r: Run) =>
      raw
        .query<DecisionRow, Bind>(`
          SELECT * FROM factory_decisions
          WHERE project = ? AND key = ? AND run = ? AND question IS NULL
            AND (pending = 1 OR outcome IN (${sqlIn(LISTED_OUTCOMES)}))
          ORDER BY id DESC
        `)
        .all(r.project, r.key, r.run),
    decisionsOf: (project: string | undefined) => {
      const w = whereOf(project)
      return raw.query<DecisionRow, Bind>(`SELECT * FROM factory_decisions ${w[0]} ORDER BY id DESC`).all(...w[1])
    },
    // The journal since (FactoryMetrics decisions), a decision each: the matters decide settled (its answers in effect
    // on one ask), the product's in effect, the human's (their own, or a confirm or reject of the product's); decide's
    // answers not admitted on a matter the line decided (shadow; advice on the human's own go is none), and decide's
    // dollars, its evals' too.
    journalSince: (project: string, since: number) =>
      raw
        .query<{ decide: number; product: number; you: number; shadow: number; usd: number }, Bind>(`
          SELECT
            count(DISTINCT CASE WHEN question IS NOT NULL AND outcome = 'applied' THEN ${MATTER} END) AS decide,
            count(*) FILTER (WHERE by LIKE 'product:%' AND outcome = 'applied') AS product,
            count(*) FILTER (WHERE by = 'human' OR outcome IN (${sqlIn(ANSWERED)})) AS you,
            count(*) FILTER (WHERE question IS NOT NULL AND outcome = 'shadow' AND advice = 0) AS shadow,
            coalesce(sum(watch_usd) FILTER (WHERE question IS NOT NULL), 0)
            + (SELECT coalesce(sum(watch_usd), 0) FROM factory_watch_evals WHERE project = ?1 AND at >= ?2 AND question != '') AS usd
          FROM factory_decisions
          WHERE project = ?1 AND ts >= ?2
        `)
        .get(project, since)!,
    // The watch's and the decide model's dollars since, a late defect's question too.
    watchUsd: (project: string, since: number) =>
      raw
        .query<{ n: number }, Bind>(`
          SELECT
            (SELECT coalesce(sum(watch_usd), 0) FROM factory_decisions WHERE project = ?1 AND ts >= ?2)
            + (SELECT coalesce(sum(watch_usd), 0) FROM factory_watch_evals WHERE project = ?1 AND at >= ?2)
            + (SELECT coalesce(sum(usd), 0) FROM factory_defects WHERE project = ?1 AND ts >= ?2) AS n
        `)
        .get(project, since)!.n,

    // factory_advice: the foreman's, one row an answer; the run's latest.
    adviceOn: (r: Run) =>
      raw
        .query<AdviceRow, Bind>(
          'SELECT * FROM factory_advice WHERE project = ? AND key = ? AND run = ? ORDER BY id DESC LIMIT 1',
        )
        .get(r.project, r.key, r.run),
    // The last one that stood on the wait before the row a, since the human last acted on one (a clarify: the text before
    // it was another): what an answer that fails goes back to.
    adviceBefore: (a: AdviceRow) =>
      raw
        .query<AdviceRow, Bind>(`
          SELECT * FROM factory_advice
          WHERE project = ? AND key = ? AND run = ? AND wait = ? AND id < ? AND state = 'ready'
            AND id > COALESCE((
              SELECT MAX(d.id) FROM factory_advice d
              WHERE d.project = factory_advice.project AND d.key = factory_advice.key AND d.run = factory_advice.run
                AND d.wait = factory_advice.wait AND d.id < ? AND d.did IS NOT NULL
            ), 0)
          ORDER BY id DESC
          LIMIT 1
        `)
        .get(a.project, a.key, a.run, a.wait, a.id, a.id),
    putAdvice: (r: Run, wait: string, ask: string | null = null) =>
      raw
        .query<{ id: number }, Bind>(`
          INSERT INTO factory_advice (project, key, run, ts, wait, ask, state) VALUES (?, ?, ?, ?, ?, ?, 'asked')
          RETURNING id
        `)
        .get(r.project, r.key, r.run, Date.now(), wait, ask)!.id,
    setAdvice: (id: number, f: Partial<Omit<AdviceRow, 'id'>>) =>
      raw
        .query(
          `UPDATE factory_advice SET ${Object.keys(f)
            .map((k) => `${k} = ?`)
            .join(', ')} WHERE id = ?`,
        )
        .run(...Object.values(f), id),
    adviceUsd: (project: string, since: number) =>
      raw
        .query<{ n: number }, Bind>(
          'SELECT coalesce(sum(usd), 0) AS n FROM factory_advice WHERE project = ? AND ts >= ?',
        )
        .get(project, since)!.n,
    // The last n that the human acted on, oldest first.
    adviceTaken: (project: string, n: number) =>
      raw
        .query<{ act: string | null; did: string }, Bind>(`
          SELECT act, did FROM factory_advice
          WHERE project = ? AND state = 'ready' AND did IS NOT NULL
          ORDER BY id DESC
          LIMIT ?
        `)
        .all(project, n)
        .reverse(),

    // factory_defects, factory_late: later commits that may repair a run's landed work, oldest first.
    defectsOn: (r: Run) =>
      raw
        .query<DefectRow, Bind>(
          'SELECT * FROM factory_defects WHERE project = ? AND key = ? AND run = ? ORDER BY rowid',
        )
        .all(r.project, r.key, r.run),
    defectsIn: (project: string | undefined) => {
      const w = whereOf(project)
      return raw.query<DefectRow, Bind>(`SELECT * FROM factory_defects ${w[0]} ORDER BY rowid`).all(...w[1])
    },
    // The runs that a later commit was found, since then, to have repaired.
    defectsSince: (project: string, since: number) =>
      raw
        .query<Run, Bind>(`
          SELECT DISTINCT project, key, run FROM factory_defects
          WHERE project = ? AND state = 'defect' AND ruled_at > ?
        `)
        .all(project, since),
    putDefect: (r: Run, d: Pick<DefectRow, 'fix' | 'subject' | 'lines' | 'state' | 'by' | 'usd'>) =>
      raw
        .query(`
          INSERT OR IGNORE INTO factory_defects (project, key, run, fix, subject, lines, state, by, usd, ts)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(r.project, r.key, r.run, d.fix, d.subject, d.lines, d.state, d.by, d.usd, Date.now()),
    // The human's ruling on it.
    setDefect: (d: DefectRow, state: 'defect' | 'no') =>
      raw
        .query(`
          UPDATE factory_defects
          SET state = ?, by = 'human', ruled_at = ?
          WHERE project = ? AND key = ? AND run = ? AND fix = ?
        `)
        .run(state, Date.now(), d.project, d.key, d.run, d.fix),
    lateSeen: (project: string) =>
      new Map(
        raw
          .query<{ key: string; run: number; seen: string }, Bind>(
            'SELECT key, run, seen FROM factory_late WHERE project = ?',
          )
          .all(project)
          .map((x) => [`${x.key}\n${x.run}`, x.seen]),
      ),
    setLateSeen: (r: Run, sha: string) =>
      raw
        .query('INSERT OR REPLACE INTO factory_late (project, key, run, seen) VALUES (?, ?, ?, ?)')
        .run(r.project, r.key, r.run, sha),

    // factory_watch_evals: the watch's and the decide model's runs over their recorded sets.
    watchEvals: (project: string) =>
      raw
        .query<WatchEvalRow, Bind>(`
          SELECT * FROM factory_watch_evals
          WHERE project = ? AND question = '' AND done = 1
          ORDER BY at DESC, rowid DESC
          LIMIT 2
        `)
        .all(project),
    decideEval: (project: string, q: string) =>
      raw
        .query<WatchEvalRow, Bind>(`
          SELECT * FROM factory_watch_evals
          WHERE project = ? AND question = ? AND done = 1
          ORDER BY at DESC, rowid DESC
          LIMIT 1
        `)
        .get(project, q),
    // An eval made as it starts: its rowid. q: the decide model's question, '' the watch's.
    putEval: (project: string, model: string, weekly: boolean, q: string) =>
      raw
        .query(`
          INSERT INTO factory_watch_evals (project, model, n, agree, at, weekly, question)
          VALUES (?, ?, 0, 0, ?, ?, ?)
        `)
        .run(project, model, Date.now(), weekly ? 1 : 0, q).lastInsertRowid,
    addEvalUsd: (row: number | bigint, usd: number) =>
      raw.query('UPDATE factory_watch_evals SET watch_usd = watch_usd + ? WHERE rowid = ?').run(usd, row),
    evalDone: (row: number | bigint, n: number, agree: number, at: number) =>
      raw
        .query('UPDATE factory_watch_evals SET n = ?, agree = ?, at = ?, done = 1 WHERE rowid = ?')
        .run(n, agree, at, row),
  }
}
