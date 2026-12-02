// archive.list / archive.read: the host's archive set for a client's pull (src/archive.ts; see protocol.ts).
import type { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  rmSync,
  lstatSync,
  statSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { fileShaAsync } from '../archive.ts'
import { ARCHIVE_BLOCK, type ArchiveFile, type Params, type Result } from '../protocol.ts'
import { openVendor, vendorData } from './usage-scan.ts'

// A walk stops there: a path set on a whole disk by mistake.
// ponytail: a sync walk and serialize, ~0.1 s on 6 GB of transcripts; async if it ever stalls hostd.
const MAX_FILES = 200_000
// The lists whose snapshots stay readable: a pull reads the snapshot of its own list, not the next one's.
// ponytail: a count of lists, not a pull's end; five pulls at once of one host would cut the oldest.
const KEEP_LISTS = 4
// A live SQLite file and its companions: the walk leaves them to the list's snapshot.
const SQLITE_FILES = ['', '-wal', '-shm', '-journal']
const DAY_MS = 86_400_000
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g // an agent session's id, in a transcript's path
// The agent sessions of the chats kept here, live or not, now or earlier (a /clear's): a chat neither archived nor in an
// archived workspace.
const KEPT = `
  SELECT s.agent_session_id AS id FROM sessions s JOIN workspaces w ON w.id = s.workspace_id
  WHERE s.chat_archived_at IS NULL AND w.archived_at IS NULL AND s.agent_session_id IS NOT NULL
  UNION
  SELECT a.agent_session AS id FROM agent_sessions a JOIN sessions s ON s.id = a.session_id
  JOIN workspaces w ON w.id = s.workspace_id
  WHERE s.chat_archived_at IS NULL AND w.archived_at IS NULL`

// The set's roots, as a list walks them and a restore writes into them: dirs (whole trees) and the SQLite files.
export function archiveRoots(home: string, roots: Record<'claude' | 'codex' | 'grok', string[]>) {
  return {
    dirs: [
      ...new Set([
        ...roots.claude,
        ...roots.codex,
        ...roots.grok,
        vendorData.antigravity(),
        join(home, 'files'),
        join(home, 'images'),
      ]),
    ],
    dbs: [join(home, 'state.db'), vendorData.opencode()],
  }
}

export function createArchive(o: {
  home: string // hostd's (~/.duckdock)
  db: Database
  roots: () => Record<'claude' | 'codex' | 'grok', string[]> // the transcripts' dirs (server.ts agentHomes)
  // never in the set: the secrets, the vault and its files (vault.ts), by device and inode, built once per walk
  hidden?: () => (st: { dev: number | bigint; ino: number | bigint }) => boolean
}) {
  let hidden: (st: { dev: number | bigint; ino: number | bigint }) => boolean = () => false
  const hiddenNow = () => (hidden = o.hidden?.() ?? (() => false))
  const tmp = join(o.home, 'tmp', 'archive')
  const user = () => process.env.HOME || homedir()
  // What the last list named: its path on the wire to the file a read opens (a snapshot's in tmp).
  const named = new Map<string, string>()
  const lists: string[] = [] // the latest lists' ids, oldest first: their snapshots' prefix in tmp
  const snaps = new Set<string>() // the snapshots' paths on the wire
  const snapOf = (id: string, path: string) => join(tmp, `${id}-${path.replaceAll('/', '_')}`)

  const rel = (abs: string) => (abs.startsWith(user() + '/') ? abs.slice(user().length + 1) : abs)
  const kindOf = (f: string): ArchiveFile['kind'] => (f.endsWith('.jsonl') ? 'tail' : 'whole')
  // top: a root, followed if it is a symlink (a dotfiles setup's ~/.claude/projects); below it, a symlink is left out.
  // cut: what the last walk could not take (the cap, a dir it could not read); the list says so, its pull fails.
  let cut: string | undefined
  const uncut = () => void (cut = undefined) // a call, not an assignment: TS keeps cut's type after it
  const gone = (e: unknown) => (e as { code?: string })?.code === 'ENOENT'
  function walk(p: string, out: Map<string, ArchiveFile & { src: string }>, skip: Set<string>, top = false) {
    if (skip.has(p)) return
    let st
    try {
      st = top ? statSync(p) : lstatSync(p) // a symlink below a root may loop, or lead off the set
    } catch (e) {
      if (!gone(e)) cut ??= `cannot read ${p}` // gone, or never there: nothing to take
      return
    }
    if (hidden(st)) return // a folder: all in it too
    if (st.isFile()) {
      const path = rel(p)
      out.set(path, { path, size: st.size, mtime: Math.floor(st.mtimeMs), kind: kindOf(p), src: p })
      return
    }
    if (!st.isDirectory()) return
    let names: string[]
    try {
      names = readdirSync(p)
    } catch (e) {
      if (!gone(e)) cut ??= `cannot read ${p}`
      return
    }
    for (const n of names)
      if (out.size < MAX_FILES) walk(join(p, n), out, skip)
      else cut ??= `more than ${MAX_FILES} files`
  }
  // A SQLite DB as one consistent file, its pages where the live one keeps them (VACUUM INTO moves them): an unchanged
  // page is an unchanged block.
  function snapshot(id: string, path: string, bytes: Uint8Array, out: Map<string, ArchiveFile & { src: string }>) {
    const src = snapOf(id, path)
    // A WAL DB's header says WAL: a copy without its -wal would not open read-only. A rollback journal's header opens
    // as it is, and SQLite turns WAL back on once hostd opens it again.
    if (bytes.length >= 100) bytes[18] = bytes[19] = 1
    writeFileSync(src, bytes, { mode: 0o600 })
    const blocks: string[] = []
    for (let i = 0; i < bytes.length; i += ARCHIVE_BLOCK)
      blocks.push(
        createHash('sha256')
          .update(bytes.subarray(i, i + ARCHIVE_BLOCK))
          .digest('hex'),
      )
    out.set(path, { path, size: bytes.length, mtime: Date.now(), kind: 'blocks', blocks, src })
  }

  return {
    list(p: Params<'archive.list'>): Result<'archive.list'> {
      mkdirSync(tmp, { recursive: true, mode: 0o700 })
      hiddenNow()
      const id = String(Math.max(Date.now(), Number(lists.at(-1) ?? 0) + 1))
      lists.push(id)
      lists.splice(0, Math.max(0, lists.length - KEEP_LISTS))
      const keep = new Set(lists)
      for (const n of readdirSync(tmp)) if (!keep.has(n.split('-')[0]!)) rmSync(join(tmp, n), { force: true })
      const out = new Map<string, ArchiveFile & { src: string }>()
      uncut()
      snapshot(id, rel(join(o.home, 'state.db')), o.db.serialize(), out)
      const oc = vendorData.opencode()
      if (existsSync(oc)) {
        try {
          const v = openVendor(oc)
          try {
            snapshot(id, rel(oc), v.serialize(), out)
          } finally {
            v.close()
          }
        } catch {} // not a DB we can read: left out
      }
      const { dirs, dbs } = archiveRoots(o.home, o.roots())
      // and hostd's tmp: the lists' snapshots are in it, a new name each list
      const skip = new Set([join(o.home, 'tmp'), ...dbs.flatMap((d) => SQLITE_FILES.map((x) => d + x))])
      for (const d of [...dirs, ...(p.paths ?? []).map((x) => (x.startsWith('~/') ? join(user(), x.slice(2)) : x))])
        walk(d, out, skip, true)
      // Kept from earlier lists too: two clients' pulls (another's paths, the hub's) do not cut each other's reads. A
      // snapshot is read by its list's id instead.
      for (const [k, f] of out) f.kind === 'blocks' ? snaps.add(k) : named.set(k, f.src)
      return { files: [...out.values()].map(({ src: _, ...f }) => f), list: id, roots: dirs, ...(cut ? { cut } : {}) }
    },
    // The transcripts (a .jsonl under an agent's projects or sessions dir) past p.days that are as the archive holds them
    // (size, mtime and sha256), of no chat kept here: deleted. A file changed since, or a kept chat's, stays.
    async clean(p: Params<'archive.clean'>): Promise<Result<'archive.clean'>> {
      const cut = Date.now() - p.days * DAY_MS,
        r = o.roots(),
        dirs = [...r.claude, ...r.codex]
      const keptNow = () =>
        new Set(
          o.db
            .query<{ id: string }, []>(KEPT)
            .all()
            .map((x) => x.id),
        )
      const ofKept = (abs: string, kept: Set<string>) => [...abs.matchAll(UUID)].some((m) => kept.has(m[0]))
      const kept = keptNow()
      hiddenNow()
      let files = 0,
        bytes = 0
      for (const f of p.files) {
        if (!f.path.endsWith('.jsonl') || f.path.split('/').includes('..') || f.mtime >= cut) continue
        const abs = f.path.startsWith('/') ? f.path : join(user(), f.path)
        if (!dirs.some((d) => abs.startsWith(d + '/'))) continue
        if (ofKept(abs, kept)) continue
        let st
        try {
          st = lstatSync(abs)
        } catch {
          continue
        }
        if (!st.isFile() || hidden(st) || st.size !== f.size || Math.floor(st.mtimeMs) !== f.mtime) continue
        // Its content as the archive's copy: size and mtime cannot show a start rewritten under the same tail.
        if ((await fileShaAsync(abs).catch(() => '')) !== f.sha256) continue
        // Asked again after the hash's awaits, with no await before the delete: a chat restored meanwhile keeps its own,
        // and a file an agent wrote or replaced meanwhile (another inode, size or mtime) stays.
        if (ofKept(abs, keptNow())) continue
        try {
          const now = lstatSync(abs)
          if (now.ino !== st.ino || now.dev !== st.dev || now.size !== st.size || now.mtimeMs !== st.mtimeMs) continue
          rmSync(abs)
          files++
          bytes += f.size
        } catch {} // left: the next run tries again
      }
      return { files, bytes }
    },
    read(p: Params<'archive.read'>): Result<'archive.read'> {
      const src = snaps.has(p.path)
        ? existsSync(snapOf(p.list, p.path))
          ? snapOf(p.list, p.path)
          : undefined
        : named.get(p.path)
      // hidden checked on the data as it is now: a file the vault put since the list is not served
      if (!src || hiddenNow()(statSync(src))) throw new Error(`${p.path} is not in the archive set`)
      const fd = openSync(src, 'r')
      try {
        const buf = Buffer.alloc(p.length)
        const n = readSync(fd, buf, 0, p.length, p.offset)
        return { data: buf.subarray(0, n).toString('base64') }
      } finally {
        closeSync(fd)
      }
    },
  }
}
