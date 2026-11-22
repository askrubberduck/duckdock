// archive.list / archive.read: the host's archive set for a client's pull (src/archive.ts; see protocol.ts).
import type { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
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

import { ARCHIVE_BLOCK, type ArchiveFile, type Params, type Result } from '../protocol.ts'
import { openVendor, vendorData } from './usage-scan.ts'

// A walk stops there: a path set on a whole disk by mistake.
// ponytail: a sync walk and serialize, ~0.1 s on 6 GB of transcripts; async if it ever stalls hostd.
const MAX_FILES = 200_000

// The set's roots, as a list walks them and a restore writes into them: dirs (whole trees) and the SQLite files.
export function archiveRoots(home: string, roots: { claude: string[]; codex: string[] }) {
  return {
    dirs: [...roots.claude, ...roots.codex, vendorData.antigravity(), join(home, 'files'), join(home, 'images')],
    dbs: [join(home, 'state.db'), vendorData.opencode()],
  }
}

export function createArchive(o: {
  home: string // hostd's (~/.duckdock)
  db: Database
  roots: () => { claude: string[]; codex: string[] } // the transcripts' dirs (server.ts agentHomes)
  // never in the set: the secrets, the vault and its files (vault.ts), by device and inode, built once per walk
  hidden?: () => (st: { dev: number | bigint; ino: number | bigint }) => boolean
}) {
  let hidden: (st: { dev: number | bigint; ino: number | bigint }) => boolean = () => false
  const hiddenNow = () => (hidden = o.hidden?.() ?? (() => false))
  const tmp = join(o.home, 'tmp', 'archive')
  const user = () => process.env.HOME || homedir()
  // What the last list named: its path on the wire to the file a read opens (a snapshot's in tmp).
  const named = new Map<string, string>()

  const rel = (abs: string) => (abs.startsWith(user() + '/') ? abs.slice(user().length + 1) : abs)
  const kindOf = (f: string): ArchiveFile['kind'] => (f.endsWith('.jsonl') ? 'tail' : 'whole')
  // top: a root, followed if it is a symlink (a dotfiles setup's ~/.claude/projects); below it, a symlink is left out.
  function walk(p: string, out: Map<string, ArchiveFile & { src: string }>, top = false) {
    let st
    try {
      st = top ? statSync(p) : lstatSync(p) // a symlink below a root may loop, or lead off the set
    } catch {
      return // gone, or never there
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
    } catch {
      return
    }
    for (const n of names) if (out.size < MAX_FILES) walk(join(p, n), out)
  }
  // A SQLite DB as one consistent file, its pages where the live one keeps them (VACUUM INTO moves them): an unchanged
  // page is an unchanged block.
  function snapshot(path: string, bytes: Uint8Array, out: Map<string, ArchiveFile & { src: string }>) {
    const src = join(tmp, path.replaceAll('/', '_'))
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
      const out = new Map<string, ArchiveFile & { src: string }>()
      snapshot(rel(join(o.home, 'state.db')), o.db.serialize(), out)
      const oc = vendorData.opencode()
      if (existsSync(oc)) {
        try {
          const v = openVendor(oc)
          try {
            snapshot(rel(oc), v.serialize(), out)
          } finally {
            v.close()
          }
        } catch {} // not a DB we can read: left out
      }
      for (const d of [
        ...archiveRoots(o.home, o.roots()).dirs,
        ...(p.paths ?? []).map((x) => (x.startsWith('~/') ? join(user(), x.slice(2)) : x)),
      ])
        walk(d, out, true)
      // Kept from earlier lists too: two clients' pulls (another's paths, the hub's) do not cut each other's reads.
      for (const [k, f] of out) named.set(k, f.src)
      return { files: [...out.values()].map(({ src: _, ...f }) => f) }
    },
    read(p: Params<'archive.read'>): Result<'archive.read'> {
      const src = named.get(p.path)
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
