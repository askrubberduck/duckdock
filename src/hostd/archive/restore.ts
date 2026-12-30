// A restore of another host's archive here (protocol.ts archive.write, archive.restore; src/client/archive/restore.ts
// sends it), in two steps. write stages each file under <home>/restore/<stamp>/ and touches nothing live; restore marks
// that stamp done and stops hostd. The next start (takeRestore), before the DB opens and with no agent running, puts
// every staged file in place, each one it replaces (a DB with its -wal and -shm) moved to
// <home>/restore/before-<stamp>/ first; a stage never marked done is dropped. That start is held (host.shutdown's
// hold): no chat starts by itself, the factory lines stand.
import { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'

import { fileSha } from '../../archive.ts'
import { Duration } from '../../lib/time.ts'
import { git, gitLimits, netEnv, refSha, tryGit } from '../../node/git.ts'
import { userHome } from '../../node/proc.ts'
import type { Params, Result, WorkspaceId } from '../../protocol.ts'
import type { openDb } from '../db.ts'
import { restoreRef } from '../sessions/checkpoints.ts'
import type { TranscriptRoots } from '../usage/scan.ts'
import { archiveRoots } from './archive.ts'

const restoreDir = (home: string) => join(home, 'restore')
const STAGE = /^\d{1,16}$/ // a stage's dir: its stamp
const DONE = '.done' // in a stage: archive.restore marked it
const OK = '.ok' // in a stage: its state.db's sha256 matched the archive's (archive.restore takes no other)
const OWN = new Set([DONE, OK])
const STALE_MS = Duration.Hour // a stage not done this long: a restore cut short, dropped by the next one
const BEFORE_MS = Duration.Week // what a restore replaced, kept this long (before-<stamp>)
// A staged file's path in its stage: the target's, under $HOME relative, else under _root.
const staged = (abs: string) =>
  abs.startsWith(userHome() + '/') ? abs.slice(userHome().length + 1) : join('_root', abs)

export function createRestore(o: { home: string; roots: () => TranscriptRoots }) {
  const dir = restoreDir(o.home),
    db = join(o.home, 'state.db')
  // The file a wire path names, if a restore may write it: under the set's roots (an archive's extra paths are not).
  // Its own roots, and the archive's transcript dirs (theirs: its host's CLAUDE_CONFIG_DIR or CODEX_HOME, which only
  // the archive's state.db names). Only an agent's projects or sessions dir: an archive names no other place to write.
  const target = (path: string, theirs: string[] = []) => {
    if (path.split('/').includes('..')) return undefined
    const abs = path.startsWith('/') ? path : join(userHome(), path)
    const { dirs, dbs } = archiveRoots(o.home, o.roots())
    const extra = theirs
      .map((d) => (d.startsWith('~/') ? join(userHome(), d.slice(2)) : d))
      .filter((d) => /\/(projects|sessions)$/.test(d))
    return dbs.includes(abs) || [...dirs, ...extra].some((d) => abs.startsWith(d + '/')) ? abs : undefined
  }
  return {
    write(p: Params<'archive.write'>): Result<'archive.write'> {
      const abs = target(p.path, p.roots)
      if (!abs) return { skipped: true }
      const stage = join(dir, p.stamp)
      if (existsSync(join(stage, DONE))) throw new Error(`restore ${p.stamp} is done already`)
      if (!existsSync(stage)) dropStale(dir, Number(p.stamp))
      const part = join(stage, staged(abs))
      if (p.offset === 0) {
        mkdirSync(dirname(part), { recursive: true })
        writeFileSync(part, '', { mode: 0o600 })
      } else if (!existsSync(part) || statSync(part).size !== p.offset)
        throw new Error(`${p.path}: offset ${p.offset} is not its end`)
      if (abs === db) rmSync(join(stage, OK), { force: true }) // any write: unchecked till its last chunk's sha256 matches
      appendFileSync(part, Buffer.from(p.data, 'base64'))
      if (p.sha256 !== undefined) {
        if (fileSha(part) !== p.sha256) {
          rmSync(part, { force: true })
          throw new Error(`${p.path}: sha256 differs from the archive's`)
        }
        if (abs === db) writeFileSync(join(stage, OK), '')
      }
      return {}
    },
    // Marks stamp's stage done, if its state.db came whole (its sha256 matched) and opens as a sound DB, and no other
    // stage is done: the next start takes it.
    commit(stamp: string) {
      const stage = join(dir, stamp)
      if (!existsSync(join(stage, OK))) throw new Error(`restore ${stamp}: its state.db is not written whole`)
      if (!soundDb(join(stage, staged(db))))
        throw new Error(`restore ${stamp}: its state.db does not open as a sound DB`)
      const other = (existsSync(dir) ? readdirSync(dir) : []).find(
        (n) => n !== stamp && STAGE.test(n) && existsSync(join(dir, n, DONE)),
      )
      if (other) throw new Error(`restore ${other} waits for this hostd's start already`)
      writeFileSync(join(stage, DONE), '')
    },
  }
}

// Before the DB opens: a done stage's files in place, what they replace to restore/before-<stamp>/; a stage not done is
// dropped (a restore cut before archive.restore). The stamp it took, if any: then this start holds.
export function takeRestore(home: string) {
  const dir = restoreDir(home)
  if (!existsSync(dir)) return undefined
  // What an old restore replaced: gone once BEFORE_MS passed, the host's space back.
  for (const n of readdirSync(dir))
    if (/^before-\d+$/.test(n) && Date.now() - Number(n.slice(7)) > BEFORE_MS)
      rmSync(join(dir, n), { recursive: true, force: true })
  let took: string | undefined
  for (const stamp of readdirSync(dir).filter((n) => STAGE.test(n))) {
    const stage = join(dir, stamp)
    if (!existsSync(join(stage, DONE))) {
      rmSync(stage, { recursive: true, force: true })
      continue
    }
    const before = join(dir, `before-${stamp}`)
    const move = (from: string, to: string) => {
      if (!existsSync(from)) return
      mkdirSync(dirname(to), { recursive: true })
      try {
        renameSync(from, to)
      } catch (e) {
        // Another disk (a root that is a link to another mount): a copy beside the target, renamed there, then the source
        // goes. A start cut between leaves the stage, and the next start moves it again.
        if ((e as { code?: string }).code !== 'EXDEV') throw e
        const tmp = aside(to)
        copyFileSync(from, tmp, constants.COPYFILE_EXCL)
        renameSync(tmp, to)
        rmSync(from, { force: true })
      }
    }
    for (const rel of files(stage)) {
      if (OWN.has(rel)) continue
      const abs = rel.startsWith('_root/') ? rel.slice('_root'.length) : join(userHome(), rel)
      // A SQLite file goes with its -wal and -shm: a stale WAL left beside another DB would replay onto it.
      const db = rel.endsWith('.db')
      // Kept first, the backup stays as it is (a start cut mid-way already moved it); what is still beside the target then
      // goes, a stale -wal or -shm with it, which would replay onto the restored DB.
      for (const x of db ? ['', '-wal', '-shm'] : [''])
        if (!existsSync(join(before, rel + x))) move(abs + x, join(before, rel + x))
        else rmSync(abs + x, { force: true })
      move(join(stage, rel), abs)
    }
    rmSync(stage, { recursive: true, force: true })
    took = stamp
  }
  return took
}

// The stages not done whose stamp is over STALE_MS before now's: a restore cut short.
function dropStale(dir: string, now: number) {
  if (!existsSync(dir)) return
  for (const n of readdirSync(dir))
    if (STAGE.test(n) && now - Number(n) > STALE_MS && !existsSync(join(dir, n, DONE)))
      rmSync(join(dir, n), { recursive: true, force: true })
}

// A SQLite file that opens read only and passes its quick check.
function soundDb(f: string) {
  try {
    const d = new Database(f, { readonly: true })
    try {
      return (
        d.query<{ quick_check: string }, []>('PRAGMA quick_check').get()?.quick_check === 'ok'
        && !!d.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'projects'").get()
      )
    } finally {
      d.close()
    }
  } catch {
    return false
  }
}

// A name beside f no file has: a copy or a clone goes there whole, then is renamed onto f.
const aside = (f: string) => `${f}.duckdock-restoring-${randomUUID()}`

function files(dir: string, root = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name), root) : [relative(root, join(dir, e.name))],
  )
}

