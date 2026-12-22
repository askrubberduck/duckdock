import type { Database } from 'bun:sqlite'

import { chatsFromColumns } from './factory-store-chats.ts'
import { codesFromReasons, productGone, racesOver, standingFromState } from './factory-store-line.ts'
import { table } from './schema.ts'

// The factory line's tables and their indexes, in the order the store makes them.
export function factoryTables(raw: Database) {
  // phase, step, end, hold: where it stands (ItemRow).
  // sha: the candidate, claimed and then reviewed; it is what gets pushed. The review's facts: the round (one per
  // claim), dirty and base at its start, the criteria (null from a claim till its round opens). Its chats (builder,
  // reviewers, planner, roles): factory_chats.
  // comment: the verdict table its PR is still owed (posted by step, never under a halt). watch, ask, wait_until:
  // its waits' facts (factory-waits.ts); waits: a queued one's unreadable ticket reads in a row (fresh's wait).
  // held_until: heldUntil. spent: the run's dollars, as cost_usd but never reset by a resolve. pr_base: the base branch its PR merged into (GitHub's); merged_at:
  // GitHub's merge time, the held window's start. source, spawned_from, acceptor, max_usd, max_turns: FactoryItem's
  // (source, spawnedFrom, ...). reviewers: as many as a rule of the project wants (rulesOn, raiseOf), null: its class's.
  // file: a proposal let go, its ticket still to be made before it starts. kind: FactoryItem's;
  // doc: a document kind's factory_results row handed in this working stint (none: not done yet). blocked_by: blockedBy,
  // a JSON list; blocked: blocked. asking: Asking, JSON; answer: its answer in, not yet sent to the builder
  // (redacted); asks: questions asked in the attempt asks_attempt (attempts then).
  // dispute: Dispute, JSON, with the human's verdict on it (verdict, note) till the builder is told; disputes: the
  // run's; dropped_criteria: the texts the human dropped for the run, JSON; amended: those they changed (JSON, in
  // order, from: its words till then). lowered: enqueued with acceptor human.
  // acceptor: the delivered document's (acceptorOf then); accepted_by: FactoryItem's acceptedBy; report: the human
  // has yet to see it.
  // line: the steps of its line (StepRow[], JSON) as they were at its run's start (stepsIn). rules: its project's
  // [[factory.rules]] of that moment (FactoryRule[], JSON), which raise it (rulesOn).
  // step_at: when its time at its step began ([factory.steps] minutes). labels (JSON), priority: its ticket's, as it was
  // put on the line and as its run's first start read them. diff: its sha's changed paths and lines (diffOf, JSON), read
  // only for a line whose when asks for them. went: the outcomes of the project's steps (wentOf, JSON), one gone once the
  // item stands at it or before it again. poll_at: not before it does its step's command run again (it said not yet).
  // asked: who the project's step that asks was put to (human, role:<name>), null: not put yet.
  // outcome: what the agent of the project's step answered (StepOutcome, JSON), till its turn's end.
  // hold_why: why the human has it at a step past the PR, where why stays its PR's or its merge's (standsFast).
  // lessons: the lesson ids its builder named (lessonIds), as of its last claim, JSON. done: its kind's ("commits",
  // "document") as it was put on the line or its kind set. pick_agent, pick_model: the human's builder at enqueue.
  // url, acceptance: its ticket's link and criteria (the description's, JSON; none: an FP-<n>'s, read from its prompt),
  // as the prompt was read; ticket_at, spec: the ticket's updatedAt and a hash of its kind and criteria as its run's first
  // start read them (none before it), desc a hash of its title and description then. gate_by: an FP-<n>'s blockers as
  // the gate set them (JSON), kept once it is filed as a ticket: no tracker link can name an FP-<n>. builder_agent,
  // builder_model: its builder chat's, set once one is made (the router's data): the model as the agent
  // last reported it, else as asked (builder_asked: the chat's model, else none) or the form a run
  // asked so reported. check_out: the round's check ([factory] check) passed on sha, its output's tail; null: not run on it.
  // parent: FactoryItem's. seen_at: a proposed ticket's updatedAt as the gate last read it (a change: its facts again).
  // signed: the sha the human accepted for its merge (the acts toPr and sign). merge_why,
  // release_why: what its merge, its release waits for by [factory.merge], [factory.release] (mergeWait, cut), JSON.
  // merge_step: its merge wait's step as the queue head's deadline reads it (MergeStep, JSON; setWait).
  // writes: a line chat's batch of tracker writes (FactoryWrite[], JSON), its checked rows (rows, JSON) written on its go
  // (file), never run.
  // views: FactoryItem.views, JSON; view_dir: its gate views' detached worktree, removed as it leaves the gate.
  // class, class_by: FactoryItem's class, classBy; kept when the key is enqueued again (one class an item).
  // rank: FactoryItem's, seeded by its ticket's priority; kept when the key is enqueued again (factory-gate.ts toGate).
  // already: the builder's factory_already claim this working stint, JSON { ref, evidence } (redacted): its review checks
  // the base, a pass ends the item already.
  // prompt_ver: what shaped its builder's first prompt (factory-prompt.ts promptVer), as last sent. tokens_in, tokens_out,
  // cache_read: its chats' turns' tokens (builder, reviewers, roles), charged with its dollars.
  // chain: the builders a diverged review loop moved the run through (ChainStep[], JSON), the first one's first; none:
  // its first builder still.
  // plan: a deep run's plan (factory_plan, redacted), its builder's first prompt's;
  // subtasks: the plan's split of the task (Params<'factory.plan'>['subtasks'], JSON, redacted), put on the gate at its turn's end;
  // split: 1 on an item a plan's split made (it may plan, never split again).
  // risk: the seats its review rounds' risk signals added (risksOf), the highest of its rounds.
  // race: a race's twin, before 0.12.0: the key of the item it raced, the same run; its own key <key>-RACE<run>.
  // ver: its transitions so far, on across its runs (factory-machine.ts): a decision made on a row of another ver is
  // dropped (apply, transition).
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_items (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      phase TEXT NOT NULL DEFAULT 'proposed',
      step TEXT,
      end TEXT,
      hold INTEGER NOT NULL DEFAULT 0,
      line TEXT,
      rules TEXT,
      step_at INTEGER,
      prompt TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      turns INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      stall INTEGER NOT NULL DEFAULT 0,
      workspace TEXT,
      reason TEXT,
      run INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      sha TEXT,
      round INTEGER NOT NULL DEFAULT 0,
      dirty INTEGER,
      base TEXT,
      criteria TEXT,
      seat INTEGER NOT NULL DEFAULT 0,
      comment TEXT,
      watch TEXT,
      ask TEXT,
      wait_until INTEGER,
      waits INTEGER NOT NULL DEFAULT 0,
      held_until INTEGER,
      held_days INTEGER,
      spent REAL NOT NULL DEFAULT 0,
      pr_base TEXT,
      merged_at INTEGER,
      source TEXT NOT NULL DEFAULT 'human',
      spawned_from TEXT,
      acceptor TEXT NOT NULL DEFAULT 'human',
      max_usd REAL,
      max_turns INTEGER,
      reviewers INTEGER,
      file INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL DEFAULT 'code',
      doc INTEGER,
      blocked_by TEXT,
      blocked INTEGER NOT NULL DEFAULT 0,
      asking TEXT,
      answer TEXT,
      asks INTEGER NOT NULL DEFAULT 0,
      asks_attempt INTEGER NOT NULL DEFAULT 0,
      dispute TEXT,
      disputes INTEGER NOT NULL DEFAULT 0,
      dropped_criteria TEXT,
      amended TEXT,
      lowered INTEGER NOT NULL DEFAULT 0,
      accepted_by TEXT,
      report INTEGER NOT NULL DEFAULT 0,
      lessons TEXT,
      done TEXT NOT NULL DEFAULT 'commits',
      builder_agent TEXT,
      builder_model TEXT,
      builder_asked TEXT,
      pick_agent TEXT,
      pick_model TEXT,
      check_out TEXT,
      release TEXT,
      url TEXT,
      ticket_tracker TEXT,
      acceptance TEXT,
      ticket_at TEXT,
      spec TEXT,
      desc TEXT,
      gate_by TEXT,
      parent TEXT,
      parent_title TEXT,
      seen_at TEXT,
      signed TEXT,
      why TEXT,
      merge_why TEXT,
      merge_step TEXT,
      release_why TEXT,
      writes TEXT,
      rows TEXT,
      views TEXT,
      view_dir TEXT,
      class TEXT,
      class_by TEXT,
      rank REAL NOT NULL DEFAULT 5,
      already TEXT,
      prompt_ver TEXT,
      tokens_in INTEGER,
      tokens_out INTEGER,
      cache_read INTEGER,
      chain TEXT,
      plan TEXT,
      subtasks TEXT,
      split INTEGER,
      risk INTEGER NOT NULL DEFAULT 0,
      race TEXT,
      labels TEXT,
      priority TEXT,
      diff TEXT,
      went TEXT,
      poll_at INTEGER,
      hold_why TEXT,
      asked TEXT,
      outcome TEXT,
      ver INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project, key)
    )
  `,
  )
  codesFromReasons(raw)
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_log (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      ts INTEGER NOT NULL,
      from_state TEXT,
      to_state TEXT NOT NULL,
      reason TEXT,
      run INTEGER NOT NULL DEFAULT 1,
      by TEXT,
      p REAL,
      code TEXT
    )
  `,
  )
  // Append-only: each round's accepted verdicts, one a seat (its reviewers in turn, from 0). sha: the HEAD it reviewed.
  // agent, model: its reviewer chat's, the model as the chat last reported it, else as asked.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_verdicts (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      round INTEGER NOT NULL,
      sha TEXT,
      pass INTEGER NOT NULL,
      criteria TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      ts INTEGER NOT NULL,
      seat INTEGER NOT NULL DEFAULT 0,
      agent TEXT,
      model TEXT
    )
  `,
  )
  // A run's log and verdicts: factory.list reads them for each item. The log's key comes first: a project's reads
  // (listLog's last 500, movesIn) keep their table scan in rowid order, with no sort.
  raw.run('CREATE INDEX IF NOT EXISTS factory_log_item ON factory_log (key, project, run)')
  raw.run('CREATE INDEX IF NOT EXISTS factory_verdicts_run ON factory_verdicts (project, key, run)')
  // A key enqueued again replaces its row: the run it held is kept here, for metrics, and one still merged is held
  // here (step, reason: its landed SHA, and the window's columns, as factory_items'). Its trail (prompt_ver, tokens)
  // as factory_items'; turns charged to it after are added to its tokens.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_runs (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      phase TEXT NOT NULL DEFAULT 'ended',
      step TEXT,
      end TEXT,
      spent REAL NOT NULL,
      ts INTEGER NOT NULL,
      reason TEXT,
      workspace TEXT,
      pr_base TEXT,
      merged_at INTEGER,
      held_until INTEGER,
      kind TEXT NOT NULL DEFAULT 'code',
      accepted_by TEXT,
      lessons TEXT,
      prompt TEXT,
      done TEXT NOT NULL DEFAULT 'commits',
      builder_agent TEXT,
      builder_model TEXT,
      builder_asked TEXT,
      ticket_at TEXT,
      spec TEXT,
      held_days INTEGER,
      prompt_ver TEXT,
      tokens_in INTEGER,
      tokens_out INTEGER,
      cache_read INTEGER
    )
  `,
  )
  // Each chat of a run in one role (ChatRow, factory-bindings.ts): one row a binding, a reviewer's one a seat. The
  // turn router finds a chat's binding by its session.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_chats (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      role TEXT NOT NULL,
      seat INTEGER NOT NULL DEFAULT 0,
      session TEXT,
      agent TEXT,
      fallback TEXT,
      sent INTEGER NOT NULL DEFAULT 0,
      turns INTEGER NOT NULL DEFAULT 0,
      judged INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (project, key, run, role, seat)
    )
  `,
  )
  raw.run('CREATE INDEX IF NOT EXISTS factory_chats_session ON factory_chats (session)')
  chatsFromColumns(raw)
  standingFromState(raw)
  // Append-only: each document a builder handed in (factory_result); round: the review rounds before it.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_results (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      round INTEGER NOT NULL,
      text TEXT NOT NULL,
      ts INTEGER NOT NULL
    )
  `,
  )
  // FP-<n>'s last n: a key renamed by its ticket is never given again.
  table(raw, 'CREATE TABLE IF NOT EXISTS factory_seq (project TEXT PRIMARY KEY, n INTEGER NOT NULL)')
  // The journal (FactoryDecision): the decisions on the items' matters, the human's too. at: the
  // matter's own ts (its asking's or dispute's; 0: a proposal), what tells it from a later one on the same item; pending,
  // sent, turns: the product's, before 0.12.0.
  // journal: the journal as the watch saw it when the decision was made, before 0.12.0.
  // criterion: a dispute decision's (its id), "" else: a matter is its item's run and subject, and a dispute's criterion.
  // A fast decision's (by decide:<model>): question, p, hash (of its state, the matter); journal: its question (an eval asks it so);
  // advice: asked on the human's own go, journaled only.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_decisions (
      id INTEGER PRIMARY KEY,
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      subject TEXT NOT NULL,
      at INTEGER NOT NULL,
      matter TEXT NOT NULL,
      verdict TEXT,
      reason TEXT,
      text TEXT,
      by TEXT NOT NULL,
      watch TEXT,
      outcome TEXT NOT NULL,
      pending INTEGER NOT NULL DEFAULT 0,
      sent INTEGER NOT NULL DEFAULT 0,
      turns INTEGER NOT NULL DEFAULT 0,
      watch_usd REAL NOT NULL DEFAULT 0,
      ts INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      revises INTEGER,
      journal TEXT,
      criterion TEXT NOT NULL DEFAULT '',
      question TEXT,
      p REAL,
      hash TEXT,
      advice INTEGER NOT NULL DEFAULT 0
    )
  `,
  )
  // A run's matters; its key first, as factory_log_item's: a project's reads keep their scan in id order.
  raw.run('CREATE INDEX IF NOT EXISTS factory_decisions_item ON factory_decisions (key, project, run)')
  // Each run of the decide model over a question's recorded set (FactoryEval, decideEval), made as it starts, its dollars
  // added as they come; stops, allow, refuse, undecided: its FactoryMisses (NULL: an eval before they were counted, no admission);
  // done: run through. The latest done is the admission's, and the weekly's last time.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_watch_evals (
      project TEXT NOT NULL,
      model TEXT NOT NULL,
      n INTEGER NOT NULL,
      agree INTEGER NOT NULL,
      at INTEGER NOT NULL,
      weekly INTEGER NOT NULL DEFAULT 0,
      watch_usd REAL NOT NULL DEFAULT 0,
      done INTEGER NOT NULL DEFAULT 0,
      question TEXT NOT NULL DEFAULT '',
      stops INTEGER,
      allow INTEGER,
      refuse INTEGER,
      undecided INTEGER
    )
  `,
  )
  productGone(raw)
  racesOver(raw)
  // Lessons (FactoryLesson; key, run: its source), ids never given again; their text searched (factory_lessons_fts, its
  // rowid the id) for a close one. factory_lesson_log: append-only, each change, and each lesson not made as a duplicate.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_lessons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      text TEXT NOT NULL,
      state TEXT NOT NULL,
      helped INTEGER NOT NULL DEFAULT 0,
      harmed INTEGER NOT NULL DEFAULT 0,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      ts INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `,
  )
  raw.run("CREATE VIRTUAL TABLE IF NOT EXISTS factory_lessons_fts USING fts5(text, tokenize = 'porter unicode61')")
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_lesson_log (
      project TEXT NOT NULL,
      lesson INTEGER NOT NULL,
      key TEXT,
      run INTEGER,
      ts INTEGER NOT NULL,
      what TEXT NOT NULL
    )
  `,
  )
  // The past tasks (one row a run that ended): its task, its outcome and why, for a builder's first message.
  raw.run(`
    CREATE VIRTUAL TABLE IF NOT EXISTS factory_search USING fts5(
      project UNINDEXED,
      key UNINDEXED,
      run UNINDEXED,
      outcome UNINDEXED,
      text,
      why,
      more,
      tokenize = 'porter unicode61'
    )
  `)
  // The ticket's status comment (statusOf), one a key across its runs: its id, the text and release version last sent.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_tickets (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      comment TEXT,
      text TEXT,
      version TEXT,
      PRIMARY KEY (project, key)
    )
  `,
  )
  // Append-only: the journal's events of a project, no item's (protocol.ts FactoryEvent; its row as is).
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_events (
      project TEXT NOT NULL,
      ts INTEGER NOT NULL,
      what TEXT NOT NULL,
      text TEXT,
      by TEXT
    )
  `,
  )
  // A check that failed, then passed on one rerun of its failed test files (runCheck): a row a file, by the run's round
  // (the round's check, run again, replaces them).
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_flakes (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      round INTEGER NOT NULL,
      file TEXT NOT NULL,
      ts INTEGER NOT NULL
    )
  `,
  )
  raw.run('CREATE INDEX IF NOT EXISTS factory_flakes_run ON factory_flakes (project, key, run, round)')
  // What is said on a run (protocol.ts Talk, but its verdicts and moves): body, its kind's data as JSON.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_talk (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      ts INTEGER NOT NULL,
      kind TEXT NOT NULL,
      body TEXT NOT NULL
    )
  `,
  )
  raw.run('CREATE INDEX IF NOT EXISTS factory_talk_key ON factory_talk (project, key)')
  // The foreman's advice (factory-foreman.ts): AdviceRow.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_advice (
      id INTEGER PRIMARY KEY,
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      ts INTEGER NOT NULL,
      wait TEXT NOT NULL,
      state TEXT NOT NULL,
      why TEXT,
      act TEXT,
      reason TEXT,
      missing TEXT,
      note TEXT,
      amend TEXT,
      ask TEXT,
      answer TEXT,
      answered INTEGER,
      say TEXT,
      quotes TEXT,
      usd REAL NOT NULL DEFAULT 0,
      did TEXT
    )
  `,
  )
  raw.run('CREATE INDEX IF NOT EXISTS factory_advice_key ON factory_advice (project, key, run)')
  // What the foreman wrote for a ticket that lacks its kind or its criteria: SpecRow, one a text (descOf).
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_specs (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      desc TEXT NOT NULL,
      kind TEXT NOT NULL,
      criteria TEXT NOT NULL,
      usd REAL NOT NULL,
      ts INTEGER NOT NULL,
      PRIMARY KEY (project, key, desc)
    )
  `,
  )
  // What hostd did by a rule of the foreman's (factory-foreman.ts): RuledRow.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_ruled (
      id INTEGER PRIMARY KEY,
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      kind TEXT NOT NULL,
      about TEXT,
      ts INTEGER NOT NULL,
      result TEXT,
      done INTEGER
    )
  `,
  )
  raw.run('CREATE INDEX IF NOT EXISTS factory_ruled_key ON factory_ruled (project, key, run)')
  // Late defects (factory-late.ts): DefectRow; and the base's commit up to which a run's later commits were read.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_defects (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      fix TEXT NOT NULL,
      subject TEXT NOT NULL,
      lines INTEGER NOT NULL,
      state TEXT NOT NULL,
      by TEXT,
      usd REAL NOT NULL DEFAULT 0,
      ts INTEGER NOT NULL,
      ruled_at INTEGER,
      PRIMARY KEY (project, key, run, fix)
    )
  `,
  )
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_late (
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      run INTEGER NOT NULL,
      seen TEXT NOT NULL,
      PRIMARY KEY (project, key, run)
    )
  `,
  )
  // The host's providers out (Out), and back (until null): a restart keeps both.
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS factory_providers (
      key TEXT PRIMARY KEY,
      agent TEXT NOT NULL,
      account TEXT NOT NULL,
      label TEXT,
      until INTEGER,
      reason TEXT NOT NULL,
      waits INTEGER NOT NULL,
      project TEXT NOT NULL,
      back_at INTEGER
    )
  `,
  )
}
