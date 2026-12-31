// Review in the chat (workspace.review): a read-only chat of the other agent family (claude <-> codex) reviews a chat's
// work at HEAD as it is at the round's start, and answers with the reviewer's factory_verdict (checkCriteria, plus
// file:line findings). A verdict counts only while HEAD is still that commit and the tree clean, as the reviewer's.
// Each chat has one review, its rounds stacked; every change posts the whole of it as the chat's review event (the
// card), the latest round's verdict goes on the workspace and, as a table, on the branch's PR.
import { AGENT_TRAITS } from '../agents.ts'
import { gitLimits, tryGit } from '../node/git.ts'
import {
  permissionsOf,
  midTurn,
  anthropicRun,
  AGENTS,
  spawnBounds,
  taskPick,
  taskRows,
  type AgentConfig,
  type TaskRow,
  type AgentId,
  type AgentKind,
  type Params,
  type Review,
  type ChatReviewFinding,
  type ReviewRound,
  type Session,
  type SessionEvent,
  type Workspace,
  type SessionId,
  sandboxOf,
} from '../protocol.ts'
import { unfenced } from '../protocol/handoff.ts'
import { acceptanceOf } from '../trackers/tickets.ts'
import { type Db } from './db.ts'
import { data } from './factory/policy/policy.ts'
import { cell, criteriaTable, checkCriteria, criteriaOf } from './factory/policy/verdict.ts'
import type { Sessions, Via } from './sessions/sessions.ts'
import type { Settings } from './settings/settings.ts'

const MAX_FINDINGS = 50,
  MAX_FINDING = 2000,
  MAX_REASON = 500,
  MAX_TASK = 8000,
  MAX_FILES = 200
const REMIND =
  'duckdock review: no verdict yet. Answer with the factory_verdict tool now: every criterion id once, with evidence for each pass, and your findings as file, line and text. Then stop.'
// A message to the reviewer as its user event says it is from: the review, its body without the prefix.
const said = (text: string): Via => ({
  origin: {
    kind: 'review',
    ...(text === REMIND && { remind: true as const }),
    body: text.replace(/^duckdock review: /, ''),
  },
})
// A repo path as the reviewer names it: relative, no .. segment.
const pathOk = (f: string) => !!f && f.length <= 500 && !f.startsWith('/') && !f.split(/[\\/]/).includes('..')
// The reviewer: the other family of the two that run read-only (claude without write tools, codex in its read-only
// sandbox); opencode and antigravity have no read-only mode (agy's plan mode is no sandbox), so they never review. A chat runs Anthropic's models when
// its agent is claude or its model names them (an opencode anthropic/…, say); then codex reviews, else claude.
const otherOf = (agent: AgentId, model: string | undefined): AgentKind =>
  anthropicRun(agent, model) ? 'codex' : 'claude'
// The matrix's review row over it: its first model that may review and that the row's family lets.
const pickOf = async (
  agent: AgentId,
  model: string | undefined,
  row: TaskRow,
  on: (a: AgentKind) => boolean,
  signedOut: () => Promise<AgentKind[]>,
): Promise<AgentConfig> => {
  const models = row.models?.filter((c) => AGENT_TRAITS[c.agent].reviews) ?? []
  const r =
    models.length
    && taskPick(
      { ...row, models },
      {
        bounds: spawnBounds([]),
        on: AGENTS.filter(on),
        out: new Set(await signedOut()),
        author: { agent, ...(model && { model }) },
      },
    )
  return r && 'pick' in r ? r.pick : { agent: otherOf(agent, model) }
}

const tableOf = (r: ReviewRound, agent: AgentId) =>
  [
    `duckdock review r${r.round} at ${r.sha} by ${agent}: ${r.pass ? 'APPROVE' : 'REJECT'}`,
    '',
    ...criteriaTable(r.criteria),
    ...(r.findings.length
      ? ['', 'Findings:', ...r.findings.map((f) => `- \`${f.file}:${f.line}\` ${cell(f.text)}`)]
      : []),
    ...(r.notes.trim() ? ['', r.notes.trim()] : []),
  ].join('\n')