// After a restored start: each project whose checkout is missing cloned from its approved origin (its remote named as
// the project's, db.gitRemote), one still here fetched; each worktree added again from its checkpoint on that remote,
// else from its branch there. One with neither is left
// without its tree, logged. The count of those a retry may still bring: a clone, a fetch, a worktree add or its files
// that failed. A worktree is half made (settings trees.half) from its add till its files are in: a stop between leaves
// its dir, which the next run removes and makes again.
export async function restoreTrees(
  db: ReturnType<typeof openDb>,
  log: (s: string) => void,
  env: Record<string, string>,
) {
  const net = netEnv(env)
  let left = 0
  const half = (w: WorkspaceId, on: boolean) => {
    const t = db.settings('trees'),
      ids = (t.half ?? []).filter((x) => x !== w)
    db.setSettings('trees', { ...t, on: true, half: on ? [...ids, w] : ids })
  }
  const isAncestor = async (dir: string, a: string, b: string) =>
    (await tryGit(dir, ['merge-base', '--is-ancestor', a, b])) !== null
  for (const p of db.projects()) {
    const origin = db.settings(`origin:${p.id}`).origin,
      o = db.gitRemote(p.id)
    try {
      if (!existsSync(p.path)) {
        if (!p.git || !origin) {
          log(`restore: ${p.path}: no origin to clone`)
          continue
        }
        // Into a dir of its own, then renamed: a clone a stop cut leaves no checkout the next run would only fetch.
        const part = aside(p.path) // a new name: git clone refuses a dir that is not empty
        mkdirSync(dirname(p.path), { recursive: true })
        await git(dirname(p.path), ['clone', '-q', '-o', o, '--', origin, part], net, gitLimits.longMs)
        renameSync(part, p.path)
      } else if (p.git && (await tryGit(p.path, ['fetch', '-q', o], net, gitLimits.longMs)) === null) {
        log(`restore: ${p.path}: git fetch ${o} failed`)
        left++
      }
    } catch (e) {
      log(`restore: ${p.path}: ${(e as Error).message.trim()}`)
      left++
      continue
    }
    // The checkpoints on the remote (sessions/checkpoints.ts), into refs of the restore's own: a round of this host's checkpoints
    // rewriting its auto refs meanwhile touches none of them.
    // None fetched: no tree of the project is made from its branch alone, the checkpoints' files would be lost.
    if (
      (await tryGit(
        p.path,
        ['fetch', '-q', o, '+refs/duckdock-checkpoints/auto-*:refs/duckdock-restore/auto-*'],
        net,
        gitLimits.longMs,
      )) === null
    ) {
      log(`restore: ${p.path}: git fetch of its checkpoints failed; its trees wait for the next start`)
      left++
      continue
    }
    await tryGit(p.path, ['worktree', 'prune']) // a missing dir's stale registration would refuse its branch
    for (const w of db.workspaces(p.id)) {
      if (w.mode !== 'worktree' || w.archivedAt || !w.branch) continue
      if (existsSync(w.dir)) {
        if (!db.settings('trees').half?.includes(w.id)) continue
        await tryGit(p.path, ['worktree', 'remove', '--force', '--', w.dir])
        if (existsSync(w.dir)) {
          log(`restore: ${w.dir}: a half made tree that git worktree remove left`)
          left++
          continue
        }
      }
      half(w.id, true)
      // Its checkpoint: the branch where the old host had it, its files as they were. Only one at or past the branch,
      // on the remote and here: an old one (checkpoints turned off, a push that failed) would set the branch back.
      const ref = restoreRef(w.id)
      const base = await tryGit(p.path, ['rev-parse', '--verify', '-q', `${ref}^`])
      const ahead = async (r: string) =>
        (await tryGit(p.path, ['rev-parse', '--verify', '-q', r])) === null || isAncestor(p.path, r, base!)
      if (base && (await ahead(`refs/remotes/${o}/${w.branch}`)) && (await ahead(`refs/heads/${w.branch}`))) {
        // Its files over the branch, deletions too, unstaged as they were (untracked ones stay untracked).
        if (
          (await tryGit(p.path, ['worktree', 'add', '-q', '-B', w.branch, '--', w.dir, base])) === null
          || (await tryGit(w.dir, ['checkout', '--no-overlay', ref, '--', '.'])) === null
          || (await tryGit(w.dir, ['reset', '-q'])) === null
        ) {
          log(`restore: ${w.dir}: its checkpoint did not apply; tried again at the next start`)
          left++
        } else half(w.id, false)
        continue
      }
      const on = await refSha(p.path, `refs/remotes/${o}/${w.branch}`)
      if (on === null) {
        log(`restore: ${w.dir}: branch ${w.branch} is not on ${o}, nor a checkpoint; its tree is lost`)
        half(w.id, false)
      } else if ((await tryGit(p.path, ['worktree', 'add', '-q', '--', w.dir, w.branch])) === null) {
        log(`restore: ${w.dir}: git worktree add of ${w.branch} failed; tried again at the next start`)
        left++
      } else half(w.id, false)
    }
  }
  return left
}
