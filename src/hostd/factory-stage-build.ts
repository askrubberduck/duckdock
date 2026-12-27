import { builtIn } from '../agents.ts'
import {
  because,
  midTurn,
  settled,
  type AgentConfig,
  type AgentKind,
  type FactoryWhy,
  type Session,
  type Params,
  type Result,
  builderModels,
  noBuilder,
  linePick,
  spawnPick,
  type Place,
  type SessionId,
  type ProjectId,
  titleOf,
  placeOf,
  isLive,
  isJudging,
  hasPr,
  isOwn,
  prNumber,
  walkOf,
} from '../protocol.ts'
import { lessonIds } from './factory-lessons.ts'
import { lineFacts, overOf, retryLeft } from './factory-policy-line.ts'
import { defectOf, failedSame, goneOf } from './factory-policy-verdict.ts'
import { isDoc, type FactoryConfig, FP } from './factory-policy.ts'
import { amendNote, createPrompt } from './factory-prompt.ts'
import { authorOf, judgeOf } from './factory-steps.ts'
import {
  alreadyOf,
  chainOf,
  askingOf,
  disputeOf,
  dueAdd,
  dueOf,
  said,
  whyOf,
  type By,
  type ChatRole,
  type Due,
  type ItemPatch,
  type ItemRow,
} from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'
import { gitLimits, gitRun } from './git.ts'
import { runFile } from './proc.ts'