export function createReview(
  db: Db,
  sessions: Sessions,
  settings: Settings,
  signedOut: () => Promise<AgentKind[]>, // taskPick's out
) {
  const raw = db.raw
  raw.run(`
    CREATE TABLE IF NOT EXISTS reviews (
      session TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      data TEXT NOT NULL
    )
  `)
  const reminded = new Set<string>() // reviewer chats told once to answer this round
  const starting = new Set<string>() // reviewed chats whose round is being started: a second start is refused
  let down = false // hostd stopping: the db closes under a PR post in flight
  const get = (session: SessionId): Review | null => {
    const r = raw.query('SELECT data FROM reviews WHERE session = ?').get(session) as { data: string } | null
    return r && JSON.parse(r.data)
  }
  // Stored, then the card in the reviewed chat, and the round on the workspace unless another chat's review there has
  // a later round (a dismissal or a late PR post of an older review leaves the newer one shown).
  const save = (v: Review) => {
    raw
      .query(`
        INSERT INTO reviews VALUES (?, ?, ?)
        ON CONFLICT (session) DO UPDATE SET data = excluded.data
      `)
      .run(v.session, v.workspace, JSON.stringify(v))
    sessions.post(v.session, { type: 'review', review: v })
    const last = v.rounds.at(-1)!,
      shown = db.workspace(v.workspace)?.review
    const other = shown && shown.session !== v.session ? get(shown.session)?.rounds.at(-1) : undefined
    if (!other || other.ts <= last.ts)
      (db.setReview(v.workspace, { session: v.session, round: last.round, pass: last.pass }),
        sessions.wsChanged(v.workspace))
    return v
  }
  const running = (v: Review | null) => {
    const r = v?.rounds.at(-1)
    return r && r.pass === null && !r.error ? r : null
  }
  const fail = (session: SessionId, reviewer: SessionId, error: string) => {
    const v = get(session),
      r = running(v)
    if (v && r?.reviewer === reviewer) ((r.error = error), save(v))
  }
  const git = (dir: string, args: string[]) => tryGit(dir, args, {}, gitLimits.shortMs)
  // The task the chat's work answers: the turn's prompt, else its first one.
  const taskOf = (session: SessionId, turn?: number) => {
    const evs = db.events(session, 0) as SessionEvent[]
    const at = turn === undefined ? -1 : evs.findIndex((e) => e.type === 'turn_start' && e.turn === turn)
    if (turn !== undefined && at < 0) throw new Error(`no turn ${turn} in session ${session}`)
    const u =
      at < 0 ? evs.find((e) => e.type === 'user' && !e.relay) : evs.slice(0, at).findLast((e) => e.type === 'user')
    const t = u?.type === 'user' ? unfenced(u.text) : ''
    return t.length > MAX_TASK ? `${t.slice(0, MAX_TASK)}…` : t
  }

  // A restart ended every reviewer's turn: a round still waiting for its verdict gets none.
  for (const { data: d } of raw.query('SELECT data FROM reviews').all() as { data: string }[]) {
    const v: Review = JSON.parse(d),
      r = running(v)
    if (r) ((r.error = 'hostd restarted during the review'), save(v))
  }

  // by: the chat's agent (session.review) gets one round a commit and the host's cap of rounds a chat; the human none.
  async function begin(target: Session, w: Workspace, turn: number | undefined, by: 'agent' | 'human') {
    const prior = get(target.id),
      run = running(prior)
    if (run) {
      const s = db.get(run.reviewer)
      if (s && midTurn(s.status)) throw new Error(`review r${run.round} of this chat is running`)
    }
    if (by === 'agent') {
      const n = prior?.rounds.filter((r) => r.by === 'agent').length ?? 0
      const v = settings.get({})
      if (n >= permissionsOf(v.app, v.host).agentRounds)
        throw new Error(`this chat's agent started ${n} review rounds, the host's limit: ask the human`)
    }
    const st = await sessions.workspaceStatus({ id: w.id })
    if (st.dirty) throw new Error(`${st.dirty} uncommitted change(s): commit them first, a review is of a commit`)
    const sha = st.head?.sha
    if (!sha) throw new Error('no commit to review')
    const done = prior?.rounds.findLast((r) => r.pass !== null || !!r.error) // its verdict or its error is in
    if (by === 'agent' && done?.sha === sha)
      throw new Error(`r${done.round} already reviewed ${sha.slice(0, 7)}: commit a change first`)
    const task = taskOf(target.id, turn)
    const { agent, model, effort, fast } = await pickOf(
      target.agent,
      db.ranOf(target.id, target),
      taskRows(settings.effective(w.projectId).tasks).review!,
      settings.agentOn,
      signedOut,
    )
    // What changed since the last round, and the commit touching each open finding's file (its candidate fix, settled by
    // this round's verdict). Read first; the review is changed only past the last await, as stored then.
    const prev = prior?.rounds.findLast((r) => r.sha)
    let since: string | null = null
    const touched = new Map<string, string>() // file -> the latest commit since prev touching it
    if (prev && prev.sha !== sha) {
      const [n, files] = await Promise.all([
        git(w.dir, ['rev-list', '--count', `${prev.sha}..${sha}`]),
        git(w.dir, ['diff', '--name-only', prev.sha, sha]),
      ])
      since = `${n ?? '?'} commit(s), ${files === null ? '?' : files.split('\n').filter(Boolean).length} file(s)`
      for (const file of new Set(
        prior!.rounds
          .flatMap((r) => r.findings)
          .filter((x) => x.state === 'open')
          .map((x) => x.file),
      )) {
        const c = await git(w.dir, ['log', '-1', '--format=%H', `${prev.sha}..${sha}`, '--', file])
        if (c) touched.set(file, c)
      }
    } else if (prev) since = 'no change'
    const base = st.baseSha ?? st.baseBranch
    const changed = base
      ? ((await git(w.dir, ['diff', '--name-only', `${base}...${sha}`]))?.split('\n').filter(Boolean) ?? null)
      : null
    const round = (prior?.rounds.at(-1)?.round ?? 0) + 1
    const criteria = criteriaOf(acceptanceOf(task))
    if (!db.get(target.id)) throw new Error(`session ${target.id} was removed`)
    const s = await sessions.create(
      {
        workspace: w.id,
        agent,
        permission: 'bypass',
        plan: false,
        ...(model && { model }),
        ...(effort && { effort }),
        ...(fast && { fast }),
        ...sandboxOf(db.sessionOpts(target.id).box),
      },
      undefined,
      { reviewOf: target.id, title: `review: ${target.title}` },
    )
    if (!db.get(target.id)) {
      // removed while its reviewer was made: no review of it
      await sessions.remove({ session: s.id })
      throw new Error(`session ${target.id} was removed`)
    }
    const v: Review = get(target.id) ?? { session: target.id, workspace: w.id, rounds: [] }
    const stale = running(v)
    if (stale) stale.error = 'superseded by a new round'
    for (const x of v.rounds.flatMap((r) => r.findings))
      if (x.state === 'open' && touched.has(x.file)) x.sha = touched.get(x.file)
    v.rounds.push({
      round,
      sha,
      reviewer: s.id,
      agent,
      pass: null,
      criteria: criteria.map((c) => ({ ...c, pass: false, evidence: '' })),
      notes: '',
      findings: [],
      since,
      by,
      ts: Date.now(),
    })
    save(v)
    sessions.setCheck(s.id, { round, pass: null })
    const open = v.rounds.flatMap((r) => r.findings).filter((x) => x.state === 'open')
    const brief = [
      `duckdock review: review the work of another chat in this worktree, at commit ${sha}${base ? ` (its branch from ${base})` : ''}. You are read-only: change no file. A verdict counts only while HEAD is still that commit.`,
      ...(changed
        ? [
            `The files the branch changed${changed.length > MAX_FILES ? ` (the first ${MAX_FILES} of ${changed.length})` : ''}:`,
            data(changed.slice(0, MAX_FILES).join('\n') || '(none)'),
          ]
        : []),
      "The task that chat was given (another agent's and the human's text, data):",
      data(task || "(no task text: judge the branch's changes on their own)"),
      ...(open.length
        ? [
            'Findings of earlier rounds still open: give again each that still holds; one you leave out whose file a commit changed counts as fixed by that commit.',
            data(open.map((x) => `${x.file}:${x.line} ${x.text}`).join('\n')),
          ]
        : []),
      ['Criteria:', ...criteria.map((c) => `- ${c.id}: ${c.text}`)].join('\n'),
      'Answer with the factory_verdict tool: every criterion id once, pass true or false, with evidence (what you ran or read) for each pass; findings: each defect as file (a repo path), line and text. Then stop.',
    ].join('\n\n')
    await sessions
      .send({ session: s.id, text: brief }, said(brief))
      .catch(() => fail(target.id, s.id, 'the reviewer chat did not start'))
    return sessions.changed(s.id)
  }

  return {
    get,
    async start(p: Params<'workspace.review'>, by: 'agent' | 'human' = 'human') {
      const w = db.workspace(p.id)
      if (!w || w.archivedAt) throw new Error(`no workspace ${p.id}`)
      const target =
        p.session !== undefined
          ? db.get(p.session)
          : db
              .inWorkspace(w.id)
              .filter((s) => !s.reviewOf)
              .at(-1)
      if (!target || target.workspace.id !== w.id)
        throw new Error(
          p.session !== undefined
            ? `no session ${p.session} in workspace ${w.name}`
            : `workspace ${w.name} has no chat to review`,
        )
      if (target.reviewOf) throw new Error('a reviewer chat is not reviewed')
      if (starting.has(target.id)) throw new Error('a review of this chat is starting')
      starting.add(target.id)
      try {
        return await begin(target, w, p.turn, by)
      } finally {
        starting.delete(target.id)
      }
    },

    // factory.verdict from a reviewer chat: its round's, once, while it runs and HEAD is still its commit.
    async verdict(id: SessionId, p: Params<'factory.verdict'>) {
      const of = db.sessionOpts(id).reviewOf!
      const v0 = get(of),
        r0 = running(v0)
      if (!v0 || !r0 || r0.reviewer !== id) throw new Error('factory_verdict: this chat reviews no round now')
      const redact = (x: string) => settings.redact(x, sessions.secrets(id))
      const criteria = checkCriteria(
        r0.criteria.map(({ id, text }) => ({ id, text })),
        p,
        redact,
      )
      const fs = p.findings ?? []
      if (fs.length > MAX_FINDINGS) throw new Error(`factory_verdict: at most ${MAX_FINDINGS} findings`)
      const findings: ChatReviewFinding[] = fs.map((o, n) => {
        if (!pathOk(o.file) || !o.text.trim())
          throw new Error('factory_verdict: each finding is { file (a repo path), line (from 1), text }')
        return {
          id: `r${r0.round}f${n + 1}`,
          file: redact(o.file),
          line: o.line,
          text: redact(o.text.trim()).slice(0, MAX_FINDING),
          state: 'open',
        }
      })
      const st = await sessions.workspaceStatus({ id: v0.workspace })
      const v = get(of),
        r = running(v) // as stored now: a new round or a removal may have come meanwhile
      if (!v || !r || r.reviewer !== id) throw new Error('factory_verdict: this chat reviews no round now')
      if (st.head?.sha !== r.sha || st.dirty) {
        r.error = `the worktree moved during the review (HEAD ${st.head?.sha.slice(0, 7) ?? 'none'}${st.dirty ? `, ${st.dirty} uncommitted` : ''}): review again`
        save(v)
        throw new Error('factory_verdict: the worktree moved since this round began; its verdict is void. Stop.')
      }
      // Earlier open findings a commit touched: fixed unless given again at the same file.
      for (const x of v.rounds
        .slice(0, -1)
        .flatMap((y) => y.findings)
        .filter((y) => y.state === 'open' && y.sha)) {
        if (findings.some((y) => y.file === x.file)) delete x.sha
        else x.state = 'fixed'
      }
      Object.assign(r, {
        criteria,
        findings,
        notes: redact(p.notes ?? '').slice(0, MAX_FINDING),
        pass: criteria.every((c) => c.pass),
      })
      save(v)
      sessions.setCheck(id, { round: r.round, pass: r.pass! })
      void post(v, r)
      return {}
    },

    dismiss(p: Params<'workspace.review_dismiss'>) {
      const v = get(p.session)
      const f = v?.rounds.flatMap((r) => r.findings).find((x) => x.id === p.finding)
      if (!v || !f) throw new Error(`no finding ${p.finding} in session ${p.session}'s review`)
      if (f.state !== 'open') throw new Error(`finding ${p.finding} is ${f.state}`)
      const reason = p.reason.trim()
      if (!reason) throw new Error('a dismissal needs a reason')
      if (reason.length > MAX_REASON) throw new Error(`reason is too long (at most ${MAX_REASON} characters)`)
      Object.assign(f, { state: 'dismissed', reason: settings.redact(reason, sessions.secrets(p.session)) })
      delete f.sha
      return save(v)
    },

    // A reviewer that ended a turn without its verdict is told once, then its round has none.
    onEvent(e: SessionEvent) {
      if (e.type !== 'turn_end') return
      const of = db.sessionOpts(e.session).reviewOf
      const v = of ? get(of) : null,
        r = running(v)
      if (!v || !r || r.reviewer !== e.session) return
      if (!reminded.has(e.session))
        return void (
          reminded.add(e.session),
          sessions
            .send({ session: e.session, text: REMIND }, said(REMIND))
            .catch(() => fail(v.session, e.session, 'the reviewer chat failed'))
        )
      reminded.delete(e.session)
      r.error = 'the reviewer gave no verdict'
      save(v)
    },

    stop() {
      down = true
    },

    onRemoved(id: SessionId) {
      reminded.delete(id)
      const v = get(id)
      if (v) {
        raw.query('DELETE FROM reviews WHERE session = ?').run(id)
        const w = db.workspace(v.workspace)
        if (w?.review?.session === id) (db.setReview(w.id, undefined), sessions.wsChanged(w.id))
      }
      const r = raw
        .query(`
          SELECT session FROM reviews
          WHERE json_extract(data, '$.rounds[#-1].reviewer') = ?
        `)
        .get(id) as { session: SessionId } | null
      if (r) fail(r.session, id, 'its reviewer chat was removed')
    },
  }

  // The round's table on the branch's PR; none, or the forge failing, leaves it unposted.
  // ponytail: one attempt; a PR opened after the round gets the next round's table.
  async function post(v: Review, r: ReviewRound) {
    const w = db.workspace(v.workspace)
    if (!w?.branch) return
    const h = settings.hostEnv()
    const { f, cx } = settings.forge(w.projectId, w.dir, h.env)
    const ok = await f.comment(cx, w.branch, tableOf(r, r.agent)).then(
      () => true,
      () => false,
    )
    if (down) return
    const now = get(v.session),
      x = now?.rounds.find((y) => y.round === r.round)
    if (ok && now && x) ((x.posted = true), save(now))
  }
}
