// What is at a synced folder's path. The disk may answer late or never (a network share, a stick that died), and a
// synchronous call would then hold all of hostd. So the periodic checks, a status and a pass ask here: off this thread,
// for a limited time, with one question a path in flight. A dead disk holds one thread for each of its paths, no more.
import { randomUUID } from 'node:crypto'
import { type BigIntStats, realpathSync, statSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { limits } from '../../node/limits.ts'
import { userHome, within } from '../../node/proc.ts'

// real: without a link in it; what is not there stays as written, after the real place of what is. silent: no answer.
// dir: which directory it is, with the time it was made, as each new disk may count its inodes from the same number.
// disk: the number of its device, or "home" for that of the human's home: a reboot may change that one, and it was never
// away.
export type Place = { real: string; is: 'dir' | 'other' | 'none' | 'silent'; dir?: string; disk?: string }
// An open folder (AllowedFolder), or the center's copy of one. No disk: it is away, and has its new id already.
export type Opened = { id: string; real: string; dir: string; disk?: string }

export const placeFs = { realpath, stat, statSync } // a test makes one that never answers, or is on another disk

export const isIn = (o: Pick<Place, 'dir' | 'disk'>, at: Place | undefined) => at?.dir === o.dir && at?.disk === o.disk

// What an answer makes of an open folder, if it changes it. One that was away may come back without its last writes, or
// as an older copy, and with the old history each file that it lacks would count as deleted. So it gets a new id, which
// begins a new history, as it is seen away: nothing is lost, and what was deleted meanwhile may come back.
// Away unseen, as hostd was down or between two checks, shows only as another device number. This misses a disk that
// gets the same number again: macOS gives it to one that is back before another disk comes, and Linux may too. Then the
// old history goes on, and a file that the disk lost meanwhile is deleted on the other machines.
export function renewed<T extends Opened>(o: T, at: Place): T | undefined {
  if (at.is === 'silent' || isIn(o, at)) return // no answer does not tell that it was away
  if (at.dir !== o.dir) return o.disk ? { ...o, id: randomUUID(), disk: undefined } : undefined
  return { ...o, id: o.disk ? randomUUID() : o.id, disk: at.disk }
}

export const realOf = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    const d = dirname(path)
    return d === path ? path : join(realOf(d), basename(path))
  }
}
async function realLater(path: string): Promise<string> {
  try {
    return await placeFs.realpath(path)
  } catch {
    const d = dirname(path)
    return d === path ? path : join(await realLater(d), basename(path))
  }
}
const found = (real: string, st: BigIntStats): Place =>
  st.isDirectory()
    ? {
        real,
        is: 'dir',
        dir: `${st.ino}-${st.birthtimeNs}`,
        disk: st.dev === statSync(userHome(), { bigint: true }).dev ? 'home' : `${st.dev}`,
      }
    : { real, is: 'other' }
const failed = (real: string, e: unknown): Place => ({
  real,
  is: ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '') ? 'none' : 'silent',
})

export type Places = ReturnType<typeof createPlaces>
// seen: each answer, in the step that makes it the last one. So what it changes is written before anyone goes by it.
export function createPlaces(seen: (path: string, at: Place) => void) {
  const asked = new Map<string, { answer: Promise<Place>; until: number }>(),
    last = new Map<string, Place>()
  const set = (path: string, p: Place) => (last.set(path, p), seen(path, p), p)
  async function look(path: string) {
    const real = await realLater(path)
    return placeFs.stat(real, { bigint: true }).then(
      (st) => found(real, st),
      (e: unknown) => failed(real, e),
    )
  }
  return {
    ask(path: string): Promise<Place> {
      let a = asked.get(path)
      if (!a) {
        const answer = look(path)
          .then((p) => set(path, p))
          .finally(() => asked.delete(path))
        asked.set(path, (a = { answer, until: Date.now() + limits.folderProbeMs }))
      }
      // Asked again while it hangs: no second wait.
      return within(a.answer, a.until - Date.now(), () =>
        set(path, { real: last.get(path)?.real ?? path, is: 'silent' }),
      )
    },
    // The last answer.
    last: (path: string) => last.get(path),
    // Synchronous, for what starts or changes in the same step. Only right after ask had an answer for this very path,
    // with no other await between. A disk that hangs in that gap still holds hostd: accepted, as only this step is in it.
    now(path: string): Place {
      const real = realOf(path)
      try {
        return set(path, found(real, placeFs.statSync(real, { bigint: true })))
      } catch (e) {
        return set(path, failed(real, e))
      }
    },
  }
}
