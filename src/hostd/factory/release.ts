// After the review: the PR, its reviews and its ticket's status comment, held windows and escapes. The
// merge is factory/merge.ts's, the release cut factory/cut.ts's.
import { existsSync } from 'node:fs'

import { builtIn } from '../../agents.ts'
import type { ForgeLanded, ForgePr } from '../../forges/forges.ts'
import { ttlCache } from '../../lib/cache.ts'
import { Duration } from '../../lib/time.ts'
import { GIT_SHA, git, gitLimits, gitRun, tryGit } from '../../node/git.ts'
import { runFile } from '../../node/proc.ts'
import {
  originKey,
  because,
  atGate,
  HostError,
  canMove,
  whyText,
  type FactoryVerdict,
  type FactoryWhy,
  type Params,
  type Result,
  type FactoryReview,
  type ProjectId,
  prNumber,
  placeOf,
  notStarted,
  hasPr,
  hasWindow,
  isJudging,
  type Place,
  isOffLine,
  midTurn,
  type Session,
  type SessionId,
  HUMAN_BY,
} from '../../protocol.ts'
import { KEY } from '../../schema/params/base.ts'
import { issueTracker } from '../../trackers/shared.ts'
import { blockerCleared, COMMENT_MAX, type Ticket } from '../../trackers/tickets.ts'
import { human } from '../sessions/approval-review.ts'
import type { Effects } from './acts.ts'
import type { Ctx, Deps } from './factory.ts'
import { blockerWhy } from './policy/merge.ts'
import { descOf, statusText, unready, FP, type FactoryConfig } from './policy/policy.ts'
import { heldOf, landedOutside, windowEnd } from './policy/release.ts'
import { tableOf } from './policy/verdict.ts'
import { isDoc } from './store/rows.ts'
import {
  keysOf,
  said,
  wentAt,
  whyOf,
  type By,
  type ItemPatch,
  type ItemRow,
  type RunRow,
  type TicketRow,
} from './store/store.ts'

