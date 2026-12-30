// The check stage: the project's check, in the worktree as its scripts run (scripts.ts), before a round's reviewers, or
// before the PR of an item with none.
import { Duration } from '../../../lib/time.ts'
import { limits } from '../../../node/limits.ts'
import { because } from '../../../protocol.ts'
import { runCheck } from '../../scripts.ts'
import type { Ctx, Deps } from '../factory.ts'
import type { ItemRow } from '../store/store.ts'

export function createCheck(cx: Deps, mods: () => Ctx) {
  const { db, leads, logHere, hold, raw, patch, settings, apply, store } = cx
  // A pass goes on (its tail in the reviewer's brief), a failure or the cap back to the builder. A restart mid-run runs it again. A flake (runCheck) passes, its files recorded.
  async function check(r: ItemRow, names: string[]) {
    const dir = db.workspace(r.workspace!)?.dir
    if (!dir) return hold(r, because('workspaceGone', {}))
    store.dropFlakes(r) // a restart's: this run of the round's check records its own
    const minutes = cx.stepsIn(r).find((s) => s.id === 'check')?.minutes
    const out = await runCheck(
      settings,
      r.project,
      names,
      dir,
      minutes ? minutes * Duration.Minute : limits.factoryCheckMs,
    )
    if (!apply(r)) return
    if (!out.failed) {
      raw.transaction(() => {
        for (const f of out.flaky ?? []) store.putFlake(r, f.file)
        patch(r, { check_out: out.tail })
      })()
      if (out.flaky)
        logHere(
          r,
          `check passed on a rerun of ${out.flaky.map((f) => f.file).join(', ')}: a flake\n${out.flaky.flatMap((f) => f.fails).join('\n')}`,
        )
      return mods().again(r)
    }
    const how = `${out.failed.name}: ${out.failed.how}`,
      what = because('checkFailed', { how })
    if (leads(r, 'fail') === 'hold') return hold(r, what)
    await mods().sendBack(r, 'fail', what, {
      note: 'check',
      text: `duckdock factory: the project's check failed on your work (${how}). Its output's end:\n\n---\n${out.tail || '(no output)'}\n---\n\nFix it on this branch, commit, leave the tree clean, then stop.`,
    })
  }
  return { check }
}
