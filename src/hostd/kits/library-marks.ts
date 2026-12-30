// A kit library's marks (kits/library.ts keeps them in <home>/library.json, the mock in memory): what a hub's move may do
// to it. Each names the other library by its id, not by its host's alias alone: "local" is another computer for each
// client. live: no pending. waits: pending is its source, move the one copy it takes (none: no copy lands). frozen:
// pending is its target. wiped: what is here is no one's only copy, it never serves as a source till a copy lands.
// A copy lands only where nothing is kept (holds) or where it is wiped.
import type { z } from 'zod'

import { HostError, LIBRARY_FORMAT, type LibraryState, type Params, readsLibrary } from '../../protocol.ts'
import type { libraryJson } from '../../schema/kit.ts'

export type Marks = z.infer<typeof libraryJson>

// What the library holds: anything (kits, secrets, group folders, automations), and the format that takes (LibraryState.needs).
export type Held = { holds: boolean; needs?: number }

export const stateOf = (m: Marks, h: Held): LibraryState => ({
  id: m.id,
  format: LIBRARY_FORMAT,
  ...(h.needs && { needs: h.needs }),
  ...(m.pending && { pending: m.pending.host }),
  ...(m.pending?.id && { pendingId: m.pending.id }),
  ...(m.pending?.move && { move: m.pending.move }),
  ...(m.frozen && { frozen: m.frozen }),
  ...(m.wiped && { wiped: m.wiped }),
  ...(m.wipe?.length && { wipe: m.wipe }),
  ...(h.holds && { holds: true as const }),
})

// A library that is no source takes no change: the copy would undo it.
export const notPending = ({ pending, frozen }: Marks) => {
  if (pending && frozen) throw new Error(`the kit library moves to ${pending.host}: change it there`)
  if (pending)
    throw new Error(`the kit library waits for its copy from ${pending.host}; wait for it, or start again here`)
}
export const notWiped = (m: Marks) => {
  if (m.wiped) throw new Error(`the vault moved to ${m.pending?.host}`)
}
// What this machine is to its groups' folders (folders/folders.ts). elsewhere: it is a hub's member, or joined a hub.
// center: it syncs them. held: a move has begun, from here or to here, and may still be undone. over: another is the
// center now.
export const centerIs = (
  { pending, wiped }: { pending?: unknown; wiped?: true },
  elsewhere: boolean,
): 'center' | 'held' | 'over' => (elsewhere || wiped ? 'over' : pending ? 'held' : 'center')
const self = (m: Marks, id: string | undefined) => {
  if (id !== m.id) throw new HostError('stale', 'this host holds another kit library than the one shown')
}
const empty = (m: Marks, holds: boolean, from: string) => {
  if (holds && !m.wiped)
    throw new HostError(
      'choose',
      `the kit library here holds kits, secrets, group folders or automations: no copy from ${from} lands over it. Choose which one to keep, and start again on the other`,
    )
}

// kit.pending (protocol.ts) on m; m itself: nothing to write.
export function marked(m: Marks, p: Params<'kit.pending'>, h: Held): Marks {
  if (p.from === null) {
    if (m.frozen) throw new Error(`the kit library moves to ${m.pending?.host}: it cannot start again here`)
    if (p.seen?.pending !== m.pending?.host || p.seen?.move !== m.pending?.move)
      throw new HostError('stale', 'the kit library here changed since it was shown; look again')
    return { id: m.id }
  }
  const pending = { host: p.from, ...(p.id && { id: p.id }), ...(p.move && { move: p.move }) },
    { pending: at, frozen, ...rest } = m,
    waits = at && !frozen
  switch (p.op) {
    case 'freeze':
      self(m, p.self)
      if (!p.id || !p.move) throw new Error('freeze needs the id of the library it moves to, and the move')
      if (frozen && at?.move === p.move) return m
      if (at || m.wiped) throw new Error(`the kit library here is no source: it is marked for ${at?.host}`)
      // else the target refuses the copy, and this library stays frozen
      if (h.needs && !readsLibrary(p.format ?? 0, h.needs))
        throw new HostError(
          'refused',
          `the kit library has a newer format than ${p.from} or this client reads: update duckdock on both to move it`,
        )
      return { ...rest, pending, frozen: true }
    case 'unfreeze':
      if (!frozen || m.wiped || at?.move !== p.move)
        throw new Error(`the kit library here is not frozen for ${p.from}, or is erased`)
      return rest
    case 'cancel':
      if (!waits) throw new Error('the kit library here waits for no copy: it may have landed')
      if (at.move !== p.move) throw new HostError('stale', 'the kit library here waits for another move')
      return { ...rest, pending: { host: p.from, ...(p.id && { id: p.id }) } }
    case 'lift': {
      if (!waits || at.id !== p.id || at.move !== p.move) return m
      const { move: _, ...stopped } = at
      return m.wiped ? { ...m, pending: stopped } : rest // a wiped one never serves as an empty source
    }
  }
  if (p.from === 'local' && !p.id)
    throw new Error('local is another computer for each client: its library id is needed')
  if (frozen && !m.wiped)
    throw new Error(
      `the kit library here may hold the only copy of the secrets: it moves to ${at?.host}, and is not erased yet`,
    )
  if (p.move && m.wipe?.some((w) => w.move === p.move)) return m // its copy landed meanwhile
  empty(m, h.holds, p.from)
  return { ...rest, pending }
}

export const exported = (m: Marks, id: string) => {
  self(m, id)
  if (m.wiped) throw new Error(`the vault moved to ${m.pending?.host}: there is nothing here to copy`)
  if (!m.frozen || !m.pending?.move)
    throw new Error('the kit library is not frozen: an edit after the copy would be lost')
  return { id: m.id, move: m.pending.move, wipe: m.wipe ?? [] }
}
// The marks once the snapshot of from is in place; m itself: it landed before, its reply was lost.
export const imported = (m: Marks, from: ReturnType<typeof exported>, holds: boolean): Marks => {
  if (m.wipe?.some((w) => w.move === from.move)) return m
  const at = m.pending
  if (!at || m.frozen || at.id !== from.id || at.move !== from.move)
    throw new Error('the kit library here does not wait for this copy')
  empty(m, holds, at.host)
  const now = [...from.wipe.filter((w) => w.id !== from.id), { host: at.host, id: from.id, move: from.move }],
    kept = (m.wipe ?? []).filter((w) => !now.some((n) => n.id === w.id)), // its own, still due
    wipe = [...kept, ...now]
  return { id: m.id, wipe: wipe.filter((w) => w.id !== m.id) }
}
export const wiped = (m: Marks, p: Params<'library.wipe'>): Marks => {
  self(m, p.self)
  if (!m.frozen || m.pending?.move !== p.move)
    throw new Error('the kit library here is not frozen for it: its vault stays')
  if (m.wiped) return m
  const { wipe: _, ...rest } = m // moved on with the copy
  return { ...rest, wiped: true }
}
export const wipedOff = (m: Marks, p: Params<'library.wiped'>): Marks => ({
  ...m,
  wipe: m.wipe?.filter((w) => w.id !== p.id),
})
