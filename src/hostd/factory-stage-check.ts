import { because, placeOf } from '../protocol.ts'
import { failOf } from './factory-steps.ts'
import type { ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'
import { limits } from './limits.ts'
import { runCheck } from './scripts.ts'

// The check stage: the project's check, in the worktree as its scripts run (scripts.ts), before a round's reviewers.
export function createCheck(cx: Deps, mods: () => Ctx) {
  const { chat, db, gone, log, transition, hold, raw, send, patch, settings, apply, store } = cx
  // A pass goes to the reviewer (its tail in the brief), a failure or the cap back to the builder, an attempt as a claim
  // with no commits is. A restart mid-run runs it again. A flake (runCheck) passes, its files recorded.
  async function check(r: ItemRow, names: string[]) {
    const dir = db.workspace(r.workspace!)?.dir
    if (!dir) return hold(r, because('workspaceGone', {}))
    store.dropFlakes(r) // a restart's: this run of the round's check records its own
    const out = await runCheck(settings, r.project, names, dir, limits.factoryCheckMs)
    if (!apply(r)) return
    if (!out.failed) {
      raw.transaction(() => {
        for (const f of out.flaky ?? []) store.putFlake(r, f.file)
        patch(r, { check_out: out.tail })
      })()
      if (out.flaky)
        log(
          r,
          placeOf(r),
          placeOf(r),
          `check passed on a rerun of ${out.flaky.map((f) => f.file).join(', ')}: a flake\n${out.flaky.flatMap((f) => f.fails).join('\n')}`,
        )
      return mods().again(r)
    }
    const how = `${out.failed.name}: ${out.failed.how}`,
      what = because('checkFailed', { how })
    if (failOf(r) === 'hold') return hold(r, what)
    const s = chat(r)
    if (!s) return gone(r)
    transition(r, 'build', what, { attempts: r.attempts + 1, stall: 0 })
    await send(
      r,
      s.id,
      `duckdock factory: the project's check failed on your work (${how}). Its output's end:\n\n---\n${out.tail || '(no output)'}\n---\n\nFix it on this branch, commit, leave the tree clean, then stop.`,
      'check',
    )
  }
  return { check }
}