// The build stage: a run's start (its worktree, its builder chat), its builder's
// turns judged (judgeNow: the brief, a claim, a rework), the wait for its provider (resume), and the builder's own
// tools (factory_result, factory_already).
export function createBuild(cx: Deps, mods: () => Ctx) {
  const {
    apply,
    current,
    bindings,
    chat,
    config,
    db,
    gone,
    halted,
    log,
    logHere,
    advance,
    leads,
    transition,
    must,
    hold,
    judge,
    raw,
    resultOf,
    sessions,
    stepsIn,
    patch,
    settings,
    store,
  } = cx
  const { blocksOf } = createPrompt(cx, mods)
  // A new builder chat's: the router's best for the kind (why: its log note; one with FACTORY_ROUTE.minN finished runs)
  // when it is one of the class's row's models and in the human's bounds; else the row's pick (linePick).
  const builderOf = (
    r: Pick<ItemRow, 'project' | 'kind' | 'class'>,
    c: FactoryConfig,
    out?: ReadonlySet<AgentKind>,
  ): (AgentConfig & { why?: string }) | null => {
    const bounds = settings.spawnOf(r.project),
      row = builderModels(c, r.class)
    const b = mods()
      .routeOf(r.project)
      .kinds.find((x) => x.kind === r.kind)?.best
    const fit =
      b
      && row
      && (!row.length || row.some((e) => e.agent === b.agent && (e.model ?? null) === (b.model ?? null)))
      && spawnPick(bounds, { agent: b.agent, ...(b.model && { model: b.model }) })
    if (b && fit)
      return {
        ...fit,
        why: `model by route: ${b.agent} ${b.model ?? 'default'} (${b.k}/${b.n}, ${Math.round(b.lo * 100)}–${Math.round(b.hi * 100)}%)`,
      }
    return linePick(c, r.class, { bounds, on: (a) => settings.agentOn(a), ...(out && { out }) })
  }
  // One model in one form: the latest form a builder that asked for it so (agent and model) reported, else as asked.
  const reportedOf = (project: ProjectId, agent: string, asked: string | null) =>
    store.reportedModel(project, agent, asked) ?? asked
  // The item's builder by a stage's rule (authorOf): picked, what a new builder chat takes; wrote, who wrote its work;
  // neither known, the line's pick (builderOf).
  // Its worktree, then its chat; each saved as made, so a restart between them makes neither twice.
  // A run keeps its builder (the human's pick at enqueue, or the first chat's): a new chat (the last one failed or
  // gone) is made as the first was, its model as resolved (the chat's, else the agent CLI's default), its effort the
  // last chat's and its fast too (was; ponytail: a chat gone from the db takes none, a builder_effort column if that
  // matters).
  const author = (
    r: ItemRow,
    rule: 'picked' | 'wrote',
    c: FactoryConfig,
    out?: ReadonlySet<AgentKind>,
  ): (AgentConfig & { why?: string }) | null =>
    authorOf(r, rule, rule === 'wrote' ? chat(r) : null) ?? builderOf(r, c, out)
  const start = (r: ItemRow) =>
    mods().serial(r, async () => {
      const c = config(r.project)
      if (!c || halted(r.project) || (placeOf(r) === 'queued' && !cx.lineOf(r.project).line)) return
      const outs = await mods().outsOf(c, r.project),
        b = author(r, 'picked', c, outs)
      if (!b) return hold(r, noBuilder(c, r.class)) // linePick's null
      const a = b.agent
      if (!settings.agentOn(a)) return hold(r, because('agentOff', { agent: a })) // the human turns it on, then resolves the item
      if (await mods().outFor(a, r.project)) return // its provider out: it starts once back
      if (placeOf(r) === 'queued') {
        // Started once a run: back from a park, its ticket already is (and Jira may have no transition to it).
        const again = store.startedRun(r)
        if (!again && !FP.test(r.key) && !(await mods().fresh(r))) return // its retries and resumes keep the text it read
        // Its line as it is now, its run's from here on. Moved (the human's stop, a hold), or the settings broken
        // meanwhile: not now, no ticket move, no chat.
        const now = current(r)
        if (!now || (!now.line && !cx.lineOf(r.project).line)) return
        transition(
          r,
          store.wasBuilt(r) ? 'build' : walkOf(lineFacts(r, c), null, stepsIn(r))[0]!.id, // a project's step before the build: once
          whyOf(r.why)?.code === 'interrupted' ? because('interrupted', {}) : null,
        )
        store.rejudge(r) // back from the human: its chat judged again as it stands
        if (!again) mods().ticket(r, 'started')
      }
      const over = overOf(must(r.project, r.key), c) // before its prompt goes
      if (over) return hold(r, over)
      const was = chat(r)
      if (bindings.of(r, 'builder')?.session && (!was || was.status === 'error')) bindings.unbind(r) // failed or gone: a new chat, in the same worktree
      // Moved (the human's stop) during an await below: what was made is kept, and nothing more is done.
      // Its worktree's dir deleted by hand: put back on its branch, else (the branch gone too) a fresh workspace, on
      // its open PR's branch if it has one.
      // A failed revive throws (parked as any start's error): only a gone branch drops the workspace.
      if (r.workspace && !(await sessions.workspaceRevive(r.workspace))) {
        const s = chat(r)
        if (s) await sessions.interrupt({ session: s.id }).catch(() => {}) // its chat stays where it was
        patch(r, { workspace: null })
        bindings.unbind(r)
        if (!current(r)) return
      }
      const label = titleOf(r.prompt).replace(new RegExp(`^${r.key}:\\s*`), '') // the prompt's first line: KEY: title (tickets.ts draftOf)
      if (!r.workspace) {
        const pr = await openPr(r)
        if (!current(r)) return
        const w = await sessions.workspaceCreate({
          project: r.project,
          mode: 'worktree',
          ...(pr && { pr }),
          ...(r.ticket_tracker && { ticket: { key: r.key, tracker: r.ticket_tracker } }),
          name: r.key.toLowerCase() + (r.run > 1 ? `-${r.run}` : ''),
          ...(label && { label }),
        }) // a run's own branch: an earlier run's may live on
        if (pr && db.inWorkspace(w.id).length) throw new Error(`the PR's branch is open in workspace ${w.name}`) // the human's
        patch(r, { workspace: w.id, ...(!pr && { sha: null }) }) // a fresh branch has none of the work
        if (!current(r)) return
      }
      await toHead(r)
      if (!current(r)) return
      if (isOwn(placeOf(r))) return mods().step(r)
      if (!bindings.of(r, 'builder')?.session) {
        const { effort, fast } = r.builder_agent ? (was ?? {}) : b
        const s = await bindings.make(
          r.workspace!,
          { ...b, effort, fast },
          { factoryKey: r.key, title: label ? `${r.key} ${label}` : r.key },
        )
        const asked = s.model ?? null
        bindings.bind(r, 'builder', 0, s.id)
        patch(r, {
          builder_agent: builtIn(s.agent),
          builder_asked: asked,
          builder_model: r.builder_model ?? reportedOf(r.project, s.agent, asked),
        })
        if (b.why) logHere(r, b.why)
        if (!current(r)) return
      }
      await judgeNow(r) // a new chat, back from a park, or a restart: its chat is idle with whatever it left
    })
  // The number of the run's PR while it is open: its work is there. A forge that fails throws: a fresh branch would lose it.
  const openPr = async (r: ItemRow) => {
    const url = store.prOf(r),
      dir = db.project(r.project)?.path
    if (!url || !dir) return null
    const h = settings.hostEnv(),
      { f, cx } = mods().forge(r.project, dir, h.env)
    const v = await f.pr(cx, url, 'state').catch((e) => {
      throw new Error(settings.redact(String(e?.message ?? e), h.secrets))
    })
    return v.state === 'open' ? prNumber(url) : null
  }
  // A new builder chat's first message: made as it goes, on the lessons and the likes of then.
  const briefOf = (r: ItemRow) => {
    const b = blocksOf(r),
      moved = chainOf(r).at(-1)!.why
    const before = moved
      ? `duckdock factory: another agent worked on this task on this branch before you; its ${isDoc(r) ? 'document is' : 'commits are'} here. Its review loop did not converge: ${moved}\nFind the cause before you change more; do not repeat its attempts.\n\n---\n`
      : r.sha && store.prOf(r)
        ? `duckdock factory: another agent did this task. Its work is on this branch, and its PR is open: ${store.prOf(r)}\nDo not start over. ${dueOf(r).length ? 'Read the branch, change nothing yet, then stop. The next message says what is left to do.' : 'Compare the branch with the task below and finish what is missing.'}\n\n---\n`
        : ''
    return b.lessons + b.instruction + b.kind + b.why + before + r.prompt + amendNote(r) + b.similar
  }
  // The line told the chat its task: its first message (the human may have spoken to it before).
  const briefed = (id: SessionId) => {
    let e = db.lastEvent(id, 'user')
    while (e && e.origin?.kind !== 'factory') e = db.lastEvent(id, 'user', e.seq)
    return !!e
  }
  // The only sender to a builder: the first message it is owed, once its chat ends its turn or its limit, the line runs
  // and its provider is in. One that the chat refuses (open in its own CLI, say) parks the item. The chat stores it and due loses it in one transaction, so a restart sends it once; another send of it, or a
  // move meanwhile, drops this one; a park keeps due. Its archived workspace is restored first, its branch at the PR's head.
  async function deliver(r: ItemRow, s: Session, [m, ...rest]: Due[]) {
    if (midTurn(s.status) || sessions.limitOf(s.id) || !apply(r) || (await mods().gated(r, s))) return
    if (!(await sessions.workspaceRevive(r.workspace!))) return hold(r, because('workspaceGone', {}))
    if (!current(r)) return
    await toHead(r)
    await sessions.boardFactory({
      ...m!,
      to: s.id,
      ticket: r.key,
      still: () => current(r)?.due === r.due,
      taken: () =>
        patch(r, {
          due: rest.length ? JSON.stringify(rest) : null,
          ...(m!.closes && m!.closes === askingOf(r.asking)?.ts && { asking: null }),
          ...(m!.closes && m!.closes === disputeOf(r)?.ts && { dispute: null }),
        }),
    })
  }
  // With its PR, a worktree behind the item's commit goes to it: the forge took the base into the PR while the worktree was archived
  // or gone. One with commits of its own stays.
  async function toHead(r: ItemRow) {
    const dir = db.workspace(r.workspace!)?.dir
    if (!dir || !r.sha || !store.prOf(r)) return
    const g = cx.gitEnv(),
      within = async (a: string, b: string) => (await gitRun(dir, ['merge-base', '--is-ancestor', a, b], g)).code === 0
    if ((await within(r.sha, 'HEAD')) || !(await within('HEAD', r.sha))) return
    const o = await gitRun(dir, ['merge', '--quiet', '--ff-only', r.sha], g)
    if (o.code !== 0) throw new Error(`git merge: ${o.stderr.trim() || `exit ${o.code}`}`)
  }
  // Back to its builder with m on an outcome of its step: the move and the message as one, then sent. A document sent
  // back is never delivered again unrevised. With its PR open, a builder that is gone is made again (start), and the new
  // one gets m; before a PR, that is the human's.
  async function sendBack(r: ItemRow, outcome: string, why: FactoryWhy, m: Due, f?: ItemPatch, w?: By) {
    const here = !!chat(r)
    if (!here && !hasPr(placeOf(r))) return (patch(r, { doc: null }), gone(r))
    const moved = raw.transaction(() => {
      if (!advance(r, outcome, why, { stall: 0, doc: null, ...f, due: dueAdd(r, m) }, w)) return false
      if (!here) bindings.unbind(r)
      return true
    })()
    if (moved) await (here ? judgeNow(r) : void setTimeout(mods().tick))
  }
  // read: the builder chat's last turn, its worktree and its commits' messages; decide: judgeOf; apply: the claim, the
  // human's hold, or a rework, each with the turn's judged mark (I4).
  async function judgeNow(was: ItemRow): Promise<void> {
    const r = current(was)
    if (!r) return
    const s = chat(r)
    if (!s) return gone(r)
    if (r.wait_until) return // over or not: resume's
    // Its brief first, however late (a stop kept it from going): nothing to judge before it.
    const due = briefed(s.id) ? dueOf(r) : [{ note: 'task' as const, text: briefOf(r) }, ...dueOf(r)]
    if (due.length) return deliver(r, s, due)
    // A queued message runs: its turn_end judges; a question or dispute open: its answer's.
    if (s.status !== 'idle' || r.asking || r.dispute) return
    const turn = db.lastEvent(s.id, 'turn_start')?.seq,
      seq = bindings.lastTurn(s.id), // the turns this judgment judges (I4): its mark commits with its act
      mark = bindings.of(r, 'builder')?.judged ?? 0,
      bg = sessions.bgOf(s.id) // before the awaits: tasks that end meanwhile start a turn not shown yet
    if (seq <= mark && (db.lastEvent(s.id, 'user')?.seq ?? 0) > mark) return // judged, its answer sent: a second trigger
    if (seq <= mark && halted(r.project)) return // judged: what is left of it waits for the halt to end
    const st = await sessions.workspaceStatus({ id: r.workspace! }),
      dir = db.workspace(r.workspace!)?.dir
    // The candidate's commit messages, for the lessons its builder named: read before the claim, stored with it.
    const msgs =
      !isDoc(r) && st.ahead && dir
        ? (
            await runFile(['git', 'log', '--format=%B', `${st.baseSha}..${st.head?.sha}`], {
              cwd: dir,
              timeoutMs: gitLimits.shortMs,
            })
          ).stdout
        : ''
    const diff = await mods().diffAt(r, st, st.head?.sha) // what its line's when reads
    // Removed or parked meanwhile; or its chat went on (a turn, a question, an outage's wait): that is judged instead.
    const now = chat(r),
      at = current(r)
    if (!now || !at || now.status !== 'idle' || at.wait_until || at.asking || at.dispute) return // idle: no question pends
    if (db.lastEvent(now.id, 'turn_start')?.seq !== turn) return judgeNow(r) // a whole turn ran: st is not its
    const c = config(r.project)
    if (!c) return void hold(r, because('noSettings', {}))
    const defect = defectOf(at, st)
    // Background tasks ran (tests, say): their end starts a turn, and that turn's end judges; the tick judges
    // when none comes (owed). A candidate goes on.
    // ponytail: a task that never ends (a dev server) and no commits keep the item working until the human acts.
    const judged = seq <= mark, // seq judged already: a claim cut short
      once = (f: () => boolean) => (judged ? f() : judge(r, seq, f)),
      act = judgeOf({
        defect,
        bg: defect !== null && !!(bg || sessions.bgOf(now.id)),
        retryLeft: retryLeft(r) && !judged, // a claim cut short, its tree changed since: the human's
        halted: halted(r.project),
      })
    if (act === 'waitBg') return
    if (act === 'claim') {
      if (!diff) return void hold(r, because('unlisted', {}))
      // A rework of a parked item that changed nothing: no review judges the same commit by the same criteria again.
      const same =
        !isDoc(at) && st.ahead && store.sentBack(at)
          ? failedSame(store.verdictsAfter(at, at.round - 1), st.head?.sha ?? null, goneOf(at))
          : null
      if (same)
        return void once(() => transition(r, 'hold', because('sameWork', { sha: st.head!.sha!, ids: same.join(', ') })))
      patch(r, diff)
      // The candidate: what held and revert are traced back to; lessons: those its builder named, in the candidate's
      // commits, a document's in its last message (or the document).
      // done already (factory_already, no commits): the base is the candidate; commits made it a usual one
      const already = !isDoc(at) && !st.ahead ? alreadyOf(at) : null
      const why = already
        ? because('already', { ref: already.ref })
        : isDoc(at) || !st.head?.sha
          ? null
          : because('candidate', { sha: st.head.sha })
      const outcome = already ? 'already' : 'pass',
        f = {
          sha: st.head?.sha ?? null,
          criteria: null, // its round opens there (openRound)
          check_out: null,
          ...(at.already && !already && { already: null }),
          lessons: JSON.stringify(
            lessonIds(
              isDoc(at) ? `${db.lastEvent(now.id, 'assistant_text')?.text ?? ''}\n${resultOf(at) ?? ''}` : msgs,
            ),
          ),
        }
      // No step judges it: it goes from its build to its PR, or a document to the human. Cut short (a restart, a halt), the turn is judged but the
      // item still builds: the tick judges it again (owed).
      const direct = !isJudging(leads(r, outcome))
      const claim = () =>
        direct ? (patch(r, f), judged || log(r, 'build', 'build', why), true) : advance(r, outcome, why, f)
      const text = db.lastEvent(now.id, 'assistant_text')?.text ?? '',
        model = db.lastEvent(now.id, 'turn_end')?.model ?? null
      const told = () => claim() && (store.talk(r, 'done', { text, agent: builtIn(now.agent), model }), true)
      if (!once(judged ? claim : told)) return
      if (!direct) return mods().step(r)
      return (await mods().unreviewed(r, c, false)) ? mods().onward(r) : undefined
    }
    const rework = `duckdock factory: not done yet: ${defect}. ${isDoc(at) ? 'Hand in your document with the factory_result tool' : 'Commit your work on this branch, leave the tree clean'}, then stop.`
    if (act === 'hold') return void once(() => transition(r, 'hold', because('defect', { text: defect! })))
    if ((await mods().gated(r, s)) || !current(r)) return // no attempt spent while its provider is out
    const retry = because('retry', { text: defect! })
    const f = { attempts: r.attempts + 1, ...said(retry), due: dueAdd(at, { note: 'rework', text: rework }) }
    if (!judge(r, seq, () => (patch(r, f), logHere(r, retry), true))) return
    return judgeNow(r)
  }
  // Its waiting builder told to carry on, once the wait is over, its provider back and its chat idle or failed (a send
  // to a failed chat starts its agent again); a turn still running ends and is judged as usual.
  const resume = (was: ItemRow) =>
    mods().serial(was, async () => {
      const s = chat(was)
      if (!s) return gone(was)
      if (!settled(s.status) || placeOf(was) !== 'build' || halted(was.project)) return
      if (sessions.limitOf(s.id)) return mods().pastLimit(was, s)
      const o = await mods().outFor(s.agent, was.project, s.id),
        r = current(was)
      if (!r) return
      if (o) return void patch(r, { wait_until: Math.max(o.until, Date.now() + 60_000) }) // not again each tick
      // Its own turn failed (outage's reason): told to carry on; one held before a send: judged as it would have been.
      const why = whyOf(r.why),
        out = why?.code === 'outage' ? why.args.err : undefined
      const on = `duckdock factory: the provider was out (${out}). Carry on with the task.`
      patch(r, {
        wait_until: null,
        ...(out !== undefined && { ...said(null), due: r.due ?? dueAdd(r, { note: 'notice', text: on }) }),
      })
      await judgeNow(r)
    })
  // The item whose chat (role) it is now (bindings.bindingOf), at a place where f holds.
  const boundIn = (id: SessionId, role: ChatRole, f: (p: Place) => boolean) => {
    const at = bindings.bindingOf(id)
    return at?.b.role === role && at.r && f(placeOf(at.r)) ? at.r : null
  }
  // The working item whose builder the chat is.
  const bySession = (id: SessionId) => boundIn(id, 'builder', (p) => p === 'build')
  // The item whose builder the chat is, at any live place (isLive): a line chat's tracker writes and proposals.
  const byChat = (id: SessionId) => boundIn(id, 'builder', isLive)
  return {
    api: {
      documents: (session: SessionId) => ((r) => !!r && isDoc(r))(bySession(session)), // a builder whose result is a document: its MCP server lists factory_result
      // A document kind's builder hands in its result: only a working item's own chat. The text is untrusted: stored to
      // be judged and read, never run. The latest one of the stint is what its turn's end judges.
      result(p: Params<'factory.result'>): Result<'factory.result'> {
        const id = sessions.caller(p.token),
          r = bySession(id)
        if (!r) throw new Error('factory_result: this chat builds no item now')
        if (!isDoc(r)) throw new Error(`factory_result: ${r.key} is a code task: commit your work instead`)
        const text = settings.redact(p.text, sessions.secrets(id)) // as the chat's events are: it is shown and sent out
        raw.transaction(() =>
          patch(r, {
            doc: store.putResult(r, text),
          }),
        )()
        return {}
      },
      // A code builder's claim that the base does its task already (no commits): its turn's end claims the base, a
      // reviewer checks it. ref and evidence are untrusted: stored redacted, shown and sent to the reviewer as data.
      already(p: Params<'factory.already'>): Result<'factory.already'> {
        const id = sessions.caller(p.token),
          r = bySession(id)
        if (!r) throw new Error('factory_already: this chat builds no item now')
        if (isDoc(r))
          throw new Error(`factory_already: ${r.key} is a document task: hand in its result with factory_result`)
        const red = (x: string) => settings.redact(x, sessions.secrets(id))
        patch(r, {
          already: JSON.stringify({ ref: red(p.ref.replace(/\s+/g, ' ').trim()), evidence: red(p.evidence) }),
        }) // ref: one line, it goes into the why
        return {}
      },
    },
    blocksOf,
    builderOf,
    author,
    reportedOf,
    start,
    judgeNow,
    sendBack,
    resume,
    byChat,
    bySession,
  }
}
