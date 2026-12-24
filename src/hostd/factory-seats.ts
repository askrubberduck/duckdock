import { AGENT_TRAITS } from '../agents.ts'
import {
  type AgentConfig,
  because,
  configText,
  FACTORY_PROTECTED,
  type FactoryWhy,
  type Result,
  type ProjectId,
  readsDiff,
} from '../protocol.ts'
import { fallbackOf, RISK, risksOf, rulesIn, seatOf, seatsOf } from './factory-policy-rules.ts'
import { isDoc, type FactoryConfig } from './factory-policy.ts'
import { chainOf, type diffOf, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'
import { GIT_SHA, git, gitLimits, gitNames, tryGit } from './git.ts'

// The review seats: the protected paths a diff touches, the risk seats a round adds (riskOf), and the review entry each
// seat takes, the builder's family last.
export function createSeats(cx: Deps, mods: () => Ctx) {
  const { db, judgesOf, logHere, must, settings, store } = cx
  // Both diffs below are read in the project's checkout: its worktree may be archived, and the objects are one store.
  // The branch's paths matching a protected glob, as a park reason; fails closed when git cannot list them.
  const touched = async (
    r: ItemRow,
    base: string | null | undefined,
    sha: string | null | undefined,
    globs: string[],
  ) => {
    if (!globs.length) return null
    const dir = db.project(r.project)?.path,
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
  // The files that the branch changed from st's base to sha, and the lines of them all; null: git cannot tell.
  const changed = async (r: ItemRow, st: Result<'workspace.status'>, sha: string | null | undefined) => {
    const dir = db.project(r.project)?.path,
      from = await baseRef(r, dir, st.baseSha ?? st.baseBranch)
    const out =
      dir && from && sha
        ? await git(dir, ['diff', '--numstat', '--no-renames', '-z', `${from}...${sha}`], {}, gitLimits.shortMs).catch(
            () => null,
          )
        : null
    if (out === null) return null
    const rows = out.split('\0').flatMap((l) => (l ? [l.split('\t')] : []))
    return {
      paths: rows.map((x) => x.slice(2).join('\t')),
      lines: rows.reduce((n, [a, d]) => n + (Number(a) || 0) + (Number(d) || 0), 0), // a binary's: -
    } satisfies ReturnType<typeof diffOf>
  }
  const diffAt = async (r: ItemRow, st: Result<'workspace.status'>, sha: string | null | undefined) => {
    const asks = cx.stepsIn(r).some((s) => readsDiff(s.only)) || rulesIn(r).some((x) => readsDiff(x.when))
    if (isDoc(r) || !asks) return {}
    const diff = await changed(r, st, sha)
    return diff && { diff: JSON.stringify(diff) }
  }
  // A new review round's risk (risksOf) on its diff from st's base to sha, for its opening: a seat a signal, no
  // more than the free review entries outside the builder's family, never fewer than a round before. hit: touched's,
  // when the caller has it. The paths of an escape or a late defect of the last RISK.escapeMs: its landed commit's against its first
  // parent. ponytail: a git diff per recent escape a round; cache by SHA if escapes pile up.
  const riskOf = async (
    r: ItemRow,
    c: FactoryConfig,
    st: Result<'workspace.status'>,
    sha: string | null | undefined,
    hit?: FactoryWhy | null,
  ): Promise<{ risk?: number }> => {
    if (isDoc(r)) return {}
    const repo = db.project(r.project)?.path
    hit ??= await touched(r, st.baseSha ?? st.baseBranch, sha, c.protected ?? FACTORY_PROTECTED)
    const { paths, lines } = (await changed(r, st, sha)) ?? { paths: [], lines: 0 },
      landed = new Map(store.merges(r.project).map((l) => [`${l.key}\0${l.run}`, l.reason ?? ''])),
      since = Date.now() - RISK.escapeMs,
      shas = [...store.escapesSince(r.project, since), ...store.defectsSince(r.project, since)]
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
        lines,
        paths,
        escaped,
        diverged: chainOf(r).some((x) => x.why),
      })
    const builder = AGENT_TRAITS[builtBy(r, c)].anthropic,
      pool = judgesOf(r, 'claude').filter((e) => AGENT_TRAITS[e.agent].anthropic !== builder),
      out = await outs(pool, r.project),
      free = new Set(pool.filter((_, i) => !out[i]).map(configText)).size,
      kept = risks.slice(0, free),
      capped = risks.slice(free),
      risk = Math.max(now.risk, kept.length),
      base = seatsOf({ ...now, risk: 0 }, c)
    if (risks.length <= now.risk) return {}
    const why = `${kept.length ? ` + ${kept.join(' + ')}` : ''}${capped.length ? `; capped: ${capped.join(', ')}` : ''}`
    logHere(r, `seats: ${base + risk} (class ${base}${why})`)
    return risk > now.risk ? { risk } : {}
  }
  // Which of the review entries are off or out, in their order.
  const outs = (es: AgentConfig[], project: ProjectId) =>
    Promise.all(es.map(async (e) => !settings.agentOn(e.agent) || !!(await mods().outFor(e.agent, project))))
  // The agent that wrote the item's work (authorOf wrote): a seat takes its other family.
  const builtBy = (r: ItemRow, c: FactoryConfig) => mods().author(r, 'wrote', c)?.agent ?? 'claude'
  // The review entry the item's current seat takes, its builder's family last; null: every entry not off is out.
  // fallback: the out agent it stands in for (fallbackOf).
  const seat = async (r: ItemRow, c: FactoryConfig) => {
    const order = judgesOf(r, builtBy(r, c))
    const out = await outs(order, r.project),
      e = seatOf(order, r.seat, out)
    return e && { ...e, fallback: fallbackOf(order, r.seat, out, e) }
  }
  return { touched, riskOf, diffAt, seat }
}
