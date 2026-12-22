import {
  because,
  settled,
  type AgentConfig,
  type AgentKind,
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
  isOwn,
} from '../protocol.ts'
import { lessonIds } from './factory-lessons.ts'
import { overOf, retryLeft } from './factory-policy-rules.ts'
import { defectOf, failedSame, goneOf } from './factory-policy-verdict.ts'
import { isDoc, type FactoryConfig, FP } from './factory-policy.ts'
import { amendNote, createPrompt } from './factory-prompt.ts'
import { authorOf, judgeOf } from './factory-steps.ts'
import { alreadyOf, chainOf, said, whyOf, type ChatRole, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'
import { gitLimits } from './git.ts'
import { runFile } from './proc.ts'

// The build stage: a run's start (its worktree, its builder chat, a plan or a race at its first start), its builder's
// turns judged (judgeNow: the brief, a claim, a rework), the wait for its provider (resume), and the builder's own
// tools (factory_result, factory_already).
export function createBuild(cx: Deps, mods: () => Ctx) {
  const {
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
    walks,
    must,
    hold,
    judge,
    raw,
    resultOf,
    send,
    sessions,
    patch,
    settings,
    store,
  } = cx
  const { blocksOf, planBlock, promptVer } = createPrompt(cx, mods)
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
        if (placeOf(must(r.project, r.key)) !== 'queued') return // moved meanwhile (a hub's release refused busy is the guard; this, the belt)
        const built = store.movedSince(r, (p) => p === 'build', 0),
          p = !walks(r, 'plan') || r.plan || built ? null : await mods().planPick(r, c) // planned once a run, before it builds
        // Its rules and its line as they are now, its run's from here on. Moved, or the settings broken meanwhile: not now.
        const now = must(r.project, r.key)
        if (now.ver !== r.ver || (!now.line && !cx.lineOf(r.project).line)) return
        if (!again && !now.line) {
          mods().startRules(Object.assign(r, now))
          if (r.class !== now.class) return void setTimeout(mods().tick) // the picks above were for another class
        }
        if (p && 'why' in p) logHere(r, `no plan: ${p.why}`)
        // moved during the awaits (the human's stop, a hold): no ticket move, no twin, no chat
        if (
          !transition(
            r,
            p && 'pick' in p ? 'plan' : built ? 'build' : leads(r, 'pass', 'plan'), // a project's step before the build: once
            whyOf(r.why)?.code === 'interrupted' ? because('interrupted', {}) : null,
          )
        )
          return
        store.setChats(r, 'planner', { sent: 0, turns: 0 }) // a plan again (back from the human): its counts from none
        store.setChats(r, 'builder', { judged: 0 }) // back from the human: its chat judged again as it stands
        if (!again) mods().ticket(r, 'started')
        if (!again && !r.race && placeOf(r) === 'build') mods().race(r, c, b, outs) // one with a step before its build never races
      }
      const over = overOf(must(r.project, r.key), c) // before its prompt goes
      if (over) return hold(r, over)
      const was = chat(r)
      if (bindings.of(r, 'builder')?.session && (!was || was.status === 'error')) bindings.unbind(r, 'builder') // failed or gone: a new chat, in the same worktree
      // Stopped (the human's stop) during an await: what was made is kept, and nothing more is done.
      const place = placeOf(r),
        on = () => placeOf(must(r.project, r.key)) === place
      // Its worktree's dir deleted by hand: put back on its branch, else (the branch gone too) a fresh workspace.
      // A failed revive throws (parked as any start's error): only a gone branch drops the workspace.
      if (r.workspace && !(await sessions.workspaceRevive(r.workspace))) {
        const s = chat(r)
        if (s) await sessions.interrupt({ session: s.id }).catch(() => {}) // its chat stays where it was
        patch(r, { workspace: null })
        bindings.unbind(r, 'builder')
        if (!on()) return
      }
      const label = titleOf(r.prompt).replace(new RegExp(`^${r.race ?? r.key}:\\s*`), '') // the prompt's first line: KEY: title (tickets.ts draftOf)
      if (!r.workspace) {
        const w = await sessions.workspaceCreate({
          project: r.project,
          mode: 'worktree',
          ...(r.ticket_tracker && { ticket: { key: r.race ?? r.key, tracker: r.ticket_tracker } }), // a twin's: its item's ticket
          name: r.key.toLowerCase() + (r.run > 1 ? `-${r.run}` : ''),
          ...(label && { label }),
        }) // a run's own branch: an earlier run's may live on
        patch(r, { workspace: w.id })
        if (!on()) return
      }
      if (place === 'plan') return mods().plan(r, c) // the worktree its builder takes over
      if (isOwn(place)) return mods().step(r)
      if (!bindings.of(r, 'builder')?.session) {
        const { effort, fast } = r.builder_agent ? (was ?? {}) : b
        const s = await bindings.make(
          r.workspace!,
          { ...b, effort, fast },
          { factoryKey: r.race ?? r.key, title: label ? `${r.key} ${label}` : r.key },
        )
        const asked = s.model ?? null
        bindings.bind(r, 'builder', 0, s.id)
        patch(r, {
          builder_agent: s.agent,
          builder_asked: asked,
          builder_model: r.builder_model ?? reportedOf(r.project, s.agent, asked),
        })
        if (b.why) logHere(r, b.why)
        if (!on()) return
      }
      await judgeNow(r) // a new chat, back from a park, or a restart: its chat is idle with whatever it left
    })
  // read: the builder chat's last turn, its worktree and its commits' messages; decide: judgeOf; apply: the claim, the
  // human's hold, or a rework, each with the turn's judged mark (I4).
  async function judgeNow(r: ItemRow): Promise<void> {
    const s = chat(r)
    if (!s) return gone(r)
    // A queued message runs: its turn_end judges; a wait, over or not: resume's; a question or dispute open: its answer's.
    if (s.status !== 'idle' || r.wait_until || must(r.project, r.key).asking || must(r.project, r.key).dispute) return
    // Its prompt not sent yet (a new chat; one kept from a stop or a restart before it went): nothing to judge.
    if (!db.lastEvent(s.id, 'user')) {
      if (halted(r.project) || (await mods().gated(r, s))) return
      const b = blocksOf(r),
        moved = chainOf(must(r.project, r.key)).at(-1)!.why
      patch(r, { prompt_ver: promptVer(b) })
      const before = moved
        ? `duckdock factory: another agent worked on this task on this branch before you; its ${isDoc(r) ? 'document is' : 'commits are'} here. Its review loop did not converge: ${moved}\nFind the cause before you change more; do not repeat its attempts.\n\n---\n`
        : ''
      return void (await send(
        r,
        s.id,
        b.lessons
          + b.instruction
          + b.kind
          + b.why
          + planBlock(must(r.project, r.key))
          + before
          + r.prompt
          + amendNote(must(r.project, r.key))
          + b.similar,
        'task',
      ))
    }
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
      at = must(r.project, r.key)
    if (!now || placeOf(at) !== 'build' || now.status !== 'idle' || at.wait_until || at.asking || at.dispute) return // idle: no question pends
    if (db.lastEvent(now.id, 'turn_start')?.seq !== turn) return judgeNow(r) // a whole turn ran: st is not its
    const c = config(r.project)
    if (!c) return void hold(r, because('noSettings', {}))
    const defect = defectOf(at, st)
    // Background tasks ran (tests, say): their end starts a turn, and that turn's end judges; Session.bg's drop to 0
    // judges one that never comes (onSession). A candidate goes on.
    // ponytail: a task that never ends (a dev server) and no commits keep the item working until the human acts.
    const judged = seq <= mark, // seq judged already: a retry whose message never went, the tree since done by hand
      act = judgeOf({
        defect,
        bg: defect !== null && !!(bg || sessions.bgOf(now.id)),
        judged,
        retryLeft: retryLeft(r),
        halted: halted(r.project),
      })
    if (act === 'waitBg') return void mods().waitBg(now.id)
    if (act === 'claim') {
      if (!diff) return void hold(r, because('unlisted', {}))
      // The human's rework that changed nothing: no review judges the same commit by the same criteria again.
      const same =
        !isDoc(at) && st.ahead && store.sentBack(at)
          ? failedSame(store.verdictsAfter(at, at.round - 1), st.head?.sha ?? null, goneOf(at))
          : null
      if (same) {
        const parked = () => {
          const ver = must(r.project, r.key).ver
          hold(r, because('sameWork', { sha: st.head!.sha!, ids: same.join(', ') }))
          return must(r.project, r.key).ver !== ver
        }
        return void (judged ? parked() : judge(r, seq, parked))
      }
      patch(r, diff)
      mods().raise(r)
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
      // No step judges it: it goes from its build to its PR, or a document to its acceptor. Cut short (a restart, a halt), the turn is judged but the
      // item still builds: the tick judges it again (owed).
      const direct = !isJudging(leads(r, outcome))
      const claim = () =>
        direct
          ? at.ver === r.ver && (patch(r, f), judged || log(r, 'build', 'build', why), true)
          : advance(r, outcome, why, f)
      const text = db.lastEvent(now.id, 'assistant_text')?.text ?? '',
        model = db.lastEvent(now.id, 'turn_end')?.model ?? null
      const told = () => claim() && (store.talk(r, 'done', { text, agent: now.agent, model }), true)
      if (!(judged ? claim() : judge(r, seq, told))) return
      if (!direct) return mods().step(r)
      return (await mods().unreviewed(r, c, false)) ? mods().onward(r) : undefined
    }
    if (act === 'none') return
    const rework = `duckdock factory: not done yet: ${defect}. ${isDoc(at) ? 'Hand in your document with the factory_result tool' : 'Commit your work on this branch, leave the tree clean'}, then stop.`
    if (act === 'hold')
      return void judge(r, seq, () => {
        const ver = must(r.project, r.key).ver // as stored: a stale r's hold moves nothing
        hold(r, because('defect', { text: defect! }))
        return must(r.project, r.key).ver !== ver // a hold that moved nothing marks nothing
      })
    if (await mods().gated(r, s)) return
    // Its retry judged, the message never went (hostd stopped between): it goes once the line runs and the provider is
    // in, the retry not counted again.
    if (act === 'resend') return void (await send(r, s.id, rework, 'rework'))
    const retry = because('retry', { text: defect! })
    if (!judge(r, seq, () => (patch(r, { attempts: r.attempts + 1, ...said(retry) }), true))) return
    logHere(r, retry)
    await send(r, s.id, rework, 'rework')
  }
  // Its waiting builder told to carry on, once the wait is over, its provider back and its chat idle or failed (a send
  // to a failed chat starts its agent again); a turn still running ends and is judged as usual.
  const resume = (r: ItemRow) =>
    mods().serial(r, async () => {
      const s = chat(r)
      if (!s) return gone(r)
      if (
        !settled(s.status)
        || sessions.limitOf(s.id)
        || placeOf(must(r.project, r.key)) !== 'build'
        || halted(r.project)
      )
        return
      const o = await mods().outFor(s.agent, r.project, s.id)
      if (o) return void patch(r, { wait_until: Math.max(o.until, Date.now() + 60_000) }) // not again each tick
      // Its own turn failed (outage's reason): told to carry on; one held before a send: judged as it would have been.
      const why = whyOf(r.why),
        out = why?.code === 'outage' ? why.args.err : undefined
      patch(r, { wait_until: null, ...(out !== undefined && said(null)) })
      if (out === undefined) return judgeNow(r)
      await send(r, s.id, `duckdock factory: the provider was out (${out}). Carry on with the task.`, 'notice')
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
    resume,
    byChat,
    bySession,
  }
}
