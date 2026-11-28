import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ttlCache } from '../cache.ts'
import { gh as GH, type GhLanded, type GhMerged } from '../external-schema.ts'
import {
  because,
  HostError,
  canMove,
  factOf,
  OFF_LINE,
  whyText,
  FACTORY_PROTECTED,
  mergeQueueOf,
  type FactoryMerge,
  type FactoryRelease,
  type FactoryItem,
  type FactoryVerdict,
  type FactoryWhy,
  type FactoryState,
  type Params,
  type FactoryReview,
  type ProjectId,
  SYNCED,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { acceptanceOf, blockerCleared, kindOfBody, type Ticket } from '../tickets.ts'
import { COMMENT_MAX, FP } from './factory-gate.ts'
import { tableOf } from './factory-line.ts'
import {
  blockerWhy,
  mergeBlockers,
  mergeHead,
  descOf,
  seatsOf,
  fastLines,
  heldOf,
  heldUntil,
  mergeFirstWait,
  releaseHeldOf,
  releaseNext,
  specOf,
  statusText,
  unready,
  isDoc,
  landedOutside,
  SHA,
} from './factory-policy.ts'
import { keysOf, said, whyOf, type By, type ItemRow, type RunRow, type TicketRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'
import { checkList, gh, prOpenReview, prReviews } from './gh.ts'
import { git, tryGit, worktreeDetach } from './git.ts'
import { limits } from './limits.ts'
import { runFile } from './proc.ts'
import { namedRun, runNamed } from './scripts.ts'

const REVIEWS_MS = 60_000 // factory.reviews asks GitHub at most once a minute per PR
const VERSION = /^v?\d+(\.\d+)+([\w.+-]*)$/
const isVersion = (x: string) => VERSION.test(x) && x.length <= 100 // a release's tag
// git in dir where the exit code and stderr matter; tryGit where only stdout does.
const gitRun = (dir: string, args: string[], env: Record<string, string>) =>
  runFile(['git', ...args], { cwd: dir, env, timeoutMs: 60_000 })
// sha checked out on its own, detached, for f: the project's own checkout is never touched. null: not checked out.
async function detached<T>(dir: string, sha: string, env: Record<string, string>, f: (wt: string) => Promise<T>) {
  const wt = mkdtempSync(join(tmpdir(), 'duckdock-release-'))
  try {
    return (await worktreeDetach(dir, wt, sha, env)) ? await f(wt) : null
  } finally {
    await tryGit(dir, ['worktree', 'remove', '--force', wt], env, 60_000)
  }
}
// The PR's own change at sha, against its merge base with base, as git patch-id has it; null: unread or empty. Two
// equal: one patch, as a base update that merged clean leaves it.
async function patchOf(dir: string, base: string, sha: string, env: Record<string, string>) {
  const mb = (await gitRun(dir, ['merge-base', base, sha], env)).stdout.trim()
  if (!SHA.test(mb)) return null
  const d = await gitRun(dir, ['diff', mb, sha], env)
  if (d.code !== 0 || !d.stdout) return null
  const p = await runFile(['git', 'patch-id', '--stable'], { cwd: dir, env, stdin: d.stdout, timeoutMs: 60_000 })
  return (p.code === 0 && p.stdout.split(' ')[0]) || null
}

// After the review: the PR, its reviews and its ticket's status comment, the merge, held windows, escapes, and
// the release cut.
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
    move,
    must,
    park,
    raw,
    released,
    sessions,
    set,
    settings,
    still,
    store,
    switches,
    tell,
    ticketOf,
    track,
    verdictOf,
  } = cx
  // factory.reviews: fresh, a PR URL read REVIEWS_MS ago at most; kept, an item's last rounds read (by project and key,
  // its current run's PR URL), shown through a gh failure. One a factory item: bounded by the items, never evicted.
  const fresh = ttlCache<true>(REVIEWS_MS, 500),
    kept = new Map<string, { url: string; v: FactoryReview[] }>()
  // The item's ticket follows it, on the side: a tracker failure is a log note, the item goes on.
  // ponytail: not persisted; a hostd stopped mid-call loses that move. A pending-moves table if that bites.
  const ticket = (r: ItemRow, state: 'started' | 'done') => {
    const c = config(r.project)
    if (!c || c.tracker === false) return // factory settings gone: the line no longer acts on the tracker
    const at = { ...r }
    void track(r.project, r.key, state).catch(
      (e) => void (!cx.down && log(at, at.state, at.state, `tracker: ${(e as Error)?.message ?? e}`)),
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
          merged: store.movedTo(r, 'merged'),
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
    const n = Number(/\/pull\/(\d+)$/.exec(url ?? '')?.[1]),
      w = r.workspace ? db.workspace(r.workspace) : null
    if (!n || !w) return []
    const k = `${project}\n${key}`,
      had = kept.get(k),
      hit = had && had.url === url ? had.v : undefined
    if (hit && fresh.get(url!)) return hit
    const h = settings.hostEnv()
    const rounds = await prReviews(w.dir, n, { ...h.env, ...settings.ghEnv(project) }).catch((e) =>
      hit ? null : Promise.reject(new Error(settings.redact(String(e?.message ?? e), h.secrets))),
    )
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
      const r = get(project, key),
        c = config(project)
      if (
        cx.down
        || !r
        || !c
        || c.tracker === false
        || (r.state === 'proposed' && !unready(r, whyOf(r.why)) && !store.fastOf(r).length)
        || r.state === 'deferred'
      )
        return
      // Its own comments move the ticket's updatedAt too: only a changed title or description is an edit. A failed read
      // keeps what the last one found.
      const v = r.ticket_at ? await ticketOf(project, key).catch(() => null) : null,
        run = `${k}\n${r.run}` // started: its run's own read
      if (v) edits.set(run, descOf(v) !== r.desc)
      const edited = edits.get(run) ?? false
      if (OFF_LINE.includes(r.state)) edits.delete(run) // off the line: no read follows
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
          (failing.add(k), log(r, r.state, r.state, `tracker: ${(e as Error)?.message ?? e}`))
      }
    })
    statuses.set(k, p)
    void p.then(() => statuses.get(k) === p && statuses.delete(k))
  }
  // A landed SHA's release: the first version tag (by version order) of the project that contains it, as fetched.
  const releaseOf = async (r: ItemRow, dir: string, env: Record<string, string>) => {
    if (r.release || !SHA.test(r.reason ?? '')) return
    const tag = (await tryGit(dir, ['tag', '--contains', r.reason!, '--sort=version:refname'], env, 30_000))
      ?.split('\n')
      .map((x) => x.trim())
      .find(isVersion)
    if (!tag || cx.down) return
    const n = store.setRelease(r, tag)
    if (n) (log(r, r.state, r.state, `released in ${tag}`), status(r.project, r.key))
  }
  // An open PR whose head is no longer the reviewed commit (a push after review, a force-push): the worktree is moved
  // to that head, and a new round reviews it (settle: a pass back to pr on the same PR, a fail to the builder); the same
  // patch on a new base keeps its review instead (carried). Moved only from a clean tree whose HEAD is the reviewed
  // commit or behind the head: no local work is lost. Else, and unreviewed lines on a new patch (no round to run
  // again), it waits on M2 with why logged once a head.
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
    if (!same && !seatsOf(r, c, false)) return false
    const k = `rereview\n${runKey(r)}\n${head}`,
      no = (why: string) => {
        if (!noted.has(k))
          log(
            r,
            'pr',
            'pr',
            `PR head ${head.slice(0, 12)} not reviewed: ${settings.redact(why, h.secrets).slice(0, 300)}`,
          )
        noted.add(k)
        return false
      }
    let st = await sessions.workspaceStatus({ id: r.workspace! })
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
      if (must(r.project, r.key).state !== 'pr' || halted(r.project)) return false
      const o = await gitRun(w.dir, ['reset', '--quiet', '--keep', head], env)
      if (o.code !== 0) return no(`git reset: ${o.stderr.trim() || `exit ${o.code}`}`)
      st = await sessions.workspaceStatus({ id: r.workspace! })
    }
    const now = must(r.project, r.key)
    if (cx.down || now.state !== 'pr' || now.run !== r.run || halted(r.project) || st.head?.sha !== head || st.dirty)
      return false
    if (same && now.sha === r.sha) {
      store.carryVerdicts(now, r.sha!, head)
      set(now, { sha: head, ...(now.signed === r.sha && { signed: head }), merge_wait: null, merge_why: null })
      log(now, 'pr', 'pr', whyText(because('carried', { sha: head.slice(0, 12) })))
      return true
    }
    move(now, 'reviewing', because('headMoved', { sha: head }), {
      ...mods().roundOf(now, c, st),
      merge_wait: null,
      merge_why: null,
      comment: null,
    })
    mods().viewsAt(now, 'accept')
    mods().again(now)
    return true
  }
  // The candidate SHA itself is pushed, never HEAD: a commit made since it was judged stays out of the PR. A halt or
  // park during the push stops it short of the PR; step tries again once the item is back.
  async function pr(r: ItemRow, v?: FactoryVerdict) {
    const from: FactoryState = r.state
    const w = db.workspace(r.workspace!)
    if (!w?.branch) return park(r, because('noBranch', {}))
    if (!r.sha) return park(r, because('noSha', {}))
    // git's origin is not the approved one (an agent's set-url): no push, no PR there till the human confirms it; the
    // human's To PR of an item parked so is refused, said why
    const to = settings.pushUrl(r.project)
    if (!to) {
      if (from === 'waiting-human') throw new HostError('refused', whyText(because('originChanged', {})))
      return park(r, because('originChanged', {}))
    }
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
    if (from === 'waiting-human' ? must(r.project, r.key).state !== from : !still(r, from)) return // the human's: no limit holds it
    // The run's own PR already (rereview: its head moved, reviewed again): the same PR, no gh pr create.
    const had = store.prOf(r)
    // An open PR of the branch already (made outside the line, or by an earlier run): the push above is on it, adopted.
    // Its URL is the one gh names after "already exists:", never looked up: a lookup by branch name can find a fork's or
    // another base's.
    const out: string =
      had
      ?? (await gh(
        w.dir,
        ['pr', 'create', '--draft', '--fill', '--head', w.branch, ...settings.ghRepo(r.project)],
        h.env,
      )
        .catch((e) => {
          const url = /already exists:\s*\n\s*(https:\/\/\S+)/.exec(e?.stderr ?? '')?.[1]
          if (!url) throw e
          return url
        })
        .catch((e) => Promise.reject(new Error(settings.redact(String(e?.message ?? e), h.secrets)))))
    const url = out.trim().split('\n').findLast(Boolean)
    move(r, 'pr', url ? because('pr', { url, n: /\/pull\/(\d+)$/.exec(url)?.[1] ?? '' }) : null, {
      comment: v ? tableOf(v) : null,
    })
    if (v) setTimeout(() => void mods().serial(r, () => comment(r))) // a new act: the halt is looked at again first
  }
  // The reviewer's table on a pr item's PR, as stored now, unless halted. A gh failure is a log note; the PR stands
  // without its table.
  async function comment(at: ItemRow) {
    const r = get(at.project, at.key)
    if (r?.state !== 'pr' || !r.comment || halted(r.project)) return
    const h = settings.hostEnv(),
      body: string = r.comment!
    set(r, { comment: null }) // once: a failure is not retried
    await gh(db.workspace(r.workspace!)!.dir, ['pr', 'comment', r.reason!, '--body', body], {
      ...h.env,
      ...settings.ghEnv(r.project),
    }).catch((e) => log(r, 'pr', 'pr', `pr comment: ${settings.redact(String(e?.message ?? e), h.secrets)}`))
  }
  // An item in pr follows its PR, as GitHub has it: merged (with the landed SHA) or closed unmerged. reason: its URL.
  // gh failing (missing, logged out, offline) leaves it in pr till a later poll. A merged one is held: a revert of its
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
    const now = get(r.project, r.key),
      sha = SHA.test(r.reason ?? '') ? r.reason : null // merged's: the landed SHA
    const lesson = () =>
      to === 'escaped'
      && void mods().lessonFrom(
        r,
        'escaped',
        `escaped: ${reason ?? 'reverted'}`,
        sha ? { dir: db.project(r.project)?.path, args: ['show', '--shortstat', '--format=', sha] } : null,
      )
    if (now && now.run === r.run) {
      if (!canMove(now.state, to)) return
      if (now.report) log(now, now.state, now.state, 'report closed (escaped)') // nothing left to see
      raw.transaction(
        () => (
          move(now, to, why, now.report ? { report: 0 } : {}, w),
          mods().credit(now, to === 'kept' ? 'helped' : 'harmed')
        ),
      )()
      return void lesson()
    }
    if (!canMove(r.state, to)) return
    if (
      raw.transaction(() => {
        if (!store.setRunState(r, to)) return false
        log(r, r.state, to, reason, w)
        mods().indexEnd(r, to, reason)
        mods().credit(r, to === 'kept' ? 'helped' : 'harmed')
        return true
      })()
    )
      lesson()
  }
  type Fetched = Map<string, Promise<{ code: number | null; stderr: string }>>
  // A project's remote fetched, and its default branch read, once a poll (fetched, heads: by dir).
  // o: the project's remote (settings.remote).
  const fetchOf = (dir: string, o: string, fetched: Fetched, env: Record<string, string>) =>
    fetched.get(dir) ?? fetched.set(dir, gitRun(dir, ['fetch', '--quiet', o], env)).get(dir)!
  const headOf = (dir: string, o: string, heads: Map<string, Promise<string>>, env: Record<string, string>) =>
    heads.get(dir)
    ?? heads
      .set(
        dir,
        tryGit(dir, ['ls-remote', '--symref', o, 'HEAD'], env, 60_000).then(
          (o) => /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(o ?? '')?.[1] ?? 'HEAD',
        ),
      )
      .get(dir)!
  // A branch's reverts, read once a poll for all its held runs (by dir and branch): heldOf matches each run's SHA.
  type Reverts = Map<string, ReturnType<typeof gitRun>>
  async function held(r: ItemRow | RunRow, heads: Map<string, Promise<string>>, fetched: Fetched, logs: Reverts) {
    const dir = db.project(r.project)?.path
    if (!dir || settings.isMoved(r.project)) return // git's origin off the approved one: undecided till confirmed
    let reverts: string | null = null
    if (SHA.test(r.reason ?? '')) {
      const h = settings.hostEnv(),
        env = gitEnv(h)
      // Undecided till origin is fetched and its history read: a stale or unreadable one would keep a reverted item.
      const failed = (what: string, o: { code: number | null; stderr: string }) => {
        if (!noted.has(runKey(r)))
          log(
            r,
            'merged',
            'merged',
            `held check: ${what}: ${settings.redact(o.stderr.trim() || `exit ${o.code}`, h.secrets).slice(0, 300)}`,
          )
        noted.add(runKey(r))
      }
      const rm = settings.remote(r.project)
      const f = await fetchOf(dir, rm, fetched, env)
      if (f.code !== 0) return failed('git fetch', f)
      if ('release' in r) await releaseOf(r, dir, env) // the item's row, not factory_runs'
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
        if (now?.state === 'queued' && now.run === r.run && now.reason !== whyText(why))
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
        const sha = store.movedTo(b, 'merged')
        if (!dir || !SHA.test(sha ?? '')) {
          why.set(k, `${b.state}, no landed SHA`)
          continue
        }
        const o = settings.remote(r.project)
        if ((await fetchOf(dir, o, fetched, env)).code !== 0) {
          why.set(k, `${b.state}, ${o} not fetched`)
          continue
        }
        const here = await tryGit(dir, ['symbolic-ref', '--short', '-q', 'HEAD'], env, 60_000)
        const base =
          here && (await gitRun(dir, ['rev-parse', '-q', '--verify', `refs/remotes/${o}/${here}`], env)).code === 0
            ? here
            : await headOf(dir, o, heads, env)
        if ((await gitRun(dir, ['merge-base', '--is-ancestor', sha!, `${o}/${base}`], env)).code !== 0)
          why.set(k, `${b.state}, not in ${o}/${base}`)
        else if (settings.isMoved(r.project)) why.set(k, whyText(because('originChanged', {}))) // a set-url since
      }
    }
    let now = get(r.project, r.key)
    const parked = now?.state === 'waiting-human' && whyOf(now.why)?.code === 'blockerDead'
    if (
      cx.down
      || !now
      || now.run !== r.run
      || (now.state !== 'queued' && !parked)
      || !now.blocked
      || now.blocked_by !== r.blocked_by
    )
      return
    if (dead) return parked ? undefined : park(now, dead)
    // Parked for a dead blocker that is not dead any more (done or unlinked in the tracker, back on the line): queued
    // again by itself, still blocked; what follows clears it or says what it waits for.
    if (parked)
      (move(now, 'queued', because('blockerBack', { keys: keys.join(', ') || 'none' })), (now = must(r.project, r.key)))
    try {
      mods().cycleOf(r.project, r.key, keys)
    } catch (e) {
      return park(now, because('cycle', { text: (e as Error).message }))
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
        set(now, { blocked: 0, ...said(null), blocked_by: by }),
        void setTimeout(mods().tick)
      )
    const wait = because('blockers', { keys: [...why].map(([k, w]) => `${k} (${w})`).join(', ') })
    if (whyText(wait) !== now.reason || by !== now.blocked_by) store.setBlockers(now.project, now.key, wait, by) // no updated_at: the item did not move
  }
  // [factory.merge]'s facts on a pr item, in order (protocol.ts FactoryMerge): the first missing one, as its ticket
  // shows it, else null. v: GitHub's view of its PR now. None is read from an agent's text.
  async function mergeWait(
    r: ItemRow,
    m: FactoryMerge,
    v: GhMerged,
    dir: string,
    env: Record<string, string>,
  ): Promise<FactoryWhy | null> {
    const at = r.sha?.slice(0, 12) ?? '?',
      c = config(r.project)
    // M1's pass is this round's last seat's: an earlier seat's pass is not every reviewer's (a human resolve past a
    // later seat), nor is an earlier round's
    const last = Math.max(0, seatsOf(r, c!, false) - 1)
    const head = mergeFirstWait(r.sha, verdictOf(r, r.round, last), v.headRefOid, checkList(v.statusCheckRollup))
    if (head) return head
    const sha = r.sha!
    const pr = whyOf(r.why)
    const o = await prOpenReview(dir, Number(pr?.code === 'pr' ? pr.args.n : NaN), env).catch(
      (e) => `${(e as Error)?.message ?? e}`,
    )
    if (typeof o === 'string') return because('M4unread', { text: o })
    if (o.unresolved) return because('M4', { n: o.unresolved })
    if (o.changes.includes(sha)) return because('M4changes', { sha: at })
    if (r.signed !== sha) {
      const hit = await mods().touched(
        r,
        r.base ?? db.workspace(r.workspace!)?.baseBranch,
        sha,
        c?.protected ?? FACTORY_PROTECTED,
      )
      if (hit?.code === 'protected') return because('M5', { paths: hit.args.paths!, sha: at })
      if (hit) return because('M5unlisted', { sha: at })
      if (m.signoff === 'always') return because('M6', { sha: at })
    }
    let links: Ticket[] = []
    if (!FP.test(r.key)) {
      // an FP-<n> has no ticket: its run's text is all there is
      const t = await ticketOf(r.project, r.key).catch((e) => `${(e as Error)?.message ?? e}`)
      if (!t || typeof t === 'string') return because('M7', { text: t ?? "not in the repo's mapped tracker here" })
      if (specOf(kindOfBody(t.body), acceptanceOf(t.body)) !== r.spec) return because('M7changed', {})
      if (t.ticket.category === 'canceled') return because('M8', {})
      links = t.blockedBy ?? []
    }
    const keys = [...new Set([...keysOf(r.blocked_by), ...links.map((x) => x.key.toUpperCase())])]
    const held = mergeBlockers(keys, new Map(keys.map((k) => [k, get(r.project, k)])), links)
    if (held.length) return because('blockers', { keys: held.join(', ') })
    if (v.mergeable !== 'MERGEABLE') return because('M9', { state: String(v.mergeable ?? 'unknown').toLowerCase() })
    return null
  }
  // Its rule's facts all met and it heads its project's queue (head): ready, then merged at its sha alone; GitHub's merge then comes in as any (prPoll). Not met:
  // its ticket says which fact it waits for. A gh failure: said so, tried again at the next poll.
  async function mergeStep(r: ItemRow, m: FactoryMerge, v: GhMerged, dir: string, fetched: Fetched, head?: string) {
    const h = settings.hostEnv(),
      ge = { ...h.env, ...settings.ghEnv(r.project) },
      err = (e: unknown) => settings.redact(String((e as Error)?.message ?? e), h.secrets).slice(0, 300)
    // its args redacted: an error's or the tracker's text may hold a secret
    const redacted = (w: FactoryWhy): FactoryWhy => ({
      code: w.code,
      args: Object.fromEntries(
        Object.entries(w.args).map(([k, x]) => [k, typeof x === 'string' ? settings.redact(x, h.secrets) : x]),
      ),
    })
    let wait = await mergeWait(r, m, v, dir, ge).then(
      (w) => w && redacted(w),
      (e) => because('ghWait', { text: err(e) }),
    )
    // The head alone moves its branch: a conflict goes to its builder, a clean one behind the base is updated (a
    // merge commit; its new head is rereview's, which keeps the review on the same patch).
    const base =
        (typeof v.baseRefName === 'string' && v.baseRefName)
        || r.base
        || db.workspace(r.workspace!)?.baseBranch
        || 'main',
      mine = !head || head === r.key
    if (mine && wait?.code === 'M9' && wait.args.state === 'conflicting') return conflict(r, base)
    if (mine && !wait && (await behind(dir, settings.remote(r.project), base, r.sha!, fetched))) {
      wait = await gh(dir, ['pr', 'update-branch', r.reason!, ...settings.ghRepo(r.project)], ge).then(
        () => because('updating', { base }),
        (e) => because('ghFailed', { text: err(e) }),
      )
    }
    if (mine && !wait && m.test?.length) wait = await baseTest(r, m.test, dir)
    if (!wait && head && head !== r.key) wait = because('mergeQueue', { key: head })
    if (!wait && must(r.project, r.key).state === 'pr' && !halted(r.project)) {
      try {
        if (v.isDraft !== false) await gh(dir, ['pr', 'ready', r.reason!], ge)
        await gh(
          dir,
          [
            'pr',
            'merge',
            r.reason!,
            '--squash',
            '--match-head-commit',
            r.sha!,
            ...(m.admin ? ['--admin'] : []),
            ...settings.ghRepo(r.project),
          ],
          ge,
        )
        log(r, 'pr', 'pr', `merged by rule at ${r.sha}`, { by: 'rule merge' })
      } catch (e) {
        wait = because('ghFailed', { text: err(e) })
      }
    }
    setWait(r, wait)
  }
  // [factory.merge] test on the head's sha, on the base's head now (behind said so first): once a sha, in a checkout of
  // its own after the setup. null: passed; M3test: failed; a checkout that failed: tried at the next poll. Kept by the
  // sha, the project and all the run executes (namedRun: shell, commands, cwds; each step's env as it resolves now, a
  // failure to resolve as its text), hashed: the env holds secrets. runNamed still resolves each step's env as it starts.
  const tested = ttlCache<Promise<FactoryWhy | null | undefined>>(86_400_000, 500)
  const baseTest = async (r: ItemRow, names: string[], dir: string) => {
    const sha = r.sha!,
      at = sha.slice(0, 12)
    const envOf = (secrets: boolean) => {
      try {
        return Object.entries(settings.scriptEnv(r.project, secrets).env).sort(([a], [b]) => (a < b ? -1 : 1))
      } catch (e) {
        return String((e as Error)?.message ?? e)
      }
    }
    const run = namedRun(settings, r.project, names, true)
    const steps = run.steps.map((s) => [s.name, s.command, s.cwd, envOf(s.secrets)])
    const k = createHash('sha256')
      .update(JSON.stringify([sha, r.project, run.shell, steps]))
      .digest('hex')
    const w = await tested.once(k, undefined, async () => {
      const o = await detached(dir, sha, gitEnv(), (wt) =>
        runNamed(settings, r.project, names, wt, limits.factoryCheckMs, true),
      )
      if (!o) return undefined
      log(r, 'pr', 'pr', o.failed ? `test on the base failed at ${at}` : `test on the base passed at ${at}`)
      return o.failed ? because('M3test', { sha: at, how: `${o.failed.name}: ${o.failed.how}` }) : null
    })
    if (w === undefined) tested.delete(k)
    return w ?? null
  }
  // sha lacks the remote's base head; a failed fetch or read: not behind (the merge's own check is GitHub's).
  async function behind(dir: string, o: string, base: string, sha: string, fetched: Fetched) {
    const g = gitEnv()
    if ((await fetchOf(dir, o, fetched, g)).code !== 0) return false
    return (await gitRun(dir, ['merge-base', '--is-ancestor', `${o}/${base}`, sha], g)).code === 1
  }
  // Its PR conflicts with the base: back to its builder, who merges the base in (forward only: the PR's branch is
  // pushed without force), then the line checks and reviews it again. No builder chat: the human's.
  async function conflict(r: ItemRow, base: string) {
    const why = because('conflict', { base }),
      s = mods().chat(r)
    if (!s) return park(r, why)
    move(r, 'working', why, { merge_wait: null, merge_why: null })
    const o = settings.remote(r.project)
    await mods().send(
      r,
      s.id,
      `duckdock factory: your PR conflicts with ${o}/${base}. Fetch, then merge ${o}/${base} into this branch (a merge, not a rebase: the branch only moves forward), resolve the conflicts, run the checks, commit, leave the tree clean, then stop.`,
      'rework',
    )
  }
  // A merge wait's code: its fact (M1–M9), or a failure's kind (ghFailed, ghWait); else its text (the merge queue's).
  const waitCode = (w: FactoryWhy | null) => w && (factOf(w) ?? (w.code === 'mergeQueue' ? whyText(w) : w.code))
  const setWait = (r: ItemRow, wait: FactoryWhy | null) => {
    const now = get(r.project, r.key)
    if (!cx.down && now?.state === 'pr' && now.run === r.run && now.merge_wait !== (wait && whyText(wait))) {
      store.setMergeWait(r.project, r.key, wait) // no updated_at: the item did not move
      // a note of the journal's once its code changes: an error's text differs every poll
      if (wait && waitCode(wait) !== waitCode(whyOf(now.merge_why))) log(r, 'pr', 'pr', whyText(wait))
      status(r.project, r.key)
    }
  }
  // By project with a [factory.merge] rule: its PRs in merge order (protocol.ts mergeQueueOf).
  const mergeQueue = () => {
    const all = mergeQueueOf(store.inPr(), (r) => r.created_at),
      q: typeof all = {}
    for (const x of db.projects()) if (all[x.id] && config(x.id)?.merge) q[x.id] = all[x.id]
    return q
  }

  // [factory.release]'s facts on the project's candidate, origin's default branch head (protocol.ts FactoryRelease), in
  // order: R1 a line run landed since the last version tag; R2 none of them escaped, nor any since the tag, unless
  // settled (factory.settle, or a later run of its key merged); R3 the candidate still origin's head, its worktree clean;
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
    const read = (args: string[]) => tryGit(dir, args, env, 60_000) // null: failed, nothing decided
    const o = settings.remote(project)
    if ((await fetchOf(dir, o, fetched, env)).code !== 0) return
    const base = await headOf(dir, o, heads, env),
      cand = await read(['rev-parse', '-q', '--verify', `refs/remotes/${o}/${base}^{commit}`])
    if (!cand || !SHA.test(cand)) return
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
              .filter((x): x is ItemRow | RunRow => !!x && x.state === 'escaped' && !cleared(x))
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
    const clean = async (wt: string) => (await tryGit(wt, ['status', '--porcelain'], env, 60_000)) === '' // unread: not clean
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
    await tryGit(dir, ['fetch', '--quiet', '--tags', o], env, 60_000)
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
        (log(x, x.state, x.state, `released in ${made} by rule`, { by: 'rule release' }), status(project, x.key))
    }
  }
  // Its work merged outside the line (DD-150): a PR from the workspace's branch or from its own PR's head, not its own,
  // into the base, since the run started. pr: its own PR as prPoll read it; else read here. Read only: null, none;
  // 'failed', gh failed (undecided: the next poll's).
  async function landedOf(
    r: ItemRow,
    dir: string,
    heads: Map<string, Promise<string>>,
    pr?: Pick<GhMerged, 'state' | 'headRefName'>,
  ) {
    if (settings.isMoved(r.project)) return 'failed' // git's origin unapproved: undecided till confirmed
    const start = store.runStart(r)
    if (start === null) return null
    const h = settings.hostEnv(),
      ge = { ...h.env, ...settings.ghEnv(r.project) },
      own = store.prOf(r) ?? null
    if (own && !pr) {
      const out = await gh(dir, ['pr', 'view', own, '--json', 'state,headRefName'], ge).catch(() => null)
      if (out === null) return 'failed'
      pr = parse(GH.merged, JSON.parse(out), 'gh pr view')
    }
    const prs: GhLanded[] = []
    for (const b of new Set([db.workspace(r.workspace!)?.branch, pr?.headRefName])) {
      if (!b) continue
      const out = await gh(
        dir,
        [
          'pr',
          'list',
          '--head',
          b,
          '--state',
          'merged',
          '--json',
          'number,mergeCommit,mergedAt,baseRefName,isCrossRepository',
          ...settings.ghRepo(r.project),
        ],
        ge,
      ).catch(() => null)
      if (out === null) return 'failed'
      prs.push(...parse(GH.landed, JSON.parse(out), 'gh pr list'))
    }
    if (!prs.length) return null
    const base = await headOf(dir, settings.remote(r.project), heads, gitEnv(h))
    if (base === 'HEAD') return 'failed' // origin's default branch unread (headOf's fallback): undecided
    const hit = landedOutside(prs, Number(/\/pull\/(\d+)$/.exec(own ?? '')?.[1]) || null, base, start)
    return hit && { ...hit, base, url: own, own: pr?.state === 'OPEN' ? own : null } // url: its own PR, as read
  }
  // Its own open PR closed first (a failure: the next poll's, the item stays); then merged as its own PR's merge would
  // be (held from the merge, its ticket done), and its chats mid-turn interrupted after the move, as factory.stop: their
  // turns' ends find no running item. A move refused after the close: the next poll finds its own PR closed and lands.
  // Its own PR changed since the read (one opened meanwhile): nothing, the next poll reads it.
  async function land(r: ItemRow, l: Exclude<Awaited<ReturnType<typeof landedOf>>, null | 'failed'>, dir: string) {
    if (settings.isMoved(r.project)) return // a set-url since the read: undecided till the human confirms
    const ok = () => {
      const now = get(r.project, r.key)
      return !cx.down
        && !halted(r.project)
        && now?.run === r.run
        && canMove(now.state, 'merged')
        && (store.prOf(now) ?? null) === l.url
        ? now
        : null
    }
    if (!ok()) return
    if (l.own) {
      const closed = await gh(dir, ['pr', 'close', l.own, '--comment', `landed in #${l.n}`], {
        ...settings.hostEnv().env,
        ...settings.ghEnv(r.project),
      }).then(
        () => true,
        () => false,
      )
      if (!closed) return
    }
    const now = ok()
    if (!now) return
    const chats = mods().midChats(now)
    move(now, 'merged', because('landedOutside', { n: l.n, sha: l.sha }), {
      merged_at: l.at,
      held_until: l.at + heldDaysOf(r.project) * 86_400_000,
      held_days: heldDaysOf(r.project),
      pr_base: l.base,
    })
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
          if (SYNCED.includes(r.state)) once(`sync\n${runKey(r)}`, () => mods().sync(r))
    const fetched: Fetched = new Map(),
      heads = new Map<string, Promise<string>>(), // a project's origin, once a poll
      logs: Reverts = new Map()
    for (const r of [...store.queuedBlocked(), ...store.deadBlocked()])
      once(`blocks\n${runKey(r)}`, () => blocks(r, heads, fetched))
    // A held window follows heldDays as it is now: its end moves by the change (held_days: the length it has).
    store.reholdAll(heldDaysOf)
    for (const r of store.held()) once(runKey(r), () => held(r, heads, fetched, logs))
    // Kept, its release still to come: looked for while it is recent.
    // ponytail: a release more than 30 days after the merge is never set; a release rule (DD-38) sets it itself.
    for (const r of store.keptSince(Date.now() - 30 * 86_400_000)) {
      const dir = db.project(r.project)?.path
      if (!dir) continue
      once(`release\n${runKey(r)}`, () => {
        const env = gitEnv()
        return fetchOf(dir, settings.remote(r.project), fetched, env).then((f) =>
          f.code === 0 ? releaseOf(r, dir, env) : undefined,
        )
      })
    }
    // A run before pr whose work merged outside the line; a pr item's, after its own PR's state (below).
    for (const x of db.projects())
      if (x.git && config(x.id) && !halted(x.id))
        for (const r of store.itemsIn(x.id))
          if (r.state !== 'pr' && r.workspace && !isDoc(r) && canMove(r.state, 'merged'))
            once(`landed\n${runKey(r)}`, async () => {
              const l = await landedOf(r, x.path, heads)
              if (l && l !== 'failed') await mods().serial(r, () => land(r, l, x.path))
            })
    // Each PR's facts are read every poll; the head alone merges, the rest met wait for it (mergeHead: a stuck one yields).
    const queue = mergeQueue(),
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
        const out = await gh(
          dir,
          [
            'pr',
            'view',
            r.reason!,
            '--json',
            `state,mergeCommit,mergedAt,baseRefName,headRefName,headRefOid${m ? ',isDraft,mergeable,statusCheckRollup' : ''}`,
          ],
          { ...h.env, ...settings.ghEnv(r.project) },
        ).catch(() => null)
        if (out === null) return // gh failed: the next poll
        const v = parse(GH.merged, JSON.parse(out), 'gh pr view') // unreadable: serial's error path, as a bad JSON
        const moved =
          v.state === 'OPEN'
          && typeof v.headRefOid === 'string'
          && SHA.test(v.headRefOid)
          && v.headRefOid !== r.sha
          && !halted(r.project)
        // From the merge itself, not from when hostd saw it (a hostd down for days).
        const at = Date.parse(v.mergedAt ?? '') || Date.now()
        if (v.state === 'MERGED')
          return void (
            move(
              r,
              'merged',
              typeof v.mergeCommit?.oid === 'string' ? because('landed', { sha: v.mergeCommit.oid }) : null,
              {
                merged_at: at,
                held_until: at + heldDaysOf(r.project) * 86_400_000,
                held_days: heldDaysOf(r.project),
                pr_base: typeof v.baseRefName === 'string' && v.baseRefName ? v.baseRefName : null,
              },
            ),
            ticket(r, 'done')
          )
        if (halted(r.project)) return // its own closed one too: landed or closed once the line resumes
        // git's origin off the approved one: no landing read, no merge, said as its wait till the human confirms
        if (settings.isMoved(r.project)) return setWait(r, because('originChanged', {}))
        // Another PR from its branches merged: before a rereview of its own, and over its own closed unmerged.
        const l = await landedOf(r, dir, heads, v)
        if (l === 'failed') return // undecided: not closed on a failed read
        if (l) return land(r, l, dir)
        if (v.state === 'CLOSED') return move(r, 'closed', whyOf(r.why))
        const prBase = typeof v.baseRefName === 'string' ? v.baseRefName : undefined
        if (moved && (await rereview(r, String(v.headRefOid), fetched, prBase))) return // moved: a sha
        if (v.state !== 'OPEN') return
        if (m) await mergeStep(r, m, v, dir, fetched, mergeHeads[r.project])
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
      // The key's newest held run: its item's, else one its key was enqueued again over (factory_runs). Returns the item.
      escape(p: Params<'factory.escape'>): FactoryItem {
        const it = must(p.project, p.key.toUpperCase())
        const r = store.heldOf(it.project, it.key)
        if (!r || r.held_until! <= Date.now())
          throw new Error(
            `${it.key} is ${r ? 'past its held window' : it.state}; only a merged run or a document a role accepted, in its held window, escapes`,
          )
        decide(r, 'escaped', because('other', { text: p.reason.trim() }), { by: 'the human' })
        return mods().view(must(it.project, it.key))
      },
      // [factory.release]'s human facts (cut): a sign-off on the candidate, an escaped run settled.
      release_signoff(p: Params<'factory.release_signoff'>) {
        if (!db.project(p.project)) throw new Error(`no project ${p.project}`)
        const signed = p.sha.trim().toLowerCase()
        const cand = switches(p.project).rel?.cand
        store.putEvent(p.project, cand?.startsWith(signed) ? 'signed' : 'signed-other', signed, 'the human')
        flip(p.project, { signed, ...(switches(p.project).awaiting?.startsWith(signed) && { awaiting: undefined }) })
        setTimeout(prPoll)
        return {}
      },
      settle(p: Params<'factory.settle'>): FactoryItem {
        const it = must(p.project, p.key.toUpperCase())
        const r = it.state === 'escaped' ? it : store.escapedRun(it.project, it.key)
        if (!r) throw new Error(`${it.key} has no escaped run to settle`)
        log(r, 'escaped', 'escaped', 'settled by the human', { by: 'the human' })
        flip(it.project, { blocking: (switches(it.project).blocking ?? []).filter((k) => k !== it.key) })
        setTimeout(prPoll)
        return mods().view(must(it.project, it.key))
      },
    },
    comment,
    headOf,
    mergeQueue,
    pr,
    ticket,
    decide,
    status,
    prPoll,
  }
}
