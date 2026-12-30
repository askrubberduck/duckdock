// A host's archive: its meta, status, files and limits, and the move cap. Free of zod and node imports: the app bundles it.

// A host dir's archive.json (src/archive.ts): the host's home and duckdock (a restore checks the home), the last pull's
// end and size; error: the files it could not take (the rest it took), the first one's why.
// roots: the host's transcript dirs as it listed them (absolute): a restore may write under them, a host's own
// CLAUDE_CONFIG_DIR or CODEX_HOME too, which the target's fresh state.db does not name yet.
export type ArchiveMeta = {
  home: string
  version: string
  at: number
  files: number
  size: number
  roots?: string[]
  cleaned?: { files: number; bytes: number } // what this run's archive.clean deleted on the host
  error?: string
}
// What a frontend shows of it. tried: the last run's start; error: its failure, cleared by the next good one; running:
// one under way.
export type ArchiveStatus = Partial<ArchiveMeta> & { tried?: number; error?: string; running?: boolean }
// A file of the archive set. path: under the host's $HOME relative, else absolute. kind: how a pull follows it (tail: it
// only grows, so the new end; blocks: a snapshot whose changed ARCHIVE_BLOCK blocks, by their sha256 hex; whole: once its
// size or mtime changed). mtime: ms.
export type ArchiveFile = {
  path: string
  size: number
  mtime: number
  kind: 'tail' | 'blocks' | 'whole'
  blocks?: string[]
}
export const ARCHIVE_BLOCK = 1 << 20
// archive.clean's most files a call: a client sends more in several.
export const ARCHIVE_CLEAN_MAX = 5000
// Host settings checkpoints' every when unset (hostd/sessions/checkpoints.ts), in minutes.
export const CHECKPOINT_EVERY = 15
// A move's bundle (and its chats) cap: the client checks it before relaying, hostd in blob.write.
export const MAX_MOVE_BYTES = 200 << 20
