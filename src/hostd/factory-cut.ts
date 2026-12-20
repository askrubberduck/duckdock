import {
  because,
  whyText,
  type FactoryRelease,
  type FactoryWhy,
  type Params,
  type ProjectId,
  placeOf,
} from '../protocol.ts'
import type { Effects } from './factory-acts.ts'
import { releaseHeldOf, releaseNext } from './factory-policy-release.ts'
import { isVersion, type Fetched } from './factory-release.ts'
import { whyTextOf, type ItemRow, type RunRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'
import { detached, GIT_SHA, gitLimits, tryGit } from './git.ts'
import { limits } from './limits.ts'
import { runFile } from './proc.ts'
import { runNamed } from './scripts.ts'

// [factory.release]: the release cut by its rule, the human's sign-off on its candidate, an escaped run settled.
export function createCut(cx: Deps, mods: () => Ctx) {
  const { config, db, flip, get, gitEnv, halted, log, settings, store, switches } = cx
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
    if ((await mods().fetchOf(dir, o, fetched, env)).code !== 0) return
    const base = await mods().headOf(dir, o, heads, env),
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
        if (cx.down || !now || now.run !== x.run || whyTextOf(now.release_why) === text) continue
        store.setReleaseWait(project, x.key, wait)
        mods().status(project, x.key)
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
    // One poll cuts a project at a time: a recipe still running here is one that hostd's stop cut off.
    const last = switches(project).cut
    if (last?.sha === cand && last.out?.code === 'recipeRunning')
      flip(project, {
        cut: { sha: cand, out: because('recipeFailed', { sha: at, how: 'cut off by a hostd restart' }) },
      })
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
        (log(
          x,
          placeOf(x),
          placeOf(x),
          { code: 'released', text: `released in ${made} by rule` },
          { by: 'rule release' },
        ),
          mods().status(project, x.key))
    }
  }
  return {
    api: {
      // [factory.release]: the human's sign-off on the candidate (cut).
      release_signoff(p: Params<'factory.release_signoff'>) {
        if (!db.project(p.project)) throw new Error(`no project ${p.project}`)
        const signed = p.sha.trim().toLowerCase()
        const cand = switches(p.project).rel?.cand
        store.putEvent(p.project, cand?.startsWith(signed) ? 'signed' : 'signed-other', signed, 'the human')
        flip(p.project, { signed, ...(switches(p.project).awaiting?.startsWith(signed) && { awaiting: undefined }) })
        setTimeout(mods().prPoll)
        return {}
      },
    },
    acts: {
      settle(it) {
        const r = placeOf(it) === 'escaped' ? it : store.escapedRun(it.project, it.key)
        if (!r) throw new Error(`${it.key} has no escaped run to settle`)
        log(r, 'escaped', 'escaped', { code: 'settled', text: 'settled by the human' }, { by: 'the human' })
        flip(it.project, { blocking: (switches(it.project).blocking ?? []).filter((k) => k !== it.key) })
        setTimeout(mods().prPoll)
      },
    } satisfies Partial<Effects>,
    cut,
    signoffOf: (project: ProjectId) => config(project)?.release?.signoff && switches(project).awaiting,
  }
}
