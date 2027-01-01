// The store of the decisions: the journal, the foreman's advice and rules, and the causes of failed reviews.
import { type ForemanKind, RULE_REST, talkMove } from '../../../protocol.ts'
import type { RuledKind, Talk, TalkBody, TalkSaid } from '../../../protocol.ts'
import { type Bind } from '../../schema.ts'
import { TALK_KEEP } from '../policy/talk.ts'
import {
  type DecisionRow,
  type AdviceRow,
  type RuledRow,
  type SpecRow,
  type CauseRow,
  type FailureRow,
  type LineTalkRow,
  type OfferRow,
  type TicketRow,
  type SearchRow,
  type SeqRow,
  type LogRow,
  type VerdictRow,
  logOf,
  type Run,
  type StoreCtx,
} from './rows.ts'

// The line's memory: search, tickets, causes, the decision journal.
const HOST_FOREMAN = 'host' // the one foreman of every project of the host
export function journalStore({ raw, whereOf }: StoreCtx) {
  const before = (a: AdviceRow, has: "state = 'ready'" | 'opinions IS NOT NULL') =>
    raw
      .query<AdviceRow, Bind>(`
        SELECT * FROM factory_advice
        WHERE project = ? AND key = ? AND run = ? AND wait = ? AND id < ? AND ${has}
          AND id > COALESCE((
            SELECT MAX(d.id) FROM factory_advice d
            WHERE d.project = factory_advice.project AND d.key = factory_advice.key AND d.run = factory_advice.run
              AND d.wait = factory_advice.wait AND d.id < ? AND d.did IS NOT NULL
          ), 0)
        ORDER BY id DESC
        LIMIT 1
      `)
      .get(a.project, a.key, a.run, a.wait, a.id, a.id)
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
      // plan: a kind that a stored thread may hold and no reader knows
      const said = all<{ run: number; ts: number; kind: TalkSaid | 'plan'; body: string }>('factory_talk').flatMap(
        (x) => (x.kind === 'plan' ? [] : [{ ...JSON.parse(x.body), kind: x.kind, run: x.run, ts: x.ts } as Talk]),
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

    // factory_causes, factory_failures: why reviews failed.
    cause: (id: number) => raw.query<CauseRow, Bind>('SELECT * FROM factory_causes WHERE id = ?').get(id),
    // The last to fail first.
    causesOf: (project: string) =>
      raw
        .query<CauseRow, Bind>(`
          SELECT * FROM factory_causes c
          WHERE project = ?
          ORDER BY (SELECT max(ts) FROM factory_failures WHERE cause = c.id) DESC, id DESC
        `)
        .all(project),
    causesProposed: (project: string | undefined) => {
      const w = whereOf(project)
      return raw
        .query<CauseRow, Bind>(`
          SELECT * FROM factory_causes
          ${w[0] ? `${w[0]} AND` : 'WHERE'} state = 'proposed'
          ORDER BY id
        `)
        .all(...w[1])
    },
    putCause: (project: string, name: string, now: number) =>
      Number(
        raw
          .query('INSERT INTO factory_causes (project, name, ts, updated_at) VALUES (?, ?, ?, ?)')
          .run(project, name, now, now).lastInsertRowid,
      ),
    // The run's failure for the cause: the last round's words.
    putFailure: (cause: number, r: Run, x: Pick<FailureRow, 'title' | 'what' | 'quote'>, now: number) =>
      raw
        .query(`
          INSERT OR REPLACE INTO factory_failures (cause, project, key, run, title, what, quote, ts)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(cause, r.project, r.key, r.run, x.title, x.what, x.quote, now),
    failuresOf: (cause: number) =>
      raw.query<FailureRow, Bind>('SELECT * FROM factory_failures WHERE cause = ? ORDER BY ts').all(cause),
    failedAt: (project: string) =>
      raw
        .query<{ ts: number | null }, Bind>('SELECT max(ts) AS ts FROM factory_failures WHERE project = ?')
        .get(project)!.ts,
    // The project's verdicts, oldest first.
    judged: (project: string) =>
      raw
        .query<Pick<VerdictRow, 'key' | 'pass' | 'ts'>, Bind>(
          'SELECT key, pass, ts FROM factory_verdicts WHERE project = ? ORDER BY ts, rowid',
        )
        .all(project),

    // factory_offers: the foreman's own proposals.
    offer: (id: number) => raw.query<OfferRow, Bind>('SELECT * FROM factory_offers WHERE id = ?').get(id),
    offersOf: (project: string) =>
      raw.query<OfferRow, Bind>('SELECT * FROM factory_offers WHERE project = ? ORDER BY id').all(project),
    offersOpen: (project: string | undefined) => {
      const w = whereOf(project)
      return raw
        .query<OfferRow, Bind>(`
          SELECT * FROM factory_offers
          ${w[0] ? `${w[0]} AND` : 'WHERE'} state = 'open'
          ORDER BY id
        `)
        .all(...w[1])
    },
    putOffer: (project: string, body: string, usd: number, now: number) =>
      raw
        .query('INSERT INTO factory_offers (project, body, usd, ts, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(project, body, usd, now, now),
    offersLooked: (project: string) =>
      raw.query<{ ts: number }, Bind>('SELECT ts FROM factory_offer_looks WHERE project = ?').get(project)?.ts ?? 0,
    lookedOffers: (project: string, now: number) =>
      raw.query('INSERT OR REPLACE INTO factory_offer_looks (project, ts) VALUES (?, ?)').run(project, now),

    // foreman_talk: the human's talk with a foreman, the newest TALK_KEEP.
    lineTalk: () =>
      raw.query<LineTalkRow, Bind>('SELECT * FROM foreman_talk WHERE foreman = ? ORDER BY id').all(HOST_FOREMAN),
    putLineTalk: (ask: string, now: number, chat: string | null) => {
      const id = Number(
        raw
          .query('INSERT INTO foreman_talk (foreman, ask, ts, chat) VALUES (?, ?, ?, ?)')
          .run(HOST_FOREMAN, ask, now, chat).lastInsertRowid,
      )
      raw
        .query(`
          DELETE FROM foreman_talk
          WHERE foreman = ?1 AND id NOT IN (
            SELECT id FROM foreman_talk WHERE foreman = ?1 ORDER BY id DESC LIMIT ?2
          )
        `)
        .run(HOST_FOREMAN, TALK_KEEP)
      return id
    },
    dropLineTalk: (id: number) => raw.query('DELETE FROM foreman_talk WHERE id = ?').run(id),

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
    humanGate: (r: Run) =>
      raw
        .query<Pick<DecisionRow, 'verdict'>, Bind>(`
          SELECT verdict FROM factory_decisions
          WHERE project = ? AND key = ? AND run = ? AND subject = 'gate' AND by = 'human'
          ORDER BY id DESC
          LIMIT 1
        `)
        .get(r.project, r.key, r.run),
    decisionsOf: (project: string | undefined) => {
      const w = whereOf(project)
      return raw.query<DecisionRow, Bind>(`SELECT * FROM factory_decisions ${w[0]} ORDER BY id DESC`).all(...w[1])
    },
    // The human's decisions since.
    humanSince: (project: string, since: number) =>
      raw
        .query<{ n: number }, Bind>(`
          SELECT count(*) AS n FROM factory_decisions
          WHERE project = ? AND ts >= ? AND by = 'human'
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
    adviceBefore: (a: AdviceRow) => before(a, "state = 'ready'"),
    // The helpers' opinions there, of an advice that failed too.
    opinionsBefore: (a: AdviceRow) => before(a, 'opinions IS NOT NULL')?.opinions,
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
    putCauseUsd: (project: string, usd: number, now: number) =>
      raw.query('INSERT INTO factory_cause_usd (project, usd, ts) VALUES (?, ?, ?)').run(project, usd, now),
    // The foreman's dollars: its advice, what it wrote for tickets and the causes that it named.
    adviceUsd: (project: string, since: number) =>
      raw
        .query<{ n: number }, Bind>(
          `SELECT (SELECT coalesce(sum(usd), 0) FROM factory_advice WHERE project = ?1 AND ts >= ?2)
            + (SELECT coalesce(sum(usd), 0) FROM factory_specs WHERE project = ?1 AND ts >= ?2)
            + (SELECT coalesce(sum(usd), 0) FROM factory_needs WHERE project = ?1 AND ts >= ?2)
            + (SELECT coalesce(sum(usd), 0) FROM factory_cause_usd WHERE project = ?1 AND ts >= ?2) AS n`,
        )
        .get(project, since)!.n,
    needsAsked: (project: string, key: string, desc: string) =>
      !!raw.query('SELECT 1 FROM factory_needs WHERE project = ? AND key = ? AND desc = ?').get(project, key, desc),
    putNeedsAsked: (project: string, key: string, desc: string, usd: number, ts: number) =>
      raw
        .query('INSERT OR REPLACE INTO factory_needs (project, key, desc, usd, ts) VALUES (?, ?, ?, ?, ?)')
        .run(project, key, desc, usd, ts),
    specOn: (project: string, key: string, desc: string) =>
      raw
        .query<SpecRow, Bind>('SELECT * FROM factory_specs WHERE project = ? AND key = ? AND desc = ?')
        .get(project, key, desc),
    putSpec: (x: SpecRow) =>
      raw
        .query(
          'INSERT OR REPLACE INTO factory_specs (project, key, desc, kind, criteria, why, usd, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(x.project, x.key, x.desc, x.kind, x.criteria, x.why, x.usd, x.ts),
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

    // Its last n answers on a's task before the talk that a is of, of any run, oldest first: what it said, and what the
    // human said or did. On a's own wait only up to the human's last act there: a clarify keeps the wait.
    adviceOfTask: (a: AdviceRow, n: number) =>
      raw
        .query<Pick<AdviceRow, 'run' | 'wait' | 'why' | 'act' | 'reason' | 'say' | 'ask' | 'did'>, Bind>(`
          SELECT run, wait, why, act, reason, say, ask, did FROM factory_advice
          WHERE project = ?1 AND key = ?2 AND id < ?3 AND state = 'ready'
            AND (wait <> ?4 OR id <= coalesce((
              SELECT max(d.id) FROM factory_advice d
              WHERE d.project = ?1 AND d.key = ?2 AND d.wait = ?4 AND d.did IS NOT NULL
            ), 0))
          ORDER BY id DESC
          LIMIT ?5
        `)
        .all(a.project, a.key, a.id, a.wait, n)
        .reverse(),

    // factory_ruled: what a rule did; ruledDone: how it went.
    ruledOn: (r: Run) =>
      raw
        .query<RuledRow, Bind>('SELECT * FROM factory_ruled WHERE project = ? AND key = ? AND run = ?')
        .all(r.project, r.key, r.run),
    putRuled: (r: Run, x: Pick<RuledRow, 'kind' | 'act' | 'about' | 'words' | 'proof' | 'stop'>) =>
      raw
        .query<{ id: number }, Bind>(`
          INSERT INTO factory_ruled (project, key, run, kind, act, about, words, proof, stop, ts)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          RETURNING id
        `)
        .get(r.project, r.key, r.run, x.kind, x.act, x.about, x.words, x.proof, x.stop, Date.now())!.id,
    ruled: (id: number) => raw.query<RuledRow, Bind>('SELECT * FROM factory_ruled WHERE id = ?').get(id),
    ruledUndone: (id: number) =>
      raw.query("UPDATE factory_ruled SET undone = ?1, result = 'bad', done = ?1 WHERE id = ?2").run(Date.now(), id),
    // The acts that went through since, the newest first.
    ruledSince: (project: string, since: number) =>
      raw
        .query<RuledRow, Bind>(`
          SELECT * FROM factory_ruled
          WHERE project = ? AND ts >= ? AND result IS NOT 'failed'
          ORDER BY id DESC
        `)
        .all(project, since),
    // The human's choices on its advice since, by kind; agreed: those that took it as it was.
    advicePast: (project: string, since: number) =>
      raw
        .query<{ kind: ForemanKind; n: number; agreed: number }, Bind>(`
          SELECT kind, count(*) AS n, sum(agreed) AS agreed FROM factory_advice
          WHERE project = ? AND ts >= ? AND did IS NOT NULL AND kind IS NOT NULL AND act IS NOT NULL
          GROUP BY kind
        `)
        .all(project, since),
    ruledPast: (project: string, since: number) =>
      raw
        .query<{ kind: ForemanKind; n: number; good: number; undone: number }, Bind>(`
          SELECT kind, count(*) AS n, sum(result IS 'good') AS good, sum(undone IS NOT NULL) AS undone
          FROM factory_ruled
          WHERE project = ? AND ts >= ? AND result IS NOT 'failed'
          GROUP BY kind
        `)
        .all(project, since),
    ruledDone: (id: number, result: NonNullable<RuledRow['result']>) =>
      raw.query('UPDATE factory_ruled SET result = ?, done = ? WHERE id = ?').run(result, Date.now(), id),
    // The last RULE_REST.bad runs with a judged act of a kind in the project, newest first: each by its last one.
    ruledLast: (project: string, kind: RuledKind) =>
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
        .all(project, kind, RULE_REST.bad),
  }
}
