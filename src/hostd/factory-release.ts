import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ttlCache } from '../cache.ts'
import type { ForgeLanded, ForgePr } from '../forges.ts'
import {
  because,
  HostError,
  canMove,
  whyText,
  type FactoryRelease,
  type FactoryVerdict,
  type FactoryWhy,
  type Params,
  type FactoryReview,
  type ProjectId,
  prNumber,
  FORGES,
  forgeInfo,
  placeOf,
  notStarted,
  hasPr,
  isOwn,
  isStep,
  hasWindow,
  isJudging,
  type Place,
  isOffLine,
} from '../protocol.ts'
import { blockerCleared, type Ticket } from '../tickets.ts'
import type { Effects } from './factory-acts.ts'
import { COMMENT_MAX } from './factory-gate.ts'
import {
  blockerWhy,
  mergeHead,
  descOf,
  fastLines,
  heldOf,
  heldUntil,
  releaseHeldOf,
  releaseNext,
  statusText,
  unready,
  isDoc,
  raiseOf,
  landedOutside,
  DEAD_BLOCKER,
  FP,
  tableOf,
} from './factory-policy.ts'
import { keysOf, said, wentAt, whyOf, type By, type ItemRow, type RunRow, type TicketRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'
import { GIT_SHA, git, gitLimits, tryGit, worktreeDetach } from './git.ts'
import { limits } from './limits.ts'
import { runFile } from './proc.ts'
import { runNamed } from './scripts.ts'

const REVIEWS_MS = 60_000 // factory.reviews asks GitHub at most once a minute per PR
const VERSION = /^v?\d+(\.\d+)+([\w.+-]*)$/
const isVersion = (x: string) => VERSION.test(x) && x.length <= 100 // a release's tag
// git in dir where the exit code and stderr matter; tryGit where only stdout does.
export const gitRun = (dir: string, args: string[], env: Record<string, string>) =>
  runFile(['git', ...args], { cwd: dir, env, timeoutMs: gitLimits.callMs })
// sha checked out on its own, detached, for f: the project's own checkout is never touched. null: not checked out.
export async function detached<T>(
  dir: string,
  sha: string,
  env: Record<string, string>,
  f: (wt: string) => Promise<T>,
) {
  const wt = mkdtempSync(join(tmpdir(), 'duckdock-release-'))
  try {
    return (await worktreeDetach(dir, wt, sha, env)) ? await f(wt) : null
  } finally {
    await tryGit(dir, ['worktree', 'remove', '--force', wt], env, gitLimits.callMs)
  }
}
// The PR's own change at sha, against its merge base with base, as git patch-id has it; null: unread or empty. Two
// equal: one patch, as a base update that merged clean leaves it.
async function patchOf(dir: string, base: string, sha: string, env: Record<string, string>) {
  const mb = (await gitRun(dir, ['merge-base', base, sha], env)).stdout.trim()
  if (!GIT_SHA.test(mb)) return null
  const d = await gitRun(dir, ['diff', mb, sha], env)
  if (d.code !== 0 || !d.stdout) return null
  const p = await runFile(['git', 'patch-id', '--stable'], {
    cwd: dir,
    env,
    stdin: d.stdout,
    timeoutMs: gitLimits.callMs,
  })
  return (p.code === 0 && p.stdout.split(' ')[0]) || null
}

export type Fetched = Map<string, Promise<{ code: number | null; stderr: string }>>
// After the review: the PR, its reviews and its ticket's status comment, held windows, escapes, and the release
// cut. The merge is factory-merge.ts's.
export function createRelease(cx: Deps, mods: () => Ctx) {
  const {
    config,
    db,
    flip,
    get,
    gitEnv,
    halted,
    heldDaysOf,
    log,
    outcomeOf,
    advance,
    leads,
    transition,
    must,
    hold,
    raw,
    released,
    sessions,
    patch,
    settings,
    apply,
    store,
    switches,
    tell,
    ticketOf,
    track,
    verdictOf,
  } = cx
  // factory.reviews: fresh, a PR URL read REVIEWS_MS ago at most; kept, an item's last rounds read (by project and key,
  // its current run's PR URL), shown through a gh failure. One a factory item: bounded by the items, never evicted.
  // The project's forge and a call's context on it in dir, pinned to its repository (settings.forge).
  const forge = (project: ProjectId, dir: string, env: Record<string, string>) => {
    return settings.forge(project, dir, env, true)
  }
  const fresh = ttlCache<true>(REVIEWS_MS, 500),
    kept = new Map<string, { url: string; v: FactoryReview[] }>()
  // The item's ticket follows it, on the side: a tracker failure is a log note, the item goes on.
  // ponytail: not persisted; a hostd stopped mid-call loses that move. A pending-moves table if that bites.
  const ticket = (r: ItemRow, state: 'started' | 'done') => {
    const c = config(r.project)
    if (!c || c.tracker === false) return // factory settings gone: the line no longer acts on the tracker
    const at = { ...r }
    void track(r.project, r.key, state).catch(
      (e) => void (!cx.down && log(at, placeOf(at), placeOf(at), `tracker: ${(e as Error)?.message ?? e}`)),
    )
  }
  // The ticket's whole life in one comment, edited in place: the item as stored (its run, turns and dollars, the last
  // review's verdict per criterion, its PR, merge, held window, release) and its earlier runs' ends. Only the
  // journal's own facts: the criteria's text (the ticket's), no evidence or notes (agents' text); redacted whole. edited:
  // the ticket's description changed since the run's first start read it (the run goes on with what it read).
  const statusOf = (r: ItemRow, edited = false, rounds: FactoryReview[] = []) =>
    settings
      .redactStored(
        statusText({
          r,
          edited,
          rounds,
          verdict: verdictOf(r),
          pr: store.movedTo(r, 'pr'),
          merged: store.movedTo(r, 'window'),
          runs: store.runStates(r.project, r.key),
          fast: fastLines(store.fastOf(r)),
          why: whyOf(r.why),
        }),
      )
      .slice(0, COMMENT_MAX)
  // The review rounds on the PR of the item's current run (its log's move to pr names the URL): GitHub's reviews, each
  // round's changed paths since the previous round's sha by git in its worktree. Cached REVIEWS_MS by URL; GitHub
  // failing, the last rounds read, if any. Rounds changed since the last read: the status comment says them.
  const reviewsOf = async (project: ProjectId, key: string): Promise<FactoryReview[]> => {
    const r = must(project, key)
    const url = store.prOf(r)
    const n = prNumber(url),
      w = r.workspace ? db.workspace(r.workspace) : null
    if (!n || !w) return []
    const k = `${project}\n${key}`,
      had = kept.get(k),
      hit = had && had.url === url ? had.v : undefined
    if (hit && fresh.get(url!)) return hit
    const h = settings.hostEnv()
    const { f, cx } = forge(project, w.dir, h.env)
    const rounds = await f
      .reviews(cx, n)
      .catch((e) => (hit ? null : Promise.reject(new Error(settings.redact(String(e?.message ?? e), h.secrets)))))
    if (!rounds) return hit!
    const v: FactoryReview[] = []
    for (const x of rounds) {
      const prev = v.at(-1)?.sha
      const changed =
        prev && x.sha
          ? await git(w.dir, ['diff', '--name-only', `${prev}..${x.sha}`]).then(
              (s) => s.split('\n').filter(Boolean),
              () => null,
            )
          : null
      v.push({ ...x, changed })
    }
    kept.set(k, { url: url!, v })
    fresh.set(url!, true)
    if (hit && JSON.stringify(hit) !== JSON.stringify(v)) status(r.project, r.key)
    return v
  }
  // Chained per key, each link reading the item as stored then: events in a burst send what the last one left, once. A
  // tracker failure is a log note (once till one goes through); the next move sends it all again.
  const statuses = new Map<string, Promise<void>>(),
    failing = new Set<string>(),
    edits = new Map<string, boolean>() // edits: by run, as last read
  const status = (project: ProjectId, key: string) => {
    const k = `${project}\n${key}`
    if (cx.down || FP.test(key)) return // a proposal's own key: no ticket yet
    const p = (statuses.get(k) ?? Promise.resolve()).then(async () => {
      if (cx.down) return // its database is closed
      const r = get(project, key),
        c = config(project)
      if (
        !r
        || r.race // a race's twin: the ticket is its item's
        || !c
        || c.tracker === false
        || (placeOf(r) === 'proposed' && !unready(r, whyOf(r.why)) && !store.fastOf(r).length)
        || placeOf(r) === 'deferred'
      )
        return
      // Its own comments move the ticket's updatedAt too: only a changed title or description is an edit. A failed read
      // keeps what the last one found.
      const v = r.ticket_at ? await ticketOf(project, key).catch(() => null) : null,
        run = `${k}\n${r.run}` // started: its run's own read
      if (v) edits.set(run, descOf(v) !== r.desc)
      const edited = edits.get(run) ?? false
      if (isOffLine(placeOf(r))) edits.delete(run) // off the line: no read follows
      if (cx.down) return
      const rounds = await reviewsOf(project, key).catch(() => [])
      if (cx.down) return
      const t = store.ticket(project, key),
        text = statusOf(get(project, key) ?? r, edited, rounds)
      const keep = (f: Partial<Pick<TicketRow, 'comment' | 'text' | 'version'>>) =>
        store.keepTicket(
          project,
          key,
          (['comment', 'text', 'version'] as const).map((x) => (x in f ? f[x] : t?.[x]) ?? null),
        )
      try {
        if (t?.text !== text) {
          const out = await tell(project, key, text, t?.comment ?? undefined)
          if (!cx.down && out?.id) keep({ comment: out.id, text })
        }
        if (r.release && t?.version !== r.release && (await released(project, key, r.release)) && !cx.down)
          keep({ version: r.release })
        failing.delete(k)
      } catch (e) {
        if (!cx.down && !failing.has(k))
          (failing.add(k), log(r, placeOf(r), placeOf(r), `tracker: ${(e as Error)?.message ?? e}`))
      }
    })
    statuses.set(k, p)
    void p.then(() => statuses.get(k) === p && statuses.delete(k))
  }
  // A project's tags and their targets, read once a poll (by dir) after its fetch: a SHA's tags change only with them.
  type Tags = Map<string, Promise<string | null>>
  const tagsOf = (dir: string, tags: Tags, env: Record<string, string>) =>
    tags.get(dir)
    ?? tags
      .set(dir, tryGit(dir, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/tags'], env, gitLimits.shortMs))
      .get(dir)!
  // run and SHA -> a hash of the tags its last git tag --contains saw (keptSince's 30 days and a day)
  const tagsLooked = ttlCache<string>(31 * 86_400_000, Infinity, performance.now, true)
  // A landed SHA's release: the first version tag (by version order) of the project that contains it, as fetched.
  const releaseOf = async (r: ItemRow, dir: string, env: Record<string, string>, tags: Tags) => {
    if (r.release || !GIT_SHA.test(r.reason ?? '')) return
    const list = await tagsOf(dir, tags, env),
      key = `${runKey(r)}\n${r.reason}`,
      now = list === null ? null : String(Bun.hash(list))
    if (now !== null && tagsLooked.get(key) === now) return
    const out = await tryGit(dir, ['tag', '--contains', r.reason!, '--sort=version:refname'], env, gitLimits.shortMs)
    if (out !== null && now !== null) tagsLooked.set(key, now)
    const tag = out
      ?.split('\n')
      .map((x) => x.trim())
      .find(isVersion)
    if (!tag || cx.down) return
    const n = store.setRelease(r, tag)
    if (n) (log(r, placeOf(r), placeOf(r), `released in ${tag}`), status(r.project, r.key))
  }
  // An open PR whose head is no longer the reviewed commit (a push after review, a force-push): the worktree is moved
  // to that head, and the line judges it from its first judging step (settle: a pass back to pr on the same PR, a fail to the builder); the same
  // patch on a new base keeps its review instead (carried). Moved only from a clean tree whose HEAD is the reviewed
  // commit or behind the head: no local work is lost. Else, and new lines that no step of its line judges, it waits on M2 with why logged once a head.
  async function rereview(r: ItemRow, head: string, fetched: Fetched, prBase?: string) {
    const w = db.workspace(r.workspace!),
      c = config(r.project),
      dir = db.project(r.project)?.path
    if (!w?.dir || !dir || !c || isDoc(r)) return false
    const h = settings.hostEnv(),
      env = gitEnv(h)
    // The same patch on a new base (a base update merged clean): its review holds, reviewers or none.
    const rm = settings.remote(r.project)
    const base = `${rm}/${prBase || r.base || w.baseBranch}`,
      was = (await fetchOf(dir, rm, fetched, env)).code === 0 && r.sha && (await patchOf(w.dir, base, r.sha, env)),
      same = !!was && was === (await patchOf(w.dir, base, head, env))
    let st = await sessions.workspaceStatus({ id: r.workspace! })
    // Nothing on its line judges the new lines, by the new head's own paths.
    const then = { ...r, ...(await mods().diffAt(r, st, head)) }
    if (!same && !isJudging(leads({ ...then, ...raiseOf(then, c) }, 'moved'))) return false
    const k = `rereview\n${runKey(r)}\n${head}`,
      no = (why: string) => {
        if (!noted.has(k))
          log(
            r,
            placeOf(r),
            placeOf(r),
            `PR head ${head.slice(0, 12)} not reviewed: ${settings.redact(why, h.secrets).slice(0, 300)}`,
          )
        noted.add(k)
        return false
      }
    if (st.dirty) return no(`${st.dirty} uncommitted change(s) in the worktree`)
    const here = st.head?.sha ?? null
    if (here !== head) {
      const f = await fetchOf(dir, rm, fetched, env)
      if (f.code !== 0) return no(`git fetch: ${f.stderr.trim() || `exit ${f.code}`}`)
      if ((await gitRun(w.dir, ['cat-file', '-e', `${head}^{commit}`], env)).code !== 0) return no(`not in ${rm}`)
      if (
        here !== r.sha
        && (!here || (await gitRun(w.dir, ['merge-base', '--is-ancestor', here, head], env)).code !== 0)
      )
        return no(`the worktree's HEAD ${here?.slice(0, 12) ?? '?'} has commits the PR head lacks`)
      if (!hasPr(placeOf(must(r.project, r.key))) || halted(r.project)) return false
      const o = await gitRun(w.dir, ['reset', '--quiet', '--keep', head], env)
      if (o.code !== 0) return no(`git reset: ${o.stderr.trim() || `exit ${o.code}`}`)
      st = await sessions.workspaceStatus({ id: r.workspace! })
    }
    const diff = await mods().diffAt(r, st, head)
    if (!diff) return no('its changed paths cannot be listed')
    const next = { ...r, ...diff },
      seats = mods().seatsNow({ ...next, ...raiseOf(next, c) }, c),
      risk = same || !seats ? {} : await mods().riskOf(r, c, st, head)
    const now = must(r.project, r.key)
    if (cx.down || !hasPr(placeOf(now)) || now.run !== r.run || halted(r.project) || st.head?.sha !== head || st.dirty)
      return false
    if (same && now.sha === r.sha) {
      store.carryVerdicts(now, r.sha!, head)
      patch(now, {
        sha: head,
        check_out: null,
        ...(now.went && { went: wentAt(now.went, r.sha, head) }),
        ...(now.signed === r.sha && { signed: head }),
        merge_wait: null,
        merge_why: null,
      })
      log(now, placeOf(now), placeOf(now), whyText(because('carried', { sha: head.slice(0, 12) })))
      return true
    }
    patch(now, diff)
    mods().raise(now)
    advance(now, 'moved', because('headMoved', { sha: head }), {
      ...(seats ? mods().roundOf(now, c, st) : { sha: head, criteria: null, check_out: null }),
      ...risk,
      merge_wait: null,
      merge_why: null,
      comment: null,
    })
    if (seats) mods().viewsAt(now, 'accept')
    mods().again(now)
    return true
  }
  // The candidate SHA itself is pushed, never HEAD: a commit made since it was judged stays out of the PR. A halt or
  // park during the push stops it short of the PR; step tries again once the item is back.
  async function pr(r: ItemRow, v?: FactoryVerdict) {
    const from = placeOf(r),
      was = { ...r }
    const w = db.workspace(r.workspace!)
    if (!w?.branch) return hold(r, because('noBranch', {}))
    if (!r.sha) return hold(r, because('noSha', {}))
    // git's origin is not the approved one (an agent's set-url): no push, no PR there till the human confirms it; the
    // human's To PR of an item parked so is refused, said why
    const to = settings.pushUrl(r.project)
    if (!to) {
      if (from === 'hold') throw new HostError('refused', whyText(because('originChanged', {})))
      return hold(r, because('originChanged', {}))
    }
    // no PR to open there: parked before the push, not pushed again each tick
    const { f } = settings.forge(r.project)
    if (!forgeInfo(f.kind).supported)
      return hold(r, because('other', { text: `${FORGES[f.kind].name} is not supported yet` }))
    const h = settings.hostEnv()
    // git rewrites an explicit URL by the config's url.<base>.(push)insteadOf too: a rule mapping the approved URL to
    // itself is the longest match, so it wins over any other. Only for this push: the human's own keep their rules.
    // Set through GIT_CONFIG_* (a URL may hold '=', which -c splits on). A rule of another base whose value is the
    // approved URL itself ties with it and may win: refused.
    const pinned = {
      ...gitEnv(h),
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: `url.${to}.insteadOf`,
      GIT_CONFIG_VALUE_0: to,
      GIT_CONFIG_KEY_1: `url.${to}.pushInsteadOf`,
      GIT_CONFIG_VALUE_1: to,
    }
    const rules = await gitRun(w.dir, ['config', '-z', '--get-regexp', '^url\\..*\\.(push)?insteadof$'], pinned)
    const ties = rules.stdout.split('\0').filter((e) => {
      const [k = '', v] = e.split('\n')
      return v === to && k.slice(4, k.lastIndexOf('.')) !== to
    })
    if (ties.length) throw new Error('git push: a url.*.insteadOf rule in git config rewrites the approved URL itself')
    const push = await gitRun(w.dir, ['push', to, `${r.sha}:refs/heads/${w.branch}`], pinned)
    if (push.code !== 0)
      throw new Error(`git push: ${settings.redact(push.stderr.trim() || `exit ${push.code}`, h.secrets)}`)
    if (from === 'hold' ? placeOf(must(r.project, r.key)) !== from : !apply(r)) return // the human's: no limit holds it
    // The run's own PR already (rereview: its head moved, reviewed again): the same PR, none created.
    const had = store.prOf(r),
      { cx } = settings.forge(r.project, w.dir, h.env, true)
    // An open PR of the branch already (made outside the line, or by an earlier run): the push above is on it, adopted.
    const out: string | undefined =
      had
      ?? (await f
        .create(cx, w.branch)
        .catch((e) => Promise.reject(new Error(settings.redact(String(e?.message ?? e), h.secrets)))))
    const url = out?.trim().split('\n').findLast(Boolean)
    // Moved while the PR was made (the human's stop, say): the item stays where it went; its next pr() adopts the PR.
    // The human's To PR is told so.
    if (
      !transition(r, 'pr', url ? because('pr', { url, n: String(prNumber(url) ?? '') }) : null, {
        comment: v ? tableOf(v) : null,
      })
    ) {
      if (from === 'hold') throw new Error(`${r.key} moved meanwhile: its PR is made, the item is not moved`)
      return
    }
    if (isStep(from) && !isOwn(from)) outcomeOf(was, from, 'pass')
    mergeBy(r)
    if (v) setTimeout(() => void mods().serial(r, () => comment(r))) // a new act: the halt is looked at again first
  }
  // An item with its PR stands at merge while its line merges it ([factory.merge]), else at pr (the human merges it); the
  // rule set or gone since: it moves. Between them it stands at a project's step. false: the item moved meanwhile.
  const mergeBy = (r: ItemRow) => {
    const rule = cx.walks(r, 'merge')
    return rule === (placeOf(r) !== 'pr') || advance(r, rule ? 'pass' : 'off', whyOf(r.why))
  }
  // The reviewer's table on an item's PR, as stored now, unless halted. A gh failure is a log note; the PR stands
  // without its table.
  async function comment(at: ItemRow) {
    const r = get(at.project, at.key)
    if (!r || !hasPr(placeOf(r)) || !r.comment || halted(r.project)) return
    const h = settings.hostEnv(),
      body: string = r.comment!
    patch(r, { comment: null }) // once: a failure is not retried
    const { f, cx } = forge(r.project, db.workspace(r.workspace!)!.dir, h.env)
    await f
      .comment(cx, r.reason!, body)
      .catch((e) =>
        log(r, placeOf(r), placeOf(r), `pr comment: ${settings.redact(String(e?.message ?? e), h.secrets)}`),
      )
  }
  // An item with its PR follows it, as GitHub has it: merged (with the landed SHA) or closed unmerged. reason: its URL.
  // gh failing (missing, logged out, offline) leaves it there till a later poll. A merged one is held: a revert of its
  // landed SHA (reason) on the base branch, committed within the window, escapes it; none once the window is over
  // keeps it. A fetch failing (offline) only means a later poll sees the revert.
  const noted = new Set<string>() // a run whose held check failed: logged once
  const checking = new Set<string>() // prPoll's checks under way, by key
  // k's check, unless one runs: a failure is the next poll's.
  const failed = new Set<string>() // ponytail: grows by each distinct failure; a hostd restart clears it
  const once = (k: string, f: () => Promise<unknown>) => {
    if (checking.has(k)) return
    checking.add(k)
    void f()
      .catch((e: unknown) => {
        // said once a key and error, not each poll: the next poll tries again all the same
        const m = `${k.replaceAll('\n', ' ')}: ${(e as Error)?.message ?? e}`
        if (!failed.has(m)) (failed.add(m), console.error(`duckdock hostd: factory poll ${m}`))
      })
      .finally(() => checking.delete(k))
  }
  const runKey = (r: Pick<ItemRow, 'project' | 'key' | 'run'>) => `${r.project}\n${r.key}\n${r.run}`
  // A held run's outcome, on its item while the item is that run, else on its row in factory_runs. A role-accepted
  // document's held run only escapes.
  // Its lessons credited with it (credit); an escape proposes one (lessonFrom).
  const decide = (r: ItemRow | RunRow, to: 'kept' | 'escaped', why: FactoryWhy | null, w?: By) => {
    const reason = why && whyText(why)
    const decides = (p: Place) => hasWindow(p) && (p === 'window' || to === 'escaped')
    const now = get(r.project, r.key),
      sha = GIT_SHA.test(r.reason ?? '') ? r.reason : null // merged's: the landed SHA
    const lesson = () =>
      to === 'escaped'
      && void mods().lessonFrom(
        r,
        'escaped',
        `escaped: ${reason ?? 'reverted'}`,
        sha ? { dir: db.project(r.project)?.path, args: ['show', '--shortstat', '--format=', sha] } : null,
      )
    if (now && now.run === r.run) {
      if (!decides(placeOf(now))) return
      if (now.report) log(now, placeOf(now), placeOf(now), 'report closed (escaped)') // nothing left to see
      raw.transaction(
        () => (
          transition(now, to, why, now.report ? { report: 0 } : {}, w),
          mods().credit(now, to === 'kept' ? 'helped' : 'harmed')
        ),
      )()
      return void lesson()
    }
    if (!decides(placeOf(r))) return
    if (
      raw.transaction(() => {
        if (!store.setRunEnd(r, to)) return false
        log(r, placeOf(r), to, reason, w)
        mods().indexEnd(r, to, reason)
        mods().credit(r, to === 'kept' ? 'helped' : 'harmed')
        return true
      })()
    )
      (mods().runEnded(r, to, why), lesson())
  }
  // A project's remote fetched, and its default branch read, once a poll (fetched, heads: by dir).
  // o: the project's remote (settings.remote).
  const fetchOf = (dir: string, o: string, fetched: Fetched, env: Record<string, string>) =>
    fetched.get(dir) ?? fetched.set(dir, gitRun(dir, ['fetch', '--quiet', o], env)).get(dir)!
  const headOf = (dir: string, o: string, heads: Map<string, Promise<string>>, env: Record<string, string>) =>
    heads.get(dir)
    ?? heads
      .set(
        dir,
        tryGit(dir, ['ls-remote', '--symref', o, 'HEAD'], env, gitLimits.callMs).then(
          (o) => /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(o ?? '')?.[1] ?? 'HEAD',
        ),
      )
      .get(dir)!
  // A branch's reverts, read once a poll for all its held runs (by dir and branch): heldOf matches each run's SHA.
  type Reverts = Map<string, ReturnType<typeof gitRun>>
  async function held(
    r: ItemRow | RunRow,
    heads: Map<string, Promise<string>>,
    fetched: Fetched,
    logs: Reverts,
    tags: Tags,
  ) {
    const dir = db.project(r.project)?.path
    if (!dir || settings.isMoved(r.project)) return // git's origin off the approved one: undecided till confirmed
    let reverts: string | null = null
    if (GIT_SHA.test(r.reason ?? '')) {
      const h = settings.hostEnv(),
        env = gitEnv(h)
      // Undecided till origin is fetched and its history read: a stale or unreadable one would keep a reverted item.
      const failed = (what: string, o: { code: number | null; stderr: string }) => {
        if (!noted.has(runKey(r)))
          log(
            r,
            placeOf(r),
            placeOf(r),
            `held check: ${what}: ${settings.redact(o.stderr.trim() || `exit ${o.code}`, h.secrets).slice(0, 300)}`,
          )
        noted.add(runKey(r))
      }
      const rm = settings.remote(r.project)
      const f = await fetchOf(dir, rm, fetched, env)
      if (f.code !== 0) return failed('git fetch', f)
      if ('release' in r) await releaseOf(r, dir, env, tags) // the item's row, not factory_runs'
      // The PR's own base; else (merged before it was kept) its workspace's, else origin's default branch.
      const base = r.pr_base ?? db.workspace(r.workspace!)?.baseBranch ?? (await headOf(dir, rm, heads, env))
      // Committed within the window: from the merge (a revert of it cannot come before) to its end.
      // Dates filtered here: git's --since stops the walk at the first older commit, and dates need not be in order.
      const branch = `${rm}/${base}`,
        k = `${dir}\n${branch}`
      const out = await (logs.get(k)
        ?? logs
          .set(
            k,
            gitRun(
              dir,
              ['log', branch, '--format=%H %ct%n%b%x00', '--fixed-strings', '--grep=This reverts commit '],
              env,
            ),
          )
          .get(k)!)
      if (out.code !== 0) return failed('git log', out)
      reverts = out.stdout
    }
    // Its end as heldDays is now, after the git calls above: a change during them moves the row's held_until only.
    const d = heldOf(r, reverts, heldUntil(r, heldDaysOf(r.project)), Date.now()) // held_until: never null on a merged row
    if (d && !settings.isMoved(r.project)) decide(r, d.to, d.to === 'escaped' ? d.reason : null) // a set-url since: undecided
  }
  // A queued item's blockers as they are now (protocol.ts FactoryItem.blockedBy): all cleared, it may start; one that
  // never will, it needs the human; else reason says what it waits for. A git or tracker failure: not cleared, the next
  // poll looks again.
  async function blocks(r: ItemRow, heads: Map<string, Promise<string>>, fetched: Fetched) {
    const dir = db.project(r.project)?.path,
      why = new Map<string, string>()
    const h = settings.hostEnv(),
      env = gitEnv(h),
      err = (e: unknown) => settings.redact(String((e as Error)?.message ?? e), h.secrets).slice(0, 200)
    // Its ticket's blocked-by links as they are now, with the gate's (an FP-<n>'s, kept once it is filed). A tracker failure: why, and the next poll.
    let keys: string[] = keysOf(r.gate_by ?? r.blocked_by),
      links: Map<string, Ticket> | null = null
    if (!FP.test(r.key)) {
      const v = await ticketOf(r.project, r.key).catch((e) => err(e))
      if (!v || typeof v === 'string') {
        const now = get(r.project, r.key),
          why = because('unreadable', { text: v ?? "not in the repo's mapped tracker here" })
        if (now && placeOf(now) === 'queued' && now.run === r.run && now.reason !== whyText(why))
          store.setReason(now.project, now.key, why) // one dropped meanwhile (sync) keeps its reason
        return
      }
      links = new Map((v.blockedBy ?? []).map((x) => [x.key.toUpperCase(), x]))
      keys = [...new Set([...links.keys(), ...keysOf(r.gate_by)])]
    }
    let dead: FactoryWhy | undefined
    // Its ticket as the tracker has it: null when cleared, else what it waits for.
    const cat = (x: Ticket) => (blockerCleared(x) ? null : `${x.state || x.category} in the tracker`)
    const tracked = async (k: string) => {
      const l = links?.get(k)
      return l
        ? cat(l)
        : await ticketOf(r.project, k).then(
            (v) => (!v ? 'not in the tracker' : cat(v.ticket)),
            (e) => `tracker: ${err(e)}`,
          )
    }
    for (const k of keys) {
      const b = get(r.project, k)
      let w = blockerWhy(k, b)
      if (w === 'ticket') w = blockerWhy(k, b, await tracked(k))
      if (w && typeof w === 'object' && 'dead' in w) dead ??= w.dead
      else if (w && typeof w === 'object') why.set(k, w.wait)
      else if (w === 'landed' && settings.isMoved(r.project)) why.set(k, whyText(because('originChanged', {})))
      else if (w === 'landed' && b) {
        // Its landed SHA (the merge's log row: kept has none on the item) in the branch the dependent starts from
        // (the project's, else origin's default), as origin has it now.
        const sha = store.movedTo(b, 'window')
        if (!dir || !GIT_SHA.test(sha ?? '')) {
          why.set(k, `merged, no landed SHA`)
          continue
        }
        const o = settings.remote(r.project)
        if ((await fetchOf(dir, o, fetched, env)).code !== 0) {
          why.set(k, `merged, ${o} not fetched`)
          continue
        }
        const here = await tryGit(dir, ['symbolic-ref', '--short', '-q', 'HEAD'], env, gitLimits.callMs)
        const base =
          here && (await gitRun(dir, ['rev-parse', '-q', '--verify', `refs/remotes/${o}/${here}`], env)).code === 0
            ? here
            : await headOf(dir, o, heads, env)
        if ((await gitRun(dir, ['merge-base', '--is-ancestor', sha!, `${o}/${base}`], env)).code !== 0)
          why.set(k, `merged, not in ${o}/${base}`)
        else if (settings.isMoved(r.project)) why.set(k, whyText(because('originChanged', {}))) // a set-url since
      }
    }
    let now = get(r.project, r.key)
    const parked = !!now && placeOf(now) === 'hold' && DEAD_BLOCKER.includes(whyOf(now.why)?.code ?? '')
    if (
      cx.down
      || !now
      || now.run !== r.run
      || (placeOf(now) !== 'queued' && !parked)
      || !now.blocked
      || now.blocked_by !== r.blocked_by
    )
      return
    if (dead) return parked ? undefined : hold(now, dead)
    // Parked for a dead blocker that is not dead any more (done or unlinked in the tracker, back on the line): queued
    // again by itself, still blocked; what follows clears it or says what it waits for.
    if (parked)
      (transition(now, 'queued', because('blockerBack', { keys: keys.join(', ') || 'none' })),
        (now = must(r.project, r.key)))
    try {
      mods().cycleOf(r.project, r.key, keys)
    } catch (e) {
      return hold(now, because('cycle', { text: (e as Error).message }))
    } // made later, through the tickets' links
    const by = keys.length ? JSON.stringify(keys) : null // as read: what it is shown waiting for
    if (!why.size)
      return (
        log(
          now,
          'queued',
          'queued',
          keys.length ? `blockers cleared: ${keys.join(', ')}` : 'blockers cleared: none left',
        ),
        patch(now, { blocked: 0, ...said(null), blocked_by: by }),
        void setTimeout(mods().tick)
      )
    const wait = because('blockers', { keys: [...why].map(([k, w]) => `${k} (${w})`).join(', ') })
    if (whyText(wait) !== now.reason || by !== now.blocked_by) store.setBlockers(now.project, now.key, wait, by) // no updated_at: the item did not move
  }
  // [factory.release]'s facts on the project's candidate, origin's default branch head (protocol.ts FactoryRelease), in
  // order: R1 a line run landed since the last version tag; R2 none of them escaped, nor any since the tag, unless
  // settled (the act settle, or a later run of its key merged); R3 the candidate still origin's head, its worktree clean;
  // R4 the rule's test passed there (once a candidate, recorded); R5 the human's sign-off on it. All met: the recipe,
  // once a candidate (recorded before it runs: a restart never runs it twice), and the version tag that contains the
  // candidate on each included item (status writes it to its ticket); no recipe: "ready". Each included item's ticket
  // shows the first missing fact. A git failure decides nothing: the next poll looks again.
  async function cut(project: ProjectId, rel: FactoryRelease, heads: Map<string, Promise<string>>, fetched: Fetched) {
    const dir = db.project(project)?.path
    if (!dir || halted(project)) return
    // the candidate's events, once a change (not an item's)
    const event = (text: string) => store.candidateWait(project) !== text && store.putEvent(project, 'wait', text)
    const moved = () => settings.isMoved(project) && (event(whyText(because('originChanged', {}))), true)
    if (moved()) return // git's origin unapproved: no cut
    const h = settings.hostEnv(),
      env = gitEnv(h)
    const read = (args: string[]) => tryGit(dir, args, env, gitLimits.callMs) // null: failed, nothing decided
    const o = settings.remote(project)
    if ((await fetchOf(dir, o, fetched, env)).code !== 0) return
    const base = await headOf(dir, o, heads, env),
      cand = await read(['rev-parse', '-q', '--verify', `refs/remotes/${o}/${base}^{commit}`])
    if (!cand || !GIT_SHA.test(cand)) return
    // Each tag merged into cand, newest first: its name, its commit (an annotated tag's peeled, a light one's own).
    const refs = await read([
      'for-each-ref',
      'refs/tags',
      '--merged',
      cand,
      '--sort=-version:refname',
      '--format=%(refname:strip=2) %(*objectname) %(objectname)',
    ])
    if (refs === null) return
    const vers = refs
      .split('\n')
      .map((l) => l.split(' '))
      .filter(([t = '']) => isVersion(t))
      .map(([t = '', peeled, own = '']) => ({ tag: t, sha: peeled || own }))
    const tag = vers[0]?.tag ?? null
    const revs = await read(['rev-list', tag ? `${tag}..${cand}` : cand]),
      tagged = tag ? await read(['log', '-1', '--format=%ct', tag]) : '0'
    if (revs === null || tagged === null) return
    const range = new Set(revs.split('\n'))
    const since = Number(tagged) * 1000,
      at = cand.slice(0, 12)
    const runOf = (key: string, run: number) =>
      ((x) => (x?.run === run ? x : store.runOf(project, key, run)))(get(project, key))
    const included = store
      .merges(project)
      .filter((l) => range.has(l.reason!))
      .map((l) => runOf(l.key, l.run))
      .filter((x) => !!x)
    const cleared = (x: Pick<ItemRow, 'key' | 'run'>) => store.settledRun(project, x.key, x.run)
    const escaped = store.escapesSince(project, since).map((l) => runOf(l.key, l.run))
    const shown = included.filter((x) => 'release' in x && !x.release) // items, not earlier runs: a ticket each
    const say = (wait: FactoryWhy) => {
      const text = whyText(wait)
      event(text)
      const r5 = wait.code === 'R5' ? cand : undefined
      if (switches(project).awaiting !== r5) flip(project, { awaiting: r5 })
      for (const x of shown) {
        const now = get(project, x.key)
        if (cx.down || !now || now.run !== x.run || now.release_wait === text) continue
        store.setReleaseWait(project, x.key, wait)
        status(project, x.key)
      }
    }
    const bad = included.length
      ? [
          ...new Map(
            [...included, ...escaped]
              .filter((x): x is ItemRow | RunRow => !!x && placeOf(x) === 'escaped' && !cleared(x))
              .map((x) => [x.key, x]),
          ).keys(),
        ]
      : []
    if (String(switches(project).blocking ?? []) !== String(bad)) flip(project, { blocking: bad })
    const joined = { cand: included.length ? cand : null, tags: vers.slice(0, 3) }
    if (joined.cand && joined.cand !== switches(project).rel?.cand) store.putEvent(project, 'candidate', at)
    if (JSON.stringify(switches(project).rel) !== JSON.stringify(joined)) flip(project, { rel: joined })
    if (!included.length) return switches(project).awaiting ? flip(project, { awaiting: undefined }) : undefined // R1: nothing to show it on
    const sw = switches(project),
      held = releaseHeldOf(sw, cand, bad)
    if (held !== null) return say(held)
    const fresh = <T>(f: (wt: string) => Promise<T>) => detached(dir, cand, env, f)
    const shell = settings.shell(project),
      se = settings.scriptEnv(project, true)
    const sh = (command: string, wt: string, ms: number) =>
      runFile([shell, '-lc', command], { cwd: wt, env: se.env, timeoutMs: ms })
    const clean = async (wt: string) => (await tryGit(wt, ['status', '--porcelain'], env, gitLimits.callMs)) === '' // unread: not clean
    const how = (o: { code: number | null }, ms: number) =>
      o.code === null ? `timed out after ${ms / 1000} s` : `exit ${o.code}`
    let next = releaseNext(rel, sw, cand)
    if ('wait' in next) return say(next.wait)
    if (next.act === 'test') {
      const ms = limits.factoryCheckMs
      const tested = await fresh(async (wt) => {
        if (!(await clean(wt))) return { sha: cand, why: because('R3', { sha: at }) }
        const o = await runNamed(settings, project, rel.test!, wt, ms, true)
        if (o.failed) return { sha: cand, why: because('R4', { sha: at, how: `${o.failed.name}: ${o.failed.how}` }) }
        return { sha: cand, why: (await clean(wt)) ? null : because('R3dirty', { sha: at }) }
      })
      if (!tested || cx.down || halted(project)) return
      flip(project, { tested })
      next = releaseNext(rel, { ...sw, tested }, cand)
      if ('wait' in next) return say(next.wait)
    }
    if (moved()) return // a set-url while it read and tested: checked again before the recipe
    if ((await read(['ls-remote', '--exit-code', o, `refs/heads/${base}`]))?.split(/\s/)[0] !== cand) return // moved on: the next poll's candidate
    const running = because('recipeRunning', { sha: at })
    flip(project, { cut: { sha: cand, out: running } })
    say(running)
    const ms = limits.factoryReleaseMs
    const out = await fresh(async (wt) => ((await clean(wt)) ? sh(rel.recipe!, wt, ms) : null))
    if (cx.down) return
    await tryGit(dir, ['fetch', '--quiet', '--tags', o], env, gitLimits.callMs)
    const made =
      out?.code === 0
        ? (await read(['tag', '--contains', cand, '--sort=version:refname']))
            ?.split('\n')
            .find((x) => isVersion(x) && x !== tag)
        : undefined
    const result = !out
      ? because('R3', { sha: at })
      : out.code !== 0
        ? because('recipeFailed', { sha: at, how: how(out, ms) })
        : made
          ? because('released', { tag: made })
          : because('noTag', { sha: at })
    flip(project, { cut: { sha: cand, out: result } })
    if (!made) return say(result)
    for (const x of shown) {
      if (store.setReleased(project, x.key, x.run, made))
        (log(x, placeOf(x), placeOf(x), `released in ${made} by rule`, { by: 'rule release' }), status(project, x.key))
    }
  }
  // Its work merged outside the line (DD-150): a PR from the workspace's branch or from its own PR's head, not its own,
  // into the base, since the run started. pr: its own PR as prPoll read it; else read here. Read only: null, none;
  // 'failed', gh failed (undecided: the next poll's).
  async function landedOf(
    r: ItemRow,
    dir: string,
    heads: Map<string, Promise<string>>,
    pr?: Pick<ForgePr, 'state' | 'head'>,
  ) {
    if (settings.isMoved(r.project)) return 'failed' // git's origin unapproved: undecided till confirmed
    const start = store.runStart(r)
    if (start === null) return null
    const h = settings.hostEnv(),
      { f, cx } = forge(r.project, dir, h.env),
      own = store.prOf(r) ?? null
    if (own && !pr) {
      const v = await f.pr(cx, own, 'state').catch(() => null)
      if (v === null) return 'failed'
      pr = v
    }
    const prs: ForgeLanded[] = []
    for (const b of new Set([db.workspace(r.workspace!)?.branch, pr?.head])) {
      if (!b) continue
      const out = await f.landed(cx, b).catch(() => null)
      if (out === null) return 'failed'
      prs.push(...out)
    }
    if (!prs.length) return null
    const base = await headOf(dir, settings.remote(r.project), heads, gitEnv(h))
    if (base === 'HEAD') return 'failed' // origin's default branch unread (headOf's fallback): undecided
    const hit = landedOutside(prs, prNumber(own), base, start)
    return hit && { ...hit, base, url: own, own: pr?.state === 'open' ? own : null } // url: its own PR, as read
  }
  // Its own open PR closed first (a failure: the next poll's, the item stays); then merged as its own PR's merge would
  // be (held from the merge, its ticket done), and its chats mid-turn interrupted after the move, as the act stop: their
  // turns' ends find no running item. A move refused after the close: the next poll finds its own PR closed and lands.
  // Its own PR changed since the read (one opened meanwhile): nothing, the next poll reads it.
  async function land(r: ItemRow, l: Exclude<Awaited<ReturnType<typeof landedOf>>, null | 'failed'>, dir: string) {
    if (settings.isMoved(r.project)) return // a set-url since the read: undecided till the human confirms
    const ok = () => {
      const now = get(r.project, r.key)
      return !cx.down
        && !halted(r.project)
        && now?.run === r.run
        && canMove(placeOf(now), 'window')
        && (store.prOf(now) ?? null) === l.url
        ? now
        : null
    }
    if (!ok()) return
    if (l.own) {
      const { f, cx } = forge(r.project, dir, settings.hostEnv().env)
      const closed = await f.close(cx, l.own, `landed in #${l.n}`).then(
        () => true,
        () => false,
      )
      if (!closed) return
    }
    const now = ok()
    if (!now) return
    const chats = mods().midChats(now)
    if (
      !transition(now, leads(now, 'merged', 'merge'), because('landedOutside', { n: l.n, sha: l.sha }), {
        merged_at: l.at,
        held_until: l.at + heldDaysOf(r.project) * 86_400_000,
        held_days: heldDaysOf(r.project),
        pr_base: l.base,
      })
    )
      return
    ticket(now, 'done')
    for (const s of chats) await sessions.interrupt({ session: s.id }).catch(() => {})
  }
  function prPoll() {
    if (cx.down) return
    for (const x of db.projects()) {
      const st = x.git && !cx.member.hubbed() && config(x.id)?.intake?.status // a hub's member: the hub places
      if (st) once(`intake\n${x.id}`, () => mods().intakePoll(x.id, st)) // a tracker outage: nothing enters
    }
    for (const r of store.unready()) if (!FP.test(r.key)) once(`regate\n${runKey(r)}`, () => mods().recheck(r))
    for (const x of db.projects())
      if (x.git && config(x.id))
        for (const r of store.itemsIn(x.id))
          if (notStarted(placeOf(r))) once(`sync\n${runKey(r)}`, () => mods().sync(r))
    const fetched: Fetched = new Map(),
      heads = new Map<string, Promise<string>>(), // a project's origin, once a poll
      logs: Reverts = new Map(),
      tags: Tags = new Map() // a project's tags, once a poll
    for (const r of [...store.queuedBlocked(), ...store.deadBlocked()])
      once(`blocks\n${runKey(r)}`, () => blocks(r, heads, fetched))
    // A held window follows heldDays as it is now: its end moves by the change (held_days: the length it has).
    store.reholdAll(heldDaysOf)
    for (const r of store.held()) once(runKey(r), () => held(r, heads, fetched, logs, tags))
    // Kept, its release still to come: looked for while it is recent.
    // ponytail: a release more than 30 days after the merge is never set; a release rule (DD-38) sets it itself.
    for (const r of store.keptSince(Date.now() - 30 * 86_400_000)) {
      const dir = db.project(r.project)?.path
      if (!dir) continue
      once(`release\n${runKey(r)}`, () => {
        const env = gitEnv()
        return fetchOf(dir, settings.remote(r.project), fetched, env).then((f) =>
          f.code === 0 ? releaseOf(r, dir, env, tags) : undefined,
        )
      })
    }
    // A run before pr whose work merged outside the line; one with its PR, after its own PR's state (below).
    for (const x of db.projects())
      if (x.git && config(x.id) && !halted(x.id))
        for (const r of store.itemsIn(x.id))
          if (!hasPr(placeOf(r)) && r.workspace && !isDoc(r) && canMove(placeOf(r), 'window'))
            once(`landed\n${runKey(r)}`, async () => {
              const l = await landedOf(r, x.path, heads)
              if (l && l !== 'failed') await mods().serial(r, () => land(r, l, x.path))
            })
    // Each PR's facts are read every poll; the head alone merges, the rest met wait for it (mergeHead: a stuck or held one
    // yields).
    const queue = mods().mergeQueue(),
      mergeHeads: Partial<Record<ProjectId, string>> = {}
    for (const { id } of db.projects())
      if (queue[id]) mergeHeads[id] = mergeHead(queue[id], (k) => whyOf(get(id, k)?.merge_why))
    for (const r of store.inPr()) {
      const dir = db.project(r.project)?.path
      if (!dir || !r.reason) continue
      void reviewsOf(r.project, r.key).catch(() => {}) // new rounds: its status says them
      void mods().serial(r, async () => {
        const h = settings.hostEnv(),
          m = config(r.project)?.merge // a rule: what its facts read too
        const { f, cx } = forge(r.project, dir, h.env)
        const v = await f.pr(cx, r.reason!, m ? 'merge' : 'poll').catch(() => null)
        if (v === null) return // the forge failed: the next poll
        const moved =
          v.state === 'open'
          && typeof v.headSha === 'string'
          && GIT_SHA.test(v.headSha)
          && v.headSha !== r.sha
          && !halted(r.project)
        // From the merge itself, not from when hostd saw it (a hostd down for days).
        const at = Date.parse(v.mergedAt ?? '') || Date.now()
        if (v.state === 'merged')
          return void (
            advance(r, 'merged', v.mergeSha !== null ? because('landed', { sha: v.mergeSha }) : null, {
              merged_at: at,
              held_until: at + heldDaysOf(r.project) * 86_400_000,
              held_days: heldDaysOf(r.project),
              pr_base: v.base || null,
            }) && ticket(r, 'done')
          )
        if (halted(r.project)) return // its own closed one too: landed or closed once the line resumes
        // git's origin off the approved one: no landing read, no merge, said as its wait till the human confirms
        if (settings.isMoved(r.project)) return mods().setWait(r, because('originChanged', {}))
        // Another PR from its branches merged: before a rereview of its own, and over its own closed unmerged.
        const l = await landedOf(r, dir, heads, v)
        if (l === 'failed') return // undecided: not closed on a failed read
        if (l) return land(r, l, dir)
        if (v.state === 'closed') return advance(r, 'closed', whyOf(r.why))
        const prBase = v.base ?? undefined
        if (moved && (await rereview(r, String(v.headSha), fetched, prBase))) return // moved: a sha
        if (v.state !== 'open') return
        if (mergeBy(r) && m && placeOf(r) === 'merge')
          await mods().mergeStep(r, m, v, dir, fetched, mergeHeads[r.project])
      })
    }
    for (const x of db.projects()) {
      const rel = x.git && config(x.id)?.release
      if (rel) once(`cut\n${x.id}`, () => cut(x.id, rel, heads, fetched))
    }
  }
  return {
    api: {
      reviews: (p: Params<'factory.reviews'>): Promise<FactoryReview[]> => reviewsOf(p.project, p.key.toUpperCase()),
      // [factory.release]: the human's sign-off on the candidate (cut).
      release_signoff(p: Params<'factory.release_signoff'>) {
        if (!db.project(p.project)) throw new Error(`no project ${p.project}`)
        const signed = p.sha.trim().toLowerCase()
        const cand = switches(p.project).rel?.cand
        store.putEvent(p.project, cand?.startsWith(signed) ? 'signed' : 'signed-other', signed, 'the human')
        flip(p.project, { signed, ...(switches(p.project).awaiting?.startsWith(signed) && { awaiting: undefined }) })
        setTimeout(prPoll)
        return {}
      },
    },
    acts: {
      // The key's newest held run: its item's, else one its key was enqueued again over (factory_runs).
      escape(it, { reason }) {
        const r = store.heldOf(it.project, it.key)
        if (!r || r.held_until! <= Date.now())
          throw new Error(
            `${it.key} is ${r ? 'past its held window' : placeOf(it)}; only a merged run or a document a role accepted, in its held window, escapes`,
          )
        decide(r, 'escaped', because('other', { text: reason.trim() }), { by: 'the human' })
      },
      settle(it) {
        const r = placeOf(it) === 'escaped' ? it : store.escapedRun(it.project, it.key)
        if (!r) throw new Error(`${it.key} has no escaped run to settle`)
        log(r, 'escaped', 'escaped', 'settled by the human', { by: 'the human' })
        flip(it.project, { blocking: (switches(it.project).blocking ?? []).filter((k) => k !== it.key) })
        setTimeout(prPoll)
      },
    } satisfies Partial<Effects>,
    comment,
    forge,
    fetchOf,
    headOf,
    pr,
    signoffOf: (project: ProjectId) => config(project)?.release?.signoff && switches(project).awaiting,
    ticket,
    decide,
    status,
    prPoll,
  }
}
