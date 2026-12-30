// The line's motion (DD-130, DD-133): a change of state moves, a healthy line stays still. Each list read is set
// against the host's last (none: the first read, nothing moves); what changed is noted by its kind and
// key, the app draws it while it is new (ageOf). A ticket's key: host/project/key; a tag's: host/project/tag.
import { ttlCache } from '../../lib/cache.ts'
import type { FactoryItem, Result } from '../../protocol.ts'
import { waitOf, placeOf, takesWip } from '../../protocol.ts'
import { asProjectId } from '../../protocol/ids.ts'
import { candidateOf } from './lane.ts'

// step: its state or run changed; flash: a verdict, an acceptance, a question, a stop (it leaves running for the
// human); join: joined the release candidate; tag: a release tagged.
type Motion = 'step' | 'flash' | 'join' | 'tag'
export const MOTION_MS = 2000 // the longest any motion is drawn
const marks = ttlCache<true>(MOTION_MS, 1000)

const flashOn = (o: FactoryItem, i: FactoryItem) =>
  (!!i.verdict && (o.verdict?.run !== i.verdict.run || o.verdict.round !== i.verdict.round))
  || (!!i.acceptedBy && !o.acceptedBy)
  || (!!i.signed && i.signed !== o.signed)
  || (!!waitOf(i, 'question') && !waitOf(o, 'question'))
  || (takesWip(placeOf(o)) && placeOf(i) === 'hold')

type List = Pick<Result<'factory.list'>, 'items' | 'projects'>
export function noteMotion(host: string, prev: List | undefined, next: List, now = Date.now()) {
  if (!prev) return
  const note = (m: Motion, k: string) => marks.set(`${m}:${k}`, true, now)
  const was = new Map(prev.items.map((i) => [`${i.project}/${i.key}`, i])),
    joined = new Set(candidateOf(prev.items).map((i) => `${i.project}/${i.key}`))
  for (const i of next.items) {
    const ik = `${i.project}/${i.key}`,
      k = `${host}/${ik}`,
      o = was.get(ik)
    if (!o) continue
    if (placeOf(o) !== placeOf(i) || o.run !== i.run) note('step', k)
    if (flashOn(o, i)) note('flash', k)
  }
  for (const i of candidateOf(next.items))
    if (!joined.has(`${i.project}/${i.key}`)) note('join', `${host}/${i.project}/${i.key}`)
  for (const [p, { releases }] of Object.entries(next.projects)) {
    const o = prev.projects[asProjectId(p)]
    const had = new Set((o?.releases?.tags ?? []).map((x) => x.tag))
    for (const x of releases?.tags ?? []) if (!had.has(x.tag)) note('tag', `${host}/${p}/${x.tag}`)
  }
}
// ms since the motion was noted for k; Infinity: none within MOTION_MS.
export const ageOf = (m: Motion, k: string, now = Date.now()) => marks.age(`${m}:${k}`, now) ?? Infinity