const REVIEWS_MS = Duration.Minute // factory.reviews asks GitHub at most once a minute per PR
const VERSION = /^v?\d+(\.\d+)+([\w.+-]*)$/
export const isVersion = (x: string) => VERSION.test(x) && x.length <= 100 // a release's tag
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
export function createRelease(cx: Deps, mods: () => Ctx) {
  const {
    bindings,
    chat,
    current,
    config,
    db,
    get,
    gitEnv,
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
    released,
    sessions,
    patch,
    settings,
    apply,
    store,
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
      (e) => void (!cx.down && logHere(at, `tracker: ${(e as Error)?.message ?? e}`)),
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
          heldUntil: r.merged_at && windowEnd(r.merged_at, config(r.project)),
          runs: store.runStates(r.project, r.key),
          why: whyOf(r.why),
        }),
      )
      .slice(0, COMMENT_MAX)
  // The review rounds on the PR of the item's current run (its log's move to pr names the URL): GitHub's reviews, each
  // round's changed paths since the previous round's sha by git in the project's checkout. Cached REVIEWS_MS by URL;
  // GitHub failing, the last rounds read, if any. Rounds changed since the last read: the status comment says them.
  const reviewsOf = async (project: ProjectId, key: string): Promise<FactoryReview[]> => {
    const r = must(project, key)
    const url = store.prOf(r)
    const n = prNumber(url),
      dir = db.project(project)?.path // not its worktree: that may be archived
    if (!n || !dir) return []
    const k = `${project}\n${key}`,
      had = kept.get(k),
      hit = had && had.url === url ? had.v : undefined
    if (hit && fresh.get(url!)) return hit
    const h = settings.hostEnv()
    const { f, cx } = forge(project, dir, h.env)
    const rounds = await f
      .reviews(cx, n)
      .catch((e) => (hit ? null : Promise.reject(new Error(settings.redact(String(e?.message ?? e), h.secrets)))))
    if (!rounds) return hit!
    const v: FactoryReview[] = []
    for (const x of rounds) {
      const prev = v.at(-1)?.sha
      const changed =
        prev && x.sha
          ? await git(dir, ['diff', '--name-only', `${prev}..${x.sha}`]).then(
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
      if (!r || !c || c.tracker === false || (atGate(placeOf(r)) && !unready(r, whyOf(r.why)))) return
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
        if (!cx.down && !failing.has(k)) (failing.add(k), logHere(r, `tracker: ${(e as Error)?.message ?? e}`))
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
  const tagsLooked = ttlCache<string>(31 * Duration.Day, Infinity, performance.now, true)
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
    if (n) (logHere(r, because('released', { tag })), status(r.project, r.key))
  }
  // The review of was's sha holds at head, the same patch: false when the item moved meanwhile.
  function carry(was: ItemRow, head: string) {
    const now = current(was)
    if (!now || halted(was.project) || now.sha !== was.sha) return false
    store.carryVerdicts(now, was.sha!, head)
    patch(now, {
      sha: head,
      check_out: null,
      ...(now.went && { went: wentAt(now.went, was.sha, head) }),
      ...(now.signed === was.sha && { signed: head }),
      merge_why: null,
    })
    logHere(now, because('carried', { sha: head.slice(0, 12) }))
    return true
  }
  // An open PR whose head is no longer the reviewed commit (a push after review, a force-push): the worktree is moved
  // to that head, and the line judges it from its first judging step (settle: a pass back to pr on the same PR, a fail to the builder); the same
  // patch on a new base keeps its review instead (carried). Moved only from a clean tree whose HEAD is the reviewed
  // commit or behind the head: no local work is lost. With its worktree gone, the same patch is carried,
  // read in the project's checkout (one object store); for another patch an archived workspace is restored. Else, and new lines that no step of its line judges, it waits on M2 with why logged once a head.
  async function rereview(r: ItemRow, head: string, fetched: Fetched, prBase?: string) {
    const w = db.workspace(r.workspace!),
      c = config(r.project),
      dir = db.project(r.project)?.path
    if (!dir || !c || isDoc(r)) return false
    const h = settings.hostEnv(),
      env = gitEnv(h)
    const k = `rereview\n${runKey(r)}\n${head}`,
      no = (why: string) => {
        if (!noted.has(k))
          logHere(r, `PR head ${head.slice(0, 12)} not reviewed: ${settings.redact(why, h.secrets).slice(0, 300)}`)
        noted.add(k)
        return false
      }
    const rm = settings.remote(r.project)
    // A head that the item's commit holds already, with the branch at that commit: the forge still says the head before
    // the line's own push. The next poll reads it again. A branch really put back to an older commit is judged.
    if (r.sha && w?.branch && (await gitRun(dir, ['merge-base', '--is-ancestor', head, r.sha], env)).code === 0) {
      const tip = await tryGit(dir, ['ls-remote', rm, `refs/heads/${w.branch}`], env, gitLimits.callMs)
      if (tip?.split('\t')[0] === r.sha) return false
    }
    // The same patch on a new base (a base update merged clean): its review holds, reviewers or none.
    const base = `${rm}/${prBase || r.base || w?.baseBranch}`,
      was = (await fetchOf(dir, rm, fetched, env)).code === 0 && r.sha && (await patchOf(dir, base, r.sha, env)),
      same = !!was && was === (await patchOf(dir, base, head, env))
    const gone = !w || !!w.archivedAt || !existsSync(w.dir)
    if (gone && same) return carry(r, head)
    if (!w || (gone && !(await sessions.workspaceRevive(w.id)))) return no('its workspace is gone')
    let st = await sessions.workspaceStatus({ id: r.workspace! })
    // Nothing on its line judges the new lines, by the new head's own paths.
    const then = { ...r, ...(await mods().diffAt(r, st, head)) }
    if (!same && !isJudging(leads(then, 'moved'))) return false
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
      if (!current(r) || halted(r.project)) return false
      const o = await gitRun(w.dir, ['reset', '--quiet', '--keep', head], env)
      if (o.code !== 0) return no(`git reset: ${o.stderr.trim() || `exit ${o.code}`}`)
      st = await sessions.workspaceStatus({ id: r.workspace! })
    }
    const diff = await mods().diffAt(r, st, head)
    if (!diff) return no('its changed paths cannot be listed')
    if (same) return st.head?.sha === head && !st.dirty && carry(r, head)
    return rejudge(r, c, st, head, diff, because('headMoved', { sha: head }))
  }
  // An item with its PR to its line's first judging step, at head. once: wraps the move, in one transaction with it.
  async function rejudge(
    r: ItemRow,
    c: FactoryConfig,
    st: Result<'workspace.status'>,
    head: string,
    diff: ItemPatch,
    why: FactoryWhy,
    once: (now: ItemRow, move: () => boolean) => boolean = (_, move) => move(),
  ) {
    const seats = mods().seatsNow({ ...r, ...diff }, c),
      risk = seats ? await mods().riskOf(r, c, st, head) : {}
    const now = current(r)
    if (!now || halted(r.project) || st.head?.sha !== head || st.dirty) return false
    const move = () => {
      patch(now, diff)
      return advance(now, 'moved', why, {
        ...(seats ? mods().roundOf(now, c, st) : { sha: head, criteria: null, check_out: null }),
        ...risk,
        merge_why: null,
        comment: null,
      })
    }
    if (!once(now, move)) return false
    mods().again(now)
    return true
  }
  // The human wrote to the builder of an open PR, and it committed on top of the item's commit: the line judges that
  // commit as any new head, and its pass pushes it to the same PR. Only after the human's own words since its last judged turn: a
  // builder that answers its reviewer by itself would go round for ever. Uncommitted work or another history stays, said once a head.
  async function pickUp(r: ItemRow) {
    const s = chat(r),
      c = config(r.project),
      w = db.workspace(r.workspace!)
    if (!s || !c || !r.sha || isDoc(r) || s.status !== 'idle') return false
    const seq = bindings.lastTurn(s.id)
    if (!told(s.id, bindings.of(r, 'builder')?.judged ?? 0)) return false
    if (!w || w.archivedAt || !existsSync(w.dir)) return false
    const st = await sessions.workspaceStatus({ id: w.id }),
      head = st.head?.sha
    if (!head || head === r.sha) return false
    const no = (why: string) => {
      const k = `pickUp\n${runKey(r)}\n${head}\n${why}`
      if (!noted.has(k)) logHere(r, `the builder's commit ${head.slice(0, 12)} not taken: ${why}`)
      noted.add(k)
      return false
    }
    if (st.dirty) return no('uncommitted changes in the worktree')
    if ((await gitRun(w.dir, ['merge-base', '--is-ancestor', r.sha, head], gitEnv())).code !== 0)
      return no(`it is not on top of ${r.sha.slice(0, 12)}`)
    const diff = await mods().diffAt(r, st, head)
    if (!diff) return no('its changed paths cannot be listed')
    if (!isJudging(leads({ ...r, ...diff }, 'moved'))) return no('no step of the line judges it')
    return rejudge(r, c, st, head, diff, because('candidate', { sha: head }), (now, move) => {
      // its chat went on meanwhile: that turn's end is judged instead
      if (chat(now)?.status !== 'idle' || bindings.lastTurn(s.id) !== seq) return false
      return judge(now, seq, () => {
        if (!move()) return false
        const text = db.lastEvent(s.id, 'assistant_text')?.text ?? '',
          model = db.lastEvent(s.id, 'turn_end')?.model ?? null
        store.talk(now, 'done', { text, agent: builtIn(s.agent), model })
        return true
      })
    })
  }
  // Its builder works on the human's message (a turn, its background tasks), or did in a turn after since: a merge now
  // would leave out what they asked for.
  const builderOn = (r: ItemRow, since = Infinity) => {
    const s = chat(r)
    return (
      !!s
      && (midTurn(s.status) || !!sessions.bgOf(s.id) || bindings.lastTurn(s.id) > since)
      && told(s.id, bindings.of(r, 'builder')?.judged ?? 0)
    )
  }
  // The human's own words in the chat after the event seq.
  const told = (id: SessionId, seq: number) => {
    let e = db.lastEvent(id, 'user')
    while (e && e.seq > seq && !human(e)) e = db.lastEvent(id, 'user', e.seq)
    return !!e && e.seq > seq
  }
  // The candidate SHA itself is pushed, never HEAD: a commit made since it was judged stays out of the PR. A halt or
  // park during the push stops it short of the PR; step tries again once the item is back.
  // unmet: what the work lacks (ladder.ts present): no rule merges it. tell: its PR may say what, in public.
  async function pr(r: ItemRow, v?: FactoryVerdict, unmet?: { what: string; tell: boolean }) {
    const from = placeOf(r)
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
    const { f } = settings.forge(r.project)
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
    if (from === 'hold' ? !current(r) : !apply(r)) return // the human's: no limit holds it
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
        comment: v
          ? tableOf(v)
          : unmet
            ? settings.redactStored(
                `duckdock factory: this work is not finished. ${unmet.tell ? `The line stopped on: ${unmet.what}` : 'A step of the line did not run to its end.'}`,
              )
            : null,
        unmet: unmet?.what ?? null,
        ...(!had && url && ownIssue(r, originKey(to)) && { closes: 1 }),
      })
    ) {
      if (from === 'hold') throw new Error(`${r.key} moved meanwhile: its PR is made, the item is not moved`)
      return
    }
    mergeBy(r)
    mods().soon(r, () => owed(r)) // a new act: the halt is looked at again first
  }
  // An item with its PR stands at merge while its line merges it ([factory.merge]), else at pr (the human merges it); the
  // rule set or gone since: it moves. Between them it stands at a project's step. false: the item moved meanwhile.
  const mergeBy = (r: ItemRow) => {
    const rule = cx.walks(r, 'merge')
    return rule === (placeOf(r) !== 'pr') || advance(r, rule ? 'pass' : 'off', whyOf(r.why))
  }
  // An issue of the repo its PR goes to, by its link: a Jira project may be named GH too.
  const ownIssue = (r: ItemRow, repo: string | null) =>
    !!repo && !!r.url && !!issueTracker(r.key) && !!originKey(r.url)?.startsWith(`${repo}/`)
  // What an item's new PR is still owed, on it once no halt holds the line.
  async function owed(r: ItemRow) {
    await closes(r)
    await comment(r)
  }
  // The issue named in the PR's body: the forge links the two and closes the issue with the merge. Owed till written, so
  // a restart meanwhile writes it; a gh failure is a log note, not retried.
  async function closes(at: ItemRow) {
    const r = get(at.project, at.key),
      n = r && prNumber(store.prOf(r) ?? '')
    if (!r?.closes || !n || !hasPr(placeOf(r)) || halted(r.project)) return
    const h = settings.hostEnv(),
      { f, cx } = forge(r.project, db.mustProject(r.project).path, h.env),
      line = `Closes #${r.key.split('-')[1]}`
    try {
      const body = (await f.view(cx, n)).body.trim()
      if (!body.split('\n').includes(line)) await f.edit(cx, n, { body: [body, line].filter(Boolean).join('\n\n') })
    } catch (e) {
      logHere(r, `pr body: ${settings.redact(String((e as Error)?.message ?? e), h.secrets)}`)
    }
    patch(r, { closes: null })
  }
  // The reviewer's table on an item's PR, as stored now, unless halted. A gh failure is a log note; the PR stands
  // without its table.
  async function comment(at: ItemRow) {
    const r = get(at.project, at.key)
    if (!r || !hasPr(placeOf(r)) || !r.comment || halted(r.project)) return
    const h = settings.hostEnv(),
      body: string = r.comment!
    patch(r, { comment: null }) // once: a failure is not retried
    const { f, cx } = forge(r.project, db.mustProject(r.project).path, h.env)
    await f
      .comment(cx, r.reason!, body)
      .catch((e) => logHere(r, `pr comment: ${settings.redact(String(e?.message ?? e), h.secrets)}`))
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
  // A held run's outcome, on its item while the item is that run, else on its row in factory_runs.
  const decide = (r: ItemRow | RunRow, to: 'kept' | 'escaped', why: FactoryWhy | null, w?: By) => {
    const reason = why && whyText(why)
    const decides = (p: Place) => hasWindow(p) && (p === 'window' || to === 'escaped')
    const now = get(r.project, r.key)
    if (now && now.run === r.run) {
      if (!decides(placeOf(now))) return
      return void transition(now, to, why, {}, w)
    }
    if (!decides(placeOf(r))) return
    raw.transaction(() => {
      if (!store.setRunEnd(r, to)) return
      log(r, placeOf(r), to, why, w)
      mods().indexEnd(r, to, reason)
    })()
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
          logHere(
            r,
            `held check: ${what}: ${settings.redact(o.stderr.trim() || `exit ${o.code}`, h.secrets).slice(0, 300)}`,
          )
        noted.add(runKey(r))
      }
      const rm = settings.remote(r.project)
      const f = await fetchOf(dir, rm, fetched, env)
      if (f.code !== 0) return failed('git fetch', f)
      if ('release' in r) await releaseOf(r, dir, env, tags) // the item's row, not factory_runs'
      // The PR's own base; else (GitHub named none) its workspace's, else origin's default branch.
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
    const d = heldOf(r, reverts, windowEnd(r.merged_at!, config(r.project)), Date.now())
    if (d && !settings.isMoved(r.project)) decide(r, d.to, d.to === 'escaped' ? d.reason : null) // a set-url since: undecided
  }
  // A queued item's blockers as they are now (protocol.ts FactoryItem.blockedBy): all cleared, it may start;
  // else reason says what it waits for, one off the line too: it asks the human nothing. A git or tracker failure: not cleared, the next
  // poll looks again.
  async function blocks(r: ItemRow, heads: Map<string, Promise<string>>, fetched: Fetched, read: typeof ticketOf) {
    const dir = db.project(r.project)?.path,
      why = new Map<string, string>()
    const h = settings.hostEnv(),
      env = gitEnv(h),
      err = (e: unknown) => settings.redact(String((e as Error)?.message ?? e), h.secrets).slice(0, 200)
    // Its ticket's blocked-by links as they are now, with the gate's (an FP-<n>'s, kept once it is filed). A tracker failure: why, and the next poll.
    let keys: string[] = keysOf(r.gate_by ?? r.blocked_by),
      links: Map<string, Ticket> | null = null
    if (!FP.test(r.key)) {
      const v = await read(r.project, r.key).catch((e) => err(e))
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
    // Its ticket as the tracker has it: null when cleared, else what it waits for.
    // todo: those that nobody works on yet.
    const todo = new Set<string>()
    const idle = (x: Ticket) => x.category === 'todo' && KEY.test(x.key) && !get(r.project, x.key.toUpperCase())
    const cat = (x: Ticket) => {
      if (idle(x)) todo.add(x.key.toUpperCase())
      return blockerCleared(x) ? null : `${x.state || x.category} in the tracker`
    }
    const tracked = async (k: string) => {
      const l = links?.get(k)
      return l
        ? cat(l)
        : await read(r.project, k).then(
            (v) => (!v ? 'not in the tracker' : cat(v.ticket)),
            (e) => `tracker: ${err(e)}`,
          )
    }
    for (const k of keys) {
      const b = get(r.project, k)
      let w = blockerWhy(k, b)
      if (w === 'ticket') w = blockerWhy(k, b, await tracked(k))
      if (w && typeof w === 'object') why.set(k, w.wait)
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
    // Those that the human may put on the line: tickets of its own tracker, an epic by its children.
    const off = new Set<string>()
    for (const k of todo) {
      const v = await read(r.project, k).catch(() => null)
      for (const x of v ? (v.children?.filter(idle) ?? [v.ticket]) : []) off.add(x.key.toUpperCase())
    }
    const now = current(r)
    if (!now?.blocked || now.blocked_by !== r.blocked_by) return
    try {
      mods().cycleOf(r.project, r.key, keys)
    } catch (e) {
      return mods().putOff(now, because('notReady', { fact: 'blockers', text: (e as Error).message }))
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
    const wait = because('blockers', {
      keys: [...why].map(([k, w]) => `${k} (${w})`).join(', '),
      off: [...off].filter((k) => !get(r.project, k)).join(', '),
    })
    if (JSON.stringify(wait) !== now.why || by !== now.blocked_by) store.setBlockers(now.project, now.key, wait, by) // no updated_at: the item did not move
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
      const now = current(r)
      return now && !halted(r.project) && canMove(placeOf(now), 'window') ? now : null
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
        pr_base: l.base,
      })
    )
      return
    ticket(now, 'done')
    for (const s of chats) await sessions.interrupt({ session: s.id }).catch(() => {})
    void putAway(now, chats)
  }
  // Its own PR, read as merged by the poll or right after the line merged it.
  function merged(r: ItemRow, v: ForgePr) {
    const went = advance(r, 'merged', v.mergeSha !== null ? because('landed', { sha: v.mergeSha }) : null, {
      // From the merge itself, not from when hostd saw it (a hostd down for days).
      merged_at: Date.parse(v.mergedAt ?? '') || Date.now(),
      pr_base: v.base || null,
    })
    if (!went) return
    ticket(r, 'done')
    void putAway(r)
  }
  // A landed item's workspace archived, once: one that the human restores stays. Work that goes on there or uncommitted
  // changes keep it, and the log says so. cut: its chats just interrupted, whose turns end a moment later.
  async function putAway(r: ItemRow, cut: Session[] = []) {
    const id = r.workspace
    if (!id || db.workspace(id)?.archivedAt) return
    const by = Date.now() + 30_000
    while (!cx.down && Date.now() < by && cut.some((s) => midTurn(db.get(s.id)?.status ?? 'idle'))) await Bun.sleep(100)
    if (cx.down) return
    try {
      if ((await sessions.workspaceStatus({ id })).dirty) throw new Error('uncommitted changes')
      if (!cx.down) await sessions.workspaceArchive({ id })
    } catch (e) {
      const now = cx.down ? null : get(r.project, r.key)
      if (now?.run === r.run)
        logHere(now, `workspace not archived: ${settings.redact(String((e as Error)?.message ?? e)).slice(0, 300)}`)
    }
  }
  function prPoll() {
    if (cx.down) return
    // A ticket read once a poll, for its own state (sync) and as a blocked item's or its blocker's (blocks).
    const reads = new Map<string, ReturnType<typeof ticketOf>>()
    const seen: typeof ticketOf = (project, key) => {
      const k = `${project}\n${key}`,
        v = reads.get(k) ?? ticketOf(project, key)
      reads.set(k, v)
      return v
    }
    for (const x of db.projects()) {
      const st = x.git && !cx.member.hubbed() && config(x.id)?.intake?.status // a hub's member: the hub places
      if (st) once(`intake\n${x.id}`, () => mods().intakePoll(x.id, st)) // a tracker outage: nothing enters
    }
    for (const r of store.unready()) if (!FP.test(r.key)) once(`regate\n${runKey(r)}`, () => mods().recheck(r))
    for (const x of db.projects())
      if (x.git && config(x.id))
        for (const r of store.itemsIn(x.id))
          if (notStarted(placeOf(r))) once(`sync\n${runKey(r)}`, () => mods().sync(r, seen))
    const fetched: Fetched = new Map(),
      heads = new Map<string, Promise<string>>(), // a project's origin, once a poll
      logs: Reverts = new Map(),
      tags: Tags = new Map() // a project's tags, once a poll
    for (const r of store.queuedBlocked()) once(`blocks\n${runKey(r)}`, () => blocks(r, heads, fetched, seen))
    for (const r of store.held()) once(runKey(r), () => held(r, heads, fetched, logs, tags))
    // Kept, its release still to come: looked for while it is recent.
    // ponytail: a release more than 30 days after the merge is never set; a release rule (DD-38) sets it itself.
    for (const r of store.keptSince(Date.now() - 30 * Duration.Day)) {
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
    // Each PR's facts are read every poll; only the one whose turn it is merges.
    const mergeHeads = mods().mergeHeads()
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
        if (v.state === 'merged') return merged(r, v)
        if (halted(r.project)) return // its own closed one too: landed or closed once the line resumes
        // git's origin off the approved one: no landing read, no merge, said as its wait till the human confirms
        if (settings.isMoved(r.project)) return mods().setWait(r, because('originChanged', {}))
        // Another PR from its branches merged: before a rereview of its own, and over its own closed unmerged.
        const l = await landedOf(r, dir, heads, v)
        if (l === 'failed') return // undecided: not closed on a failed read
        if (l) return land(r, l, dir)
        if (v.state === 'closed') return advance(r, 'closed', whyOf(r.why))
        const prBase = v.base ?? undefined
        const merges = m && mergeBy(r) && placeOf(r) === 'merge',
          mergeAt = mergeHeads[r.project]
        // A step that throws is its merge wait too: it is not ready, so it holds no other PR. Past
        // its PR already (a rework whose message failed to go): the hold is serial's.
        const failed = (e: unknown) => {
          if (!merges || !hasPr(placeOf(must(r.project, r.key)))) throw e
          const text = settings.redact(String((e as Error)?.message ?? e), h.secrets).slice(0, 300)
          mods().setWait(r, because('ghWait', { text }), mergeAt)
          return true
        }
        if (moved && (await rereview(r, String(v.headSha), fetched, prBase).catch(failed))) return // moved: a sha
        if (v.state !== 'open') return
        if (!moved && (await pickUp(r))) return // before a merge at the commit it replaces
        if (!mergeBy(r)) return
        if (merges && builderOn(r)) return mods().setWait(r, because('builderWorks', {}), mergeAt)
        if (merges) return mods().mergeStep(r, m, v, dir, fetched, mergeAt).catch(failed)
        // No rule merges it here: what a merge waited for (an origin confirmed since) holds it no more.
        if (r.merge_why) (patch(r, { merge_why: null }), status(r.project, r.key))
      })
    }
    for (const x of db.projects()) {
      const rel = x.git && config(x.id)?.release
      if (rel) once(`cut\n${x.id}`, () => mods().cut(x.id, rel, heads, fetched))
    }
  }
  return {
    api: {
      reviews: (p: Params<'factory.reviews'>): Promise<FactoryReview[]> => reviewsOf(p.project, p.key.toUpperCase()),
    },
    acts: {
      // The key's newest held run: its item's, else one its key was enqueued again over (factory_runs).
      escape(it, { reason }) {
        const r = store.heldOf(it.project, it.key)
        if (!r || windowEnd(r.merged_at!, config(r.project)) <= Date.now())
          throw new Error(
            `${it.key} is ${r ? 'past its held window' : placeOf(it)}; only a merged run in its held window escapes`,
          )
        decide(r, 'escaped', because('other', { text: reason.trim() }), { by: HUMAN_BY })
      },
    } satisfies Partial<Effects>,
    owed,
    forge,
    fetchOf,
    headOf,
    pr,
    ticket,
    status,
    merged,
    prPoll,
    builderOn,
  }
}
