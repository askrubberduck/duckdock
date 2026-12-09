import { ttlCache } from '../cache.ts'
import type { ForgeCx, ForgePort, ForgePr } from '../forges.ts'
import { sha256 } from '../kit.ts'
import {
  because,
  factOf,
  whyText,
  FACTORY_PROTECTED,
  mergeQueueOf,
  type FactoryMerge,
  type FactoryWhy,
} from '../protocol.ts'
import { acceptanceOf, kindOfBody, type Ticket } from '../tickets.ts'
import { FP } from './factory-gate.ts'
import { mergeBlockers, mergeFirstWait, seatsOf, specOf } from './factory-policy.ts'
import { detached, gitRun, type Fetched } from './factory-release.ts'
import { keysOf, whyOf, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'
import { limits } from './limits.ts'
import { namedRun, runNamed } from './scripts.ts'

// [factory.merge] on a pr item: its facts, the merge queue, the test on the base, and the merge itself.
export function createMerge(cx: Deps, mods: () => Ctx) {
  const { config, db, get, gitEnv, halted, log, move, must, park, settings, store, ticketOf, verdictOf } = cx
  // [factory.merge]'s facts on a pr item, in order (protocol.ts FactoryMerge): the first missing one, as its ticket
  // shows it, else null. v: GitHub's view of its PR now. None is read from an agent's text.
  async function mergeWait(
    r: ItemRow,
    m: FactoryMerge,
    v: ForgePr,
    f: ForgePort,
    cx: ForgeCx,
  ): Promise<FactoryWhy | null> {
    const at = r.sha?.slice(0, 12) ?? '?',
      c = config(r.project)
    // M1's pass is this round's last seat's: an earlier seat's pass is not every reviewer's (a human resolve past a
    // later seat), nor is an earlier round's
    const last = Math.max(0, seatsOf(r, c!, false) - 1)
    const head = mergeFirstWait(r.sha, verdictOf(r, r.round, last), v.headSha, v.checks)
    if (head) return head
    const sha = r.sha!
    const pr = whyOf(r.why)
    const o = await f
      .openReview(cx, Number(pr?.code === 'pr' ? pr.args.n : NaN))
      .catch((e) => `${(e as Error)?.message ?? e}`)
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
    if (v.mergeable !== 'mergeable') return because('M9', { state: v.mergeable ?? 'unknown' })
    return null
  }
  // Its rule's facts all met and it heads its project's queue (head): ready, then merged at its sha alone; GitHub's merge then comes in as any (prPoll). Not met:
  // its ticket says which fact it waits for. A gh failure: said so, tried again at the next poll.
  async function mergeStep(r: ItemRow, m: FactoryMerge, v: ForgePr, dir: string, fetched: Fetched, head?: string) {
    const h = settings.hostEnv(),
      { f, cx } = mods().forge(r.project, dir, h.env),
      err = (e: unknown) => settings.redact(String((e as Error)?.message ?? e), h.secrets).slice(0, 300)
    // its args redacted: an error's or the tracker's text may hold a secret
    const redacted = (w: FactoryWhy): FactoryWhy => ({
      code: w.code,
      args: Object.fromEntries(
        Object.entries(w.args).map(([k, x]) => [k, typeof x === 'string' ? settings.redact(x, h.secrets) : x]),
      ),
    })
    let wait = await mergeWait(r, m, v, f, cx).then(
      (w) => w && redacted(w),
      (e) => because('ghWait', { text: err(e) }),
    )
    // The head alone moves its branch: a conflict goes to its builder, a clean one behind the base is updated (a
    // merge commit; its new head is rereview's, which keeps the review on the same patch).
    const base = v.base || r.base || db.workspace(r.workspace!)?.baseBranch || 'main',
      mine = !head || head === r.key
    if (mine && wait?.code === 'M9' && wait.args.state === 'conflicting') return conflict(r, base)
    if (mine && !wait && (await behind(dir, settings.remote(r.project), base, r.sha!, fetched))) {
      // a forge that cannot update it (GitLab's rebase would rewrite it): its builder merges the base in
      if (!f.caps.includes('updateBranch')) return conflict(r, base, true)
      wait = await f.updateBranch(cx, r.reason!).then(
        () => because('updating', { base }),
        (e) => because('ghFailed', { text: err(e) }),
      )
    }
    if (mine && !wait && m.test?.length) wait = await baseTest(r, m.test, dir)
    if (!wait && head && head !== r.key) wait = because('mergeQueue', { key: head })
    if (!wait && must(r.project, r.key).state === 'pr' && !halted(r.project)) {
      try {
        if (v.draft !== false) await f.ready(cx, r.reason!)
        await f.merge(cx, r.reason!, { squash: true, sha: r.sha!, admin: m.admin })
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
    const k = sha256(JSON.stringify([sha, r.project, run.shell, steps]))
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
    if ((await mods().fetchOf(dir, o, fetched, g)).code !== 0) return false
    return (await gitRun(dir, ['merge-base', '--is-ancestor', `${o}/${base}`, sha], g)).code === 1
  }
  // Its PR conflicts with the base: back to its builder, who merges the base in (forward only: the PR's branch is
  // pushed without force), then the line checks and reviews it again. No builder chat: the human's.
  // behind: not a conflict; the base moved on, and the forge cannot update the PR.
  async function conflict(r: ItemRow, base: string, behind = false) {
    const why = because(behind ? 'behind' : 'conflict', { base }),
      s = mods().chat(r)
    if (!s) return park(r, why)
    move(r, 'working', why, { merge_wait: null, merge_why: null })
    const o = settings.remote(r.project)
    await mods().send(
      r,
      s.id,
      behind
        ? `duckdock factory: your PR is behind ${o}/${base}, and its forge cannot update it. Fetch, then merge ${o}/${base} into this branch (a merge, not a rebase: the branch only moves forward), resolve any conflicts, run the checks, commit, leave the tree clean, then stop.`
        : `duckdock factory: your PR conflicts with ${o}/${base}. Fetch, then merge ${o}/${base} into this branch (a merge, not a rebase: the branch only moves forward), resolve the conflicts, run the checks, commit, leave the tree clean, then stop.`,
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
      mods().status(r.project, r.key)
    }
  }
  // By project with a [factory.merge] rule: its PRs in merge order (protocol.ts mergeQueueOf).
  const mergeQueue = () => {
    const all = mergeQueueOf(store.inPr(), (r) => r.created_at),
      q: typeof all = {}
    for (const x of db.projects()) if (all[x.id] && config(x.id)?.merge) q[x.id] = all[x.id]
    return q
  }
  return { mergeStep, setWait, mergeQueue }
}
