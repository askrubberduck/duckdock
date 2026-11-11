// The line's motion (DD-130): a change of state moves, a healthy line stays still. Each list read is set against the
// host's last (none: the first read, nothing moves), as notePulses. A row's key: host/project/key; a project's:
// host/project.
import { ttlCache } from '../cache.ts'
import { RUNNING, type FactoryItem, type ProjectId } from '../protocol.ts'

// STEP_MS: a new step stamps in (the app) or types in (the TUI); FLASH_MS: a row or a stopped line flashes.
export const STEP_MS = 2000
export const FLASH_MS = 1600
// The app's stamp (style.css fac-stamp, 380 ms) while its step is this new: a later render drops it.
export const STAMP_MS = 400
const steps = ttlCache<number>(STEP_MS),
  flashes = ttlCache<number>(FLASH_MS)

// A row flashes on a verdict, an acceptance, a question, or a stop (it leaves running for the human).
const flashOn = (o: FactoryItem, i: FactoryItem) =>
  (!!i.verdict && (o.verdict?.run !== i.verdict.run || o.verdict.round !== i.verdict.round))
  || (!!i.acceptedBy && !o.acceptedBy)
  || (!!i.signed && i.signed !== o.signed)
  || (!!i.asking && !o.asking)
  || (RUNNING.includes(o.state) && i.state === 'waiting-human')

type List = { items: FactoryItem[]; halted: Record<ProjectId, unknown> }
export function noteMotion(host: string, prev: List | undefined, next: List, now = Date.now()) {
  if (!prev) return
  const was = new Map(prev.items.map((i) => [`${i.project}/${i.key}`, i]))
  for (const i of next.items) {
    const o = was.get(`${i.project}/${i.key}`),
      k = `${host}/${i.project}/${i.key}`
    if (!o) continue
    if (o.state !== i.state || o.run !== i.run) steps.set(k, now, now)
    if (flashOn(o, i)) flashes.set(k, now, now)
  }
  for (const p of Object.keys(next.halted)) if (!(p in prev.halted)) flashes.set(`${host}/${p}`, now, now)
}
// ms since the row's step changed, or since it (or the project) flashed; Infinity: not within STEP_MS / FLASH_MS.
const age = (c: typeof steps, k: string, now: number) => {
  const at = c.get(k, now)
  return at === undefined ? Infinity : now - at
}
export const stepAge = (k: string, now = Date.now()) => age(steps, k, now)
export const flashAge = (k: string, now = Date.now()) => age(flashes, k, now)
