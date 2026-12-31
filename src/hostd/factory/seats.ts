// The review seats: the protected paths a diff touches, the risk seats a round adds (riskOf), and the review entry each
// seat takes, the builder's family last.
import { AGENT_TRAITS } from '../../agents.ts'
import { GIT_SHA, git, gitLimits, gitNames, tryGit } from '../../node/git.ts'
import {
  type AgentConfig,
  because,
  configText,
  FACTORY_PROTECTED,
  type FactoryWhy,
  type Result,
  type ProjectId,
  readsDiff,
} from '../../protocol.ts'
import type { Ctx, Deps } from './factory.ts'
import { fallbackOf, isNear, RISK, risksOf, seatOf, seatsOf } from './policy/line.ts'
import { type FactoryConfig } from './policy/policy.ts'
import { isDoc } from './store/rows.ts'
import { type diffOf, type ItemRow } from './store/store.ts'

export function createSeats(cx: Deps, mods: () => Ctx) {
  const { config, db, judgesOf, logHere, must, settings, store } = cx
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
            ['diff', '--name-only', '--no-renames', '--ignore-submodules=none', '-z', `${from}...${sha}`],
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
  // A line so long is no line of a text: a packed file has a few, whatever its size.
  const LONG_LINE = 2000
  // The files that the branch changed from base to sha, and the lines of them all; null: git cannot tell.
  const changed = async (r: ItemRow, base: string | null | undefined, sha: string | null | undefined) => {
    const dir = db.project(r.project)?.path,
      from = await baseRef(r, dir, base)
    const diff = (args: string[]) =>
      dir && from && sha
        ? git(
            dir,
            ['diff', '--no-renames', '--ignore-submodules=none', ...args, `${from}...${sha}`],
            {},
            gitLimits.shortMs,
          ).catch(() => null)
        : null
    const out = await diff(['--numstat', '-z'])
    if (out === null) return null
    const rows = out.split('\0').flatMap((l) => (l ? [l.split('\t')] : []))
    // Whether it has what its lines do not tell the size of: a binary, a file that .gitattributes calls one, a
    // submodule, a packed file.
    const blind = async () => {
      if (rows.some(([a]) => a === '-')) return true
      const text = await diff(['--raw', '-p', '-U0', '--no-ext-diff', '--no-textconv', '--submodule=short'])
      return text === null || text.split('\n').some((l) => /^:(160000|\d+ 160000) /.test(l) || l.length > LONG_LINE + 1) // its + or -
    }
    return {
      paths: rows.map((x) => x.slice(2).join('\t')),
      lines: rows.reduce((n, [a, d]) => n + (Number(a) || 0) + (Number(d) || 0), 0),
      blind,
    } satisfies ReturnType<typeof diffOf> & { blind: () => Promise<boolean> }
  }
  const diffAt = async (r: ItemRow, st: Result<'workspace.status'>, sha: string | null | undefined) => {
    const asks = cx.stepsIn(r).some((s) => readsDiff(s.only))
    if (isDoc(r) || !asks) return {}
    const diff = await changed(r, st.baseSha ?? st.baseBranch, sha)
    return diff && { diff: JSON.stringify({ paths: diff.paths, lines: diff.lines }) }
  }
  // The paths that the escapes of the last RISK.escapeMs changed: each landed commit's against its first parent.
  // ponytail: a git diff per recent escape a round and a merge poll; cache by SHA if escapes pile up.
  const escapedIn = async (project: ProjectId) => {
    const repo = db.project(project)?.path,
      landed = new Map(store.merges(project).map((l) => [`${l.key}\0${l.run}`, l.reason ?? ''])),
      shas = store
        .escapesSince(project, Date.now() - RISK.escapeMs)
        .flatMap((l) => landed.get(`${l.key}\0${l.run}`) ?? [])
        .filter((x) => GIT_SHA.test(x))
    if (!repo) return []
    const names = await Promise.all(shas.map((x) => gitNames(repo, ['diff', '--name-only', `${x}^1`, x])))
    return names.flatMap((x) => x ?? [])
  }
  // What tells how big the change from base to sha is (policy/merge.ts acceptWait). most: over so many lines it is big
  // whatever is in it.
  const sizeFacts = async (r: ItemRow, base: string | null | undefined, sha: string, most: number) => {
    const [hit, diff, escaped] = await Promise.all([
      touched(r, base, sha, config(r.project)?.protected ?? FACTORY_PROTECTED),
      changed(r, base, sha),
      escapedIn(r.project),
    ])
    return {
      ...{ hit, lines: diff?.lines ?? null, binary: !!diff && diff.lines <= most && (await diff.blind()) },
      near: !!diff && isNear(diff.paths, escaped),
    }
  }
  // A new review round's risk (risksOf) on its diff from st's base to sha, for its opening: a seat a signal, no
  // more than the free review entries outside the builder's family, never fewer than a round before. hit: touched's,
  // when the caller has it.
  const riskOf = async (
    r: ItemRow,
    c: FactoryConfig,
    st: Result<'workspace.status'>,
    sha: string | null | undefined,
    hit?: FactoryWhy | null,
  ): Promise<{ risk?: number }> => {
    if (isDoc(r)) return {}
    hit ??= await touched(r, st.baseSha ?? st.baseBranch, sha, c.protected ?? FACTORY_PROTECTED)
    const { paths, lines } = (await changed(r, st.baseSha ?? st.baseBranch, sha)) ?? { paths: [], lines: 0 },
      escaped = await escapedIn(r.project)
    const now = must(r.project, r.key),
      risks = risksOf({
        hit: hit && now.class_by !== 'protected' ? (hit.code === 'unlisted' ? 'unlisted' : 'protected') : null,
        lines,
        paths,
        escaped,
        light: now.class === 'light',
        rule: c.merge,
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
  return { touched, riskOf, sizeFacts, diffAt, seat }
}
