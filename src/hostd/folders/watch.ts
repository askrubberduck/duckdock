// A folder sync learns of a change on the disk from a watch, and a watch can go silent with no error. Then the sync sends
// the changes of this machine only once something else wakes it.
// - macOS tells each watch its changes through fseventsd. When the system starts fseventsd again, each watch made before
//   stays silent. A new pid of fseventsd is that start. Seen on a Mac under memory pressure (2026-12-22).
// - Any other silence: a full look now and then finds what a watch missed.
import type { Lifetime } from '../../lib/lifetime.ts'
import { Duration } from '../../lib/time.ts'
import { runFile } from '../../node/proc.ts'

const FSEVENTSD_MS = 30_000,
  RECHECK_MS = 10 * Duration.Minute

export function keepWatching(
  life: Pick<Lifetime, 'every'>,
  o: { rewatch: () => void; recheck: () => void; log: (s: string) => void },
) {
  life.every(RECHECK_MS, o.recheck, { unref: true, name: 'timer folder recheck' })
  if (process.platform !== 'darwin') return
  let last: string | undefined
  const look = async () => {
    const r = await runFile(['pgrep', '-x', 'fseventsd'], { timeoutMs: 5000 }).catch(() => undefined)
    const pid = r?.code === 0 ? r.stdout.trim() : ''
    if (!pid) return // not known now: the next look compares with the last pid that was
    if (last !== undefined && last !== pid) {
      o.log('folders: macOS started its file events again: the sync watches this disk anew')
      o.rewatch()
    }
    last = pid
  }
  void look() // now: the engine starts later, and a start of fseventsd before the first look would go unseen
  life.every(FSEVENTSD_MS, look, { unref: true, name: 'timer fseventsd' })
}
