import { isOffLine, OPEN_LESSON, talkMove } from '../protocol.ts'
import type { FactoryEval, FactoryMisses, RuledKind, Talk, TalkBody, TalkSaid } from '../protocol.ts'
import {
  type ItemRow,
  type DecisionRow,
  type AdviceRow,
  type RuledRow,
  type DefectRow,
  type EvalRow,
  type SpecRow,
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

// The line's memory: search, tickets, lessons, the decision journal and the decide model's evals.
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

    // factory_decisions: the journal.
    // The human's own verdict on a matter.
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
    fastOf: (r: Run) =>
      raw
        .query<DecisionRow, Bind>(`
          SELECT * FROM factory_decisions
          WHERE project = ? AND key = ? AND run = ? AND question IS NOT NULL
          ORDER BY id
        `)
        .all(r.project, r.key, r.run),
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
          ${w[0] ? `${w[0]} AND` : 'WHERE'} ${fastLive}
          ORDER BY id
        `)
        .all(...w[1])
    },
    decisionsOf: (project: string | undefined) => {
      const w = whereOf(project)
      return raw.query<DecisionRow, Bind>(`SELECT * FROM factory_decisions ${w[0]} ORDER BY id DESC`).all(...w[1])
    },
    // The journal since (FactoryMetrics decisions), a decision each: the matters decide settled (its answers in effect
    // on one ask), the human's (their own, or before 0.12.0 a confirm or reject of the product's); decide's
    // answers not admitted on a matter the line decided (shadow; advice on the human's own go is none), and decide's
    // dollars, its evals' too.
    journalSince: (project: string, since: number) =>
      raw
        .query<{ decide: number; you: number; shadow: number; usd: number }, Bind>(`
          SELECT
            count(DISTINCT CASE WHEN question IS NOT NULL AND outcome = 'applied' THEN ${MATTER} END) AS decide,
            count(*) FILTER (WHERE by = 'human' OR outcome IN ('confirmed', 'rejected')) AS you,
            count(*) FILTER (WHERE question IS NOT NULL AND outcome = 'shadow' AND advice = 0) AS shadow,
            coalesce(sum(watch_usd) FILTER (WHERE question IS NOT NULL), 0)
            + (SELECT coalesce(sum(watch_usd), 0) FROM factory_watch_evals WHERE project = ?1 AND at >= ?2 AND question != '') AS usd
          FROM factory_decisions
          WHERE project = ?1 AND ts >= ?2
        `)
        .get(project, since)!,
    // The decide model's dollars since (the watch's too, before 0.12.0), a late defect's question too.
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
    // The foreman's dollars: its advice and what it wrote for tickets.
    adviceUsd: (project: string, since: number) =>
      raw
        .query<{ n: number }, Bind>(
          `SELECT (SELECT coalesce(sum(usd), 0) FROM factory_advice WHERE project = ?1 AND ts >= ?2)
            + (SELECT coalesce(sum(usd), 0) FROM factory_specs WHERE project = ?1 AND ts >= ?2) AS n`,
        )
        .get(project, since)!.n,
    specOn: (project: string, key: string, desc: string) =>
      raw
        .query<SpecRow, Bind>('SELECT * FROM factory_specs WHERE project = ? AND key = ? AND desc = ?')
        .get(project, key, desc),
    putSpec: (x: SpecRow) =>
      raw
        .query(
          'INSERT OR REPLACE INTO factory_specs (project, key, desc, kind, criteria, usd, ts) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(x.project, x.key, x.desc, x.kind, x.criteria, x.usd, x.ts),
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

    // factory_ruled: what a rule did; ruledDone: how it went.
    ruledOn: (r: Run) =>
      raw
        .query<RuledRow, Bind>('SELECT * FROM factory_ruled WHERE project = ? AND key = ? AND run = ?')
        .all(r.project, r.key, r.run),
    putRuled: (r: Run, kind: RuledKind, about: string | null) =>
      raw
        .query<{ id: number }, Bind>(
          'INSERT INTO factory_ruled (project, key, run, kind, about, ts) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
        )
        .get(r.project, r.key, r.run, kind, about, Date.now())!.id,
    ruledDone: (id: number, result: NonNullable<RuledRow['result']>) =>
      raw.query('UPDATE factory_ruled SET result = ?, done = ? WHERE id = ?').run(result, Date.now(), id),
    // Whether the decide model, admitted, would drop the criterion of the dispute opened at.
    dropSaid: (r: Run, at: number) =>
      !!raw
        .query(`
          SELECT 1 FROM factory_decisions
          WHERE project = ? AND key = ? AND run = ? AND subject = 'dispute' AND at = ? AND question = 'keep'
            AND outcome = 'applied' AND verdict = 'drop'
        `)
        .get(r.project, r.key, r.run, at),
    // The last n runs with a judged act of a kind in the project, newest first: each by its last one.
    ruledLast: (project: string, kind: RuledKind, n: number) =>
      raw
        .query<Pick<RuledRow, 'result' | 'done'>, Bind>(`
          SELECT result, done FROM factory_ruled
          WHERE id IN (
            SELECT MAX(id) FROM factory_ruled
            WHERE project = ? AND kind = ? AND result IN ('good', 'bad')
            GROUP BY key, run
          )
          ORDER BY done DESC, id DESC
          LIMIT ?
        `)
        .all(project, kind, n),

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

    // factory_watch_evals: the decide model's runs over its recorded sets (question '': the watch's, before 0.12.0).
    decideEval: (project: string, q: string) =>
      raw
        .query<EvalRow, Bind>(`
          SELECT * FROM factory_watch_evals
          WHERE project = ? AND question = ? AND done = 1
          ORDER BY at DESC, rowid DESC
          LIMIT 1
        `)
        .get(project, q),
    // An eval made as it starts: its rowid. q: the decide model's question.
    putEval: (project: string, model: string, weekly: boolean, q: string) =>
      raw
        .query(`
          INSERT INTO factory_watch_evals (project, model, n, agree, at, weekly, question)
          VALUES (?, ?, 0, 0, ?, ?, ?)
        `)
        .run(project, model, Date.now(), weekly ? 1 : 0, q).lastInsertRowid,
    addEvalUsd: (row: number | bigint, usd: number) =>
      raw.query('UPDATE factory_watch_evals SET watch_usd = watch_usd + ? WHERE rowid = ?').run(usd, row),
    evalDone: (row: number | bigint, e: Pick<FactoryEval, 'n' | 'agree' | 'at' | keyof FactoryMisses>) =>
      raw
        .query(`
          UPDATE factory_watch_evals
          SET n = ?, agree = ?, at = ?, stops = ?, allow = ?, refuse = ?, undecided = ?, done = 1
          WHERE rowid = ?
        `)
        .run(e.n, e.agree, e.at, e.stops, e.allow, e.refuse, e.undecided, row),
  }
}
