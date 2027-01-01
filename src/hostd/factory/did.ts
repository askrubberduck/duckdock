// What the line did by itself, how its merges went, and the human's way back.
import { Duration } from '../../lib/time.ts'
import {
  type AlonePast,
  didUndo,
  FOREMAN_PAST_DAYS,
  type ForemanDid,
  HostError,
  type Params,
  placeOf,
  type ProjectId,
  MERGED,
  type Result,
  titleOf,
  HUMAN_BY,
} from '../../protocol.ts'
import type { Ctx, Deps } from './factory.ts'
import { aloneRests } from './policy/merge.ts'
import type { RuledRow } from './store/store.ts'

const DAYS = 7 // how long an act shows

export function createDid(cx: Deps, mods: () => Ctx) {
  const { config, db, get, settings, store } = cx
  // What the human may still do about it: the run is the item's own, at a place that the way back starts from. A stop is
  // for the run's latest act, while no move of the human's made the work theirs.
  function undoOf(x: RuledRow): ForemanDid['undo'] {
    const r = get(x.project, x.key)
    if (x.undone || !r || r.run !== x.run) return undefined
    const undo = didUndo(x.kind, placeOf(r))
    return undo === 'stop' && (store.ruledOn(r).some((y) => y.id > x.id) || store.movedSince(r, HUMAN_BY, x.ts))
      ? undefined
      : undo
  }
  function viewOf(x: RuledRow): ForemanDid {
    const r = get(x.project, x.key),
      undo = undoOf(x)
    return {
      id: x.id,
      project: x.project,
      key: x.key,
      title: r ? titleOf(r.prompt) : x.key,
      kind: x.kind,
      act: x.act,
      ts: x.ts,
      ...(x.words && { words: x.words }),
      ...(x.proof && { proof: JSON.parse(x.proof) }),
      ...(x.stop && { stop: JSON.parse(x.stop) }),
      ...(undo && { undo }),
      ...(x.undone && { undone: true as const }),
    }
  }
  return {
    // The last days' acts, the newest first.
    didOf: (project: ProjectId | undefined): ForemanDid[] =>
      settings.redactStored(
        (project === undefined ? db.projects().map((p) => p.id) : [project])
          .filter((id) => config(id))
          .flatMap((id) => store.ruledSince(id, Date.now() - DAYS * Duration.Day).map(viewOf)),
      ),
    api: {
      foreman_past(p: Params<'factory.foreman_past'>): Result<'factory.foreman_past'> {
        const now = Date.now(),
          since = now - FOREMAN_PAST_DAYS * Duration.Day
        const alone = Object.fromEntries(
          (['small', 'usual'] as const).map((size) => {
            const xs = store.aloneSince(p.project, MERGED[size], since),
              rests = aloneRests(xs, now)
            return [size, { n: xs.length, undone: xs.filter((x) => x.undone).length, ...(rests && { rests }) }]
          }),
        ) as AlonePast
        return { alone, week: mods().weekSpent(p.project) }
      },
      async foreman_undo(p: Params<'factory.foreman_undo'>): Promise<Result<'factory.foreman_undo'>> {
        const x = store.ruled(p.id)
        if (!x || x.project !== p.project) throw new Error(`the foreman did nothing ${p.id} in project ${p.project}`)
        const r = get(x.project, x.key),
          undo = undoOf(x)
        if (!r || !undo) throw new HostError('stale', `${x.key} has gone on: this cannot be taken back now`)
        if (undo === 'answer') {
          const text = p.text?.trim()
          if (!text) throw new Error('text is empty: it is the right answer')
          mods().correct(r, x.about ?? '', text)
          void mods().keepWords(r, x.about ?? '', text)
        } else await mods().act({ project: x.project, key: x.key, act: { do: 'stop' } })
        store.ruledUndone(x.id)
        return {}
      },
    },
  }
}
