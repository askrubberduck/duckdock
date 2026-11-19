// A restore of another host's archive here (protocol.ts archive.write, archive.restore; src/client/archive-restore.ts
// sends it). Files land in place, each one it replaces moved to <home>/restore/before-<stamp>/ first; state.db waits in
// <home>/restore/ till the next start takes it (takeRestore), the live one moved beside the others, before the DB
// opens. That start is a held one (host.shutdown's hold): no chat starts by itself, the factory lines stand.
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import type { Params, Result } from '../protocol.ts'
import { archiveRoots } from './archive.ts'
import type { openDb } from './db.ts'
import { tryGit } from './git.ts'

const user = () => process.env.HOME || homedir()
const restoreDir = (home: string) => join(home, 'restore')

export function createRestore(o: { home: string; roots: () => { claude: string[]; codex: string[] } }) {
  const dir = restoreDir(o.home)
  const live = join(o.home, 'state.db')
  // The file a wire path names, where a write may go: under the set's roots (its own extra paths are not restored).
  const target = (path: string) => {
    if (path.split('/').includes('..')) throw new Error(`refused restore path ${JSON.stringify(path)}`)
    const abs = path.startsWith('/') ? path : join(user(), path)
    const { dirs, dbs } = archiveRoots(o.home, o.roots())
    if (!dbs.includes(abs) && !dirs.some((d) => abs.startsWith(d + '/')))
      throw new Error(`${path} is outside what an archive restores`)
    return abs
  }
  return {
    write(p: Params<'archive.write'>): Result<'archive.write'> {
      const abs = target(p.path)
      const part = abs === live ? join(dir, 'state.db.part') : `${abs}.restore-part`
      const data = Buffer.from(p.data, 'base64')
      if (p.offset === 0) {
        mkdirSync(dirname(part), { recursive: true })
        writeFileSync(part, '', { mode: 0o600 })
      } else if (!existsSync(part) || statSync(part).size !== p.offset)
        throw new Error(`${p.path}: offset ${p.offset} is not its end`)
      appendFileSync(part, data)
      if (p.sha256 === undefined) return {}
      if (createHash('sha256').update(readFileSync(part)).digest('hex') !== p.sha256) {
        rmSync(part, { force: true })
        throw new Error(`${p.path}: sha256 differs from the archive's`)
      }
      if (abs === live) {
        renameSync(part, join(dir, 'state.db'))
        writeFileSync(join(dir, 'stamp'), p.stamp)
        return {}
      }
      if (existsSync(abs)) {
        const was = join(dir, `before-${p.stamp}`, p.path.replace(/^\//, ''))
        mkdirSync(dirname(was), { recursive: true })
        renameSync(abs, was)
      }
      renameSync(part, abs)
      return {}
    },
    // Whether this restore's state.db waits for the next start.
    ready: (stamp: string) =>
      existsSync(join(dir, 'state.db'))
      && existsSync(join(dir, 'stamp'))
      && readFileSync(join(dir, 'stamp'), 'utf8') === stamp,
  }
}

// Before the DB opens: a waiting state.db in place, the live one (and its -wal, -shm) to restore/before-<stamp>/.
// Whether it took one: then this start holds.
export function takeRestore(home: string) {
  const dir = restoreDir(home),
    db = join(dir, 'state.db')
  if (!existsSync(db)) return false
  const before = join(dir, `before-${readFileSync(join(dir, 'stamp'), 'utf8').trim()}`)
  mkdirSync(before, { recursive: true })
  for (const f of ['state.db', 'state.db-wal', 'state.db-shm'])
    if (existsSync(join(home, f))) renameSync(join(home, f), join(before, f))
  renameSync(db, join(home, 'state.db'))
  rmSync(join(dir, 'stamp'), { force: true })
  return true
}

// After a restored start: each project whose checkout is missing cloned from its approved origin, each worktree whose
// branch origin has added again. One whose branch never reached origin is left without its tree, logged.
export async function restoreTrees(db: ReturnType<typeof openDb>, log: (s: string) => void) {
  for (const p of db.projects()) {
    const origin = db.settings(`origin:${p.id}`).origin
    if (!existsSync(p.path)) {
      if (!p.git || !origin) {
        log(`restore: ${p.path}: no origin to clone`)
        continue
      }
      mkdirSync(dirname(p.path), { recursive: true })
      if ((await tryGit(dirname(p.path), ['clone', '-q', origin, p.path], {}, 600_000)) === null) {
        log(`restore: ${p.path}: git clone ${origin} failed`)
        continue
      }
    }
    for (const w of db.workspaces(p.id)) {
      if (w.mode !== 'worktree' || w.archivedAt || !w.branch || existsSync(w.dir)) continue
      const on = await tryGit(p.path, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${w.branch}`])
      if (on === null || (await tryGit(p.path, ['worktree', 'add', '-q', w.dir, w.branch])) === null)
        log(`restore: ${w.dir}: branch ${w.branch} is not on origin; its tree is lost`)
    }
  }
}
