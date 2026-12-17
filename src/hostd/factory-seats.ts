import { AGENT_TRAITS } from '../agents.ts'
import {
  because,
  configText,
  FACTORY_PROTECTED,
  linePick,
  reviewerOrder,
  type FactoryWhy,
  type Result,
} from '../protocol.ts'
import { fallbackOf, isDoc, RISK, risksOf, seatOf, seatsOf, type FactoryConfig } from './factory-policy.ts'
import { chainOf, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'
import { GIT_SHA, git, gitLimits, gitNames, tryGit } from './git.ts'

// The review seats: the protected paths a diff touches, the risk seats a round adds (riskOf), and the review entry each
// seat takes, the builder's family last.
export function createSeats(cx: Deps, mods: () => Ctx) {
  const { chat, db, log, must, settings, store } = cx
  // The branch's paths matching a protected glob, as a park reason; fails closed when git cannot list them.
  const touched = async (
    r: ItemRow,
    base: string | null | undefined,
    sha: string | null | undefined,
    globs: string[],
  ) => {
    if (!globs.length) return null
    const dir = db.workspace(r.workspace!)?.dir,
      from = await baseRef(r, dir, base)
    const out =
      dir && from && sha
        ? await git(
            dir,
            ['diff', '--name-only', '--no-renames', '-z', `${from}...${sha}`],
            {},
            gitLimits.shortMs,
          ).catch(() => null)
        : null
    if (out === null) return because('unlisted', {})
    const hit = out.split('\0').filter((f) => f && globs.some((g) => new Bun.Glob(g).match(f)))
    return hit.length ? because('protected', { paths: hit.join(', ') }) : null
  }
  // A base branch cut from the remote may have no local copy: then the remote's.
  const baseRef = async (r: ItemRow, dir: string | undefined, base: string | null | undefined) =>
    dir && base && (await tryGit(dir, ['rev-parse', '-q', '--verify', `${base}^{commit}`])) === null
      ? `${settings.remote(r.project)}/${base}`
      : base
  // A new review round's risk (risksOf) on its diff from st's base to sha, for its move to reviewing: a seat a signal, no
  // more than the free review entries outside the builder's family, never fewer than a round before. hit: touched's,
  // when the caller has it. The paths of an escape of the last RISK.escapeMs: its landed commit's against its first
  // parent. ponytail: a git diff per recent escape a round; cache by SHA if escapes pile up.
  const riskOf = async (
    r: ItemRow,
    c: FactoryConfig,
    st: Result<'workspace.status'>,
    sha: string | null | undefined,
    hit?: FactoryWhy | null,
  ): Promise<{ risk?: number }> => {
    if (isDoc(r)) return {}
    const dir = db.workspace(r.workspace!)?.dir,
      repo = db.project(r.project)?.path,
      from = await baseRef(r, dir, st.baseSha ?? st.baseBranch)
    hit ??= await touched(r, from, sha, c.protected ?? FACTORY_PROTECTED)
    const stat =
      (dir && from && sha && (await gitNames(dir, ['diff', '--numstat', '--no-renames', `${from}...${sha}`]))) || []
    const rows = stat.map((l) => l.split('\t')),
      landed = new Map(store.merges(r.project).map((l) => [`${l.key}\0${l.run}`, l.reason ?? ''])),
      shas = store
        .escapesSince(r.project, Date.now() - RISK.escapeMs)
        .flatMap((l) => landed.get(`${l.key}\0${l.run}`) ?? [])
        .filter((x) => GIT_SHA.test(x))
    const escaped = repo
      ? (await Promise.all(shas.map((x) => gitNames(repo, ['diff', '--name-only', `${x}^1`, x])))).flatMap(
          (x) => x ?? [],
        )
      : []
    const now = must(r.project, r.key),
      risks = risksOf({
        hit: hit && now.class_by !== 'protected' ? (hit.code === 'unlisted' ? 'unlisted' : 'protected') : null,
        lines: rows.reduce((n, [a, d]) => n + (Number(a) || 0) + (Number(d) || 0), 0),
        paths: rows.map((x) => x[2] ?? ''),
        escaped,
        diverged: chainOf(r).some((x) => x.why),
      })
    const builder = AGENT_TRAITS[builtBy(r, c)].anthropic,
      pool = reviewerOrder(c, 'claude').filter((e) => AGENT_TRAITS[e.agent].anthropic !== builder),
      out = await Promise.all(
        pool.map(async (e) => !settings.agentOn(e.agent) || !!(await mods().outFor(e.agent, r.project))),
      ),
      free = new Set(pool.filter((_, i) => !out[i]).map(configText)).size,
      kept = risks.slice(0, free),
      capped = risks.slice(free),
      risk = Math.max(now.risk, kept.length),
      base = seatsOf({ ...now, risk: 0 }, c, false)
    if (risks.length <= now.risk) return {}
    const why = `${kept.length ? ` + ${kept.join(' + ')}` : ''}${capped.length ? `; capped: ${capped.join(', ')}` : ''}`
    log(r, r.state, r.state, `seats: ${base + risk} (class ${base}${why})`)
    return risk > now.risk ? { risk } : {}
  }
  // The item's builder's agent: its chat's, else the one it took, else the one the line would pick.
  const builtBy = (r: ItemRow, c: FactoryConfig) =>
    chat(r)?.agent
    ?? r.builder_agent
    ?? linePick(c, r.class, { bounds: settings.spawnOf(r.project), on: (a) => settings.agentOn(a) })?.agent
    ?? 'claude'
  // The review entry the item's current seat takes, its builder's family last; null: every entry not off is out.
  // fallback: the out agent it stands in for (fallbackOf).
  const seat = async (r: ItemRow, c: FactoryConfig) => {
    const order = reviewerOrder(c, builtBy(r, c))
    const out = await Promise.all(
        order.map(async (e) => !settings.agentOn(e.agent) || !!(await mods().outFor(e.agent, r.project))),
      ),
      e = seatOf(order, r.seat, out)
    return e && { ...e, fallback: fallbackOf(order, r.seat, out, e) }
  }
  return { touched, riskOf, seat }
}
