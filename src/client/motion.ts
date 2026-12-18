// The line's motion (DD-130, DD-133): a change of state moves, a healthy line stays still. Each list read is set
// against the host's last (none: the first read, nothing moves); what changed is noted by its kind and
// key, the frontends draw it while it is new (ageOf). A row's key: host/project/key; a project's: host/project; a
// provider's: host/agent:account; a tag's: host/project/tag.
import { ttlCache } from '../cache.ts'
import { asProjectId } from '../ids.ts'
import type { FactoryItem, Result } from '../protocol.ts'
import { waitOf, placeOf, takesWip } from '../protocol.ts'
import { eventId, logId } from './factory-log.ts'
import { candidateOf, critsOf, factsOf, MERGE_FACTS, RELEASE_FACTS, standing } from './lane.ts'

// step: its state or run changed (the newest station enters, the TUI types it); flash: a verdict, an acceptance, a
// question, a stop (it leaves running for the human), a project's line halted; beam: its station's scale (criteria,
// merge or release facts) changed, lit the glyphs that did; decide: a decision came for its run; arrive: on the line,
// not on the last read; drop: dropped; join: joined the release candidate; probe: a provider out failed a probe again;
// tag: a release tagged; doing: where it stands said otherwise; log: a journal line (factory-log.ts journal, its id)
// new to this read.
export type Motion =
  | 'step'
  | 'flash'
  | 'beam'
  | 'decide'
  | 'arrive'
  | 'drop'
  | 'join'
  | 'probe'
  | 'tag'
  | 'doing'
  | 'log'
export const MOTION_MS = 2000 // the longest any motion is drawn
const marks = ttlCache<number[]>(MOTION_MS, 1000) // its lit glyphs (a beam's), else []

const flashOn = (o: FactoryItem, i: FactoryItem) =>
  (!!i.verdict && (o.verdict?.run !== i.verdict.run || o.verdict.round !== i.verdict.round))
  || (!!i.acceptedBy && !o.acceptedBy)
  || (!!i.signed && i.signed !== o.signed)
  || (!!waitOf(i, 'question') && !waitOf(o, 'question'))
  || (takesWip(placeOf(o)) && placeOf(i) === 'hold')
// the scale its current station shows: the review's criteria, the merge's facts, the release's
const scaleOf = (i: FactoryItem): string[] => {
  const merge = waitOf(i, 'merge'),
    release = placeOf(i) === 'window' && waitOf(i, 'release')
  return placeOf(i) === 'review'
    ? critsOf(i.prompt, i.verdict).map((c) => c.mark)
    : merge?.why
      ? factsOf(merge.why, MERGE_FACTS).map((f) => f.mark)
      : release
        ? factsOf(release.why, RELEASE_FACTS).map((f) => f.mark)
        : []
}

type List = Pick<Result<'factory.list'>, 'items' | 'projects' | 'decisions' | 'providers'>
  & Partial<Pick<Result<'factory.list'>, 'log' | 'events'>>
export function noteMotion(host: string, prev: List | undefined, next: List, now = Date.now()) {
  if (!prev) return
  const note = (m: Motion, k: string, lit: number[] = []) => marks.set(`${m}:${k}`, lit, now)
  const was = new Map(prev.items.map((i) => [`${i.project}/${i.key}`, i])),
    joined = new Set(candidateOf(prev.items).map((i) => `${i.project}/${i.key}`)),
    decided = new Set(prev.decisions.map((d) => d.id)),
    // a project the last read had: a row new to it arrives; a project new to the host (or the screen) just shows
    known = new Set([
      ...prev.items.map((i) => i.project),
      ...Object.keys(prev.projects).filter((p) => prev.projects[asProjectId(p)]!.config),
    ])
  for (const i of next.items) {
    const ik = `${i.project}/${i.key}`,
      k = `${host}/${ik}`,
      o = was.get(ik)
    if (!o) {
      if (known.has(i.project)) note('arrive', k)
      continue
    }
    if (placeOf(o) !== placeOf(i) || o.run !== i.run) note('step', k)
    if (flashOn(o, i)) note('flash', k)
    if (placeOf(i) === 'dropped' && placeOf(o) !== 'dropped') note('drop', k)
    if (placeOf(i) === placeOf(o)) {
      const a = scaleOf(o),
        b = scaleOf(i),
        lit = b.flatMap((m, n) => (m !== a[n] ? [n] : []))
      if (a.length && lit.length) note('beam', k, lit) // a scale that just showed lights nothing
    }
    // where it stands, its counts aside (turns, ago, its place in the queue): a healthy build's turns retype nothing
    const doing = (x: FactoryItem, l: List) =>
      standing(x, l.items, l.projects[x.project]?.config, now).text.replace(/\d+/g, '#')
    if (doing(o, prev) !== doing(i, next)) note('doing', k)
  }
  for (const i of candidateOf(next.items))
    if (!joined.has(`${i.project}/${i.key}`)) note('join', `${host}/${i.project}/${i.key}`)
  for (const d of next.decisions) if (!decided.has(d.id)) note('decide', `${host}/${d.project}/${d.key}`)
  const waits = new Map(prev.providers.map((x) => [x.key, x.waits]))
  for (const x of next.providers) if ((waits.get(x.key) ?? Infinity) < x.waits) note('probe', `${host}/${x.key}`)
  const read = new Set([...(prev.log ?? []).map(logId), ...(prev.events ?? []).map(eventId)])
  for (const id of [...(next.log ?? []).map(logId), ...(next.events ?? []).map(eventId)])
    if (!read.has(id)) note('log', `${host}/${id}`)
  for (const [p, { halted, releases }] of Object.entries(next.projects)) {
    const o = prev.projects[asProjectId(p)]
    if (halted && !o?.halted) note('flash', `${host}/${p}`)
    const had = new Set((o?.releases?.tags ?? []).map((x) => x.tag))
    for (const x of releases?.tags ?? []) if (!had.has(x.tag)) note('tag', `${host}/${p}/${x.tag}`)
  }
}
// ms since the motion was noted for k; Infinity: none within MOTION_MS. litOf: the glyphs a beam lit.
export const ageOf = (m: Motion, k: string, now = Date.now()) => marks.age(`${m}:${k}`, now) ?? Infinity
export const litOf = (k: string, now = Date.now()) => marks.get(`beam:${k}`, now) ?? []
