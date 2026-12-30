// The engine that keeps two folders equal, as the center of a folder sync (folders/folders.ts) uses it. It knows pairs, not
// groups, hubs or machines. One implementation: folders/mutagen.ts.
import type { ConflictFile, ProblemFile } from '../../protocol.ts'

export type PairId = string // lowercase hex, at most 63 characters

// A folder here, by its real path, and the one that `hostd --folder <id>` leads to (folders/link.ts).
export type Pair = { id: PairId; root: string; ignore: string[] }

export type PairState = {
  id: PairId
  paused: boolean
  connected: boolean
  // ok: equal as far as it knows. halted: one side lost its folder or all of its files, so the engine stopped the pair by
  // itself, and deleted nothing. It may never resume: one new file there, and the others count as deleted.
  status: 'ok' | 'busy' | 'halted'
  error?: string
  problems: number // files that could not sync
  conflicts: number // files that both sides changed: each side keeps its own
  conflictFiles: ConflictFile[] // the first of them, at most MAX_FOLDER_FILES
  problemFiles: ProblemFile[]
}

export interface FolderEngine {
  version: string
  used(): boolean // it has data on this disk: pairs of an earlier run may be there
  ready(): Promise<void> // starts the engine, and its install first. A throw says what it waits for, kind installing
  list(): Promise<PairState[]> // starts nothing. A throw: nothing is known
  // Each settles once it is done, and throws if it is not.
  keep(pair: Pair): Promise<void> // a new pair, with no history: nothing counts as deleted
  pause(id: PairId): Promise<void>
  resume(id: PairId): Promise<void> // a paused pair, or one to connect again now
  end(id: PairId): Promise<void> // with its history
  // A watch of the disk can go silent with no error (folders/watch.ts).
  rewatch(): Promise<void> // the system's change events started again: each pair that runs watches its disk anew
  recheck(): Promise<void> // each pair that runs looks at all of both sides now, for what its watch missed
  clear(): Promise<void> // ends every pair with its history, and the engine. It starts again only when asked to
  stop(): void
}
