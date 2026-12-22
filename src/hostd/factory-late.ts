import { isEnd, landed, placeOf, type ProjectId } from '../protocol.ts'
import type { Effects } from './factory-acts.ts'
import { LATE, lateFiles, mayFix, oldLines, suspectOf } from './factory-policy-release.ts'
import { DAY, data, gist, isDoc } from './factory-policy.ts'
import type { ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'
import { GIT_SHA, gitRun, tryGit } from './git.ts'

type Fix = { fix: string; subject: string; lines: number }
const out = async (dir: string, args: string[], env: Record<string, string>) => {
  const r = await gitRun(dir, ['--literal-pathspecs', ...args], env)
  if (r.code !== 0) throw new Error(`git ${args[0]}: exit ${r.code}`)
  return r.stdout
}
// The commits of since..head, oldest first, that changed or removed LATE.lines or more lines that the landed commit (a
// merge: any commit it brought) wrote, by git blame; its tests and its texts aside. asked: a
// model reads them next (mayFix). It throws where git fails.
// ponytail: a PR merged by rebase lands as several commits, and only its last one is known here.
export async function laterFixes(
  dir: string,
  sha: string,
  since: string,
  head: string,
  env: Record<string, string>,
  asked: boolean,
) {
  const names = async (a: string, b: string, only: string[] = []) =>
    (await out(dir, ['diff', '--name-only', '--no-renames', '--ignore-submodules', '-z', a, b, '--', ...only], env))
      .split('\0')
      .filter(Boolean)
  const files = lateFiles(await names(`${sha}^1`, sha))
  if (!files.length) return []
  const own = new Set((await out(dir, ['rev-list', sha, `^${sha}^1`], env)).split('\n').filter(Boolean)),
    log = await out(
      dir,
      ['log', '--no-merges', '--reverse', '--format=%H%x09%s', `${since}..${head}`, '--', ...files],
      env,
    ),
    fixes: Fix[] = []
  for (const l of log.split('\n').filter(Boolean)) {
    const at = l.indexOf('\t'),
      fix = l.slice(0, at),
      subject = l.slice(at + 1)
    if (own.has(fix) || !mayFix(subject, asked)) continue
    let lines = 0
    for (const f of await names(`${fix}^`, fix, files)) {
      const at = oldLines(
        await out(dir, ['diff', '-U0', '--no-renames', '--no-ext-diff', `${fix}^`, fix, '--', f], env),
      )
      if (!at.length) continue // it only added
      const blame = await out(dir, ['blame', '-s', '-l', ...at.map((x) => `-L${x}`), `${fix}^`, '--', f], env)
      lines += blame.split('\n').filter((x) => own.has(x.split(' ', 1)[0]!)).length
    }
    if (lines >= LATE.lines) fixes.push({ fix, subject, lines })
  }
  return fixes
}

const REPAIRS = {
  id: 'defect',
  type: 'yesno' as const,
  text: "Did the later commit repair a mistake that the task's own change made? Answer no when it carries out a new wish, a change of mind or further work.",
}

// Late defects: a commit that repairs an item's landed work, its held window over or not. The decide model lets go what
// is surely none; the human rules on the rest. The item stays kept: its code is in use, and a dependent, a release go on.
// ponytail: a key put on the line again is looked at for its new run alone. Read factory_runs too if that hides defects.
export function createLate(cx: Deps, mods: () => Ctx) {
  const { bindings, db, get, gitEnv, halted, logHere, raw, settings, store } = cx
  // The model's sure no, else the human's; its state is cut after the redaction.
  async function ruled(r: ItemRow, f: Fix, dir: string, env: Record<string, string>) {
    const text = settings.redact(await out(dir, ['show', '--no-ext-diff', '--format=%B', f.fix], env))
    return mods().surely(
      r.project,
      REPAIRS,
      `The task ${r.key}:\n${data(settings.redact(r.prompt ?? '').slice(0, 8000))}\n\nThe later commit ${f.fix.slice(0, 12)}, which changed ${f.lines} lines that the task's change wrote:\n${data(text.slice(0, 16_000))}`,
    )
  }
  async function late(project: ProjectId, heads: Map<string, Promise<string>>, fetched: Parameters<Ctx['fetchOf']>[2]) {
    const dir = db.project(project)?.path
    if (!dir || halted(project) || settings.isMoved(project)) return
    const since = Date.now() - LATE.days * DAY,
      defects = Map.groupBy(store.defectsIn(project), (d) => `${d.key}\n${d.run}`),
      rs = store
        .itemsIn(project)
        .filter(
          (r) =>
            (r.merged_at ?? 0) > since
            && !r.race
            && !isDoc(r)
            && landed(placeOf(r), false)
            && !defects.get(`${r.key}\n${r.run}`)?.some((d) => d.state === 'defect'),
        )
    if (!rs.length) return
    const env = gitEnv(),
      remote = settings.remote(project)
    if ((await mods().fetchOf(dir, remote, fetched, env)).code !== 0) return
    const shas = new Map(store.merges(project).map((l) => [`${l.key}\n${l.run}`, l.reason ?? ''])),
      seen = store.lateSeen(project),
      tips = new Map<string, string | null>()
    let error: Error | undefined
    for (const r of rs) {
      const id = `${r.key}\n${r.run}`,
        sha = shas.get(id) ?? ''
      if (!GIT_SHA.test(sha)) continue
      const base = r.pr_base ?? db.workspace(r.workspace!)?.baseBranch ?? (await mods().headOf(dir, remote, heads, env))
      if (!tips.has(base)) tips.set(base, await tryGit(dir, ['rev-parse', `${remote}/${base}`], env))
      const head = tips.get(base),
        from = seen.get(id) ?? sha
      if (!head || head === from) continue
      const rows: (Fix & { by: Awaited<ReturnType<typeof ruled>> })[] = []
      try {
        for (const f of await laterFixes(dir, sha, from, head, env, !!mods().decideOf(project)))
          rows.push({ ...f, by: await ruled(r, f, dir, env) })
      } catch (e) {
        error ??= new Error(`${r.key}: ${(e as Error).message}`) // the others' turn still
        continue
      }
      // seen moves with its finds alone: a poll cut short looks again
      const now = get(project, r.key)
      if (cx.down || now?.run !== r.run) continue
      raw.transaction(() => {
        for (const { by, ...f } of rows) {
          const no = by?.answer === 'no'
          store.putDefect(now, { ...f, state: no ? 'no' : 'suspect', by: by?.by ?? null, usd: by?.usd ?? 0 })
          const what = `${f.fix.slice(0, 12)} changed ${f.lines} of its lines: ${gist(settings.redactStored(f.subject))}`
          logHere(
            now,
            no ? `no defect: ${what}` : { code: 'forHuman', text: `a defect? ${what}` },
            by ? { by: by.by, p: by.p } : {},
          )
        }
        store.setLateSeen(now, head)
      })()
      if (rows.length) bindings.shown(now)
    }
    if (error) throw error // prPoll says it once
  }
  const rule = (r: ItemRow, state: 'defect' | 'no', then?: (fix: Fix) => void) => {
    const d = suspectOf(store.defectsOn(r))! // the act's wait is open (refusalOf)
    raw.transaction(() => {
      store.setDefect(d, state)
      const what = `${d.fix.slice(0, 12)}: ${gist(settings.redactStored(d.subject))}`
      logHere(r, `${state === 'defect' ? 'a defect, repaired by' : 'no defect in'} ${what}`, { by: 'the human' })
      then?.(d)
    })()
    bindings.shown(r)
    return d
  }
  return {
    acts: {
      // Its lessons are harmed, the help of its window's end taken back; its search row says it; a lesson is proposed.
      defect(r) {
        const d = rule(r, 'defect', () => {
          mods().credit(r, 'harmed', placeOf(r) === 'kept')
          if (isEnd(placeOf(r))) mods().indexEnd(r, placeOf(r), null)
        })
        void mods().lessonFrom(r, 'a defect found late', `a later commit repaired it: ${d.subject}`, {
          dir: db.project(r.project)?.path,
          args: ['show', '--shortstat', '--format=', d.fix],
        })
      },
      notDefect: (r) => void rule(r, 'no'),
    } satisfies Partial<Effects>,
    late,
  }
}
