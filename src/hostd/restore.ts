// A restore of another host's archive here (protocol.ts archive.write, archive.restore; src/client/archive-restore.ts
// sends it), in two steps. write stages each file under <home>/restore/<stamp>/ and touches nothing live; restore marks
// that stamp done and stops hostd. The next start (takeRestore), before the DB opens and with no agent running, puts
// every staged file in place, each one it replaces (a DB with its -wal and -shm) moved to
// <home>/restore/before-<stamp>/ first; a stage never marked done is dropped. That start is held (host.shutdown's
// hold): no chat starts by itself, the factory lines stand.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative } from 'node:path'

import { fileSha } from '../archive.ts'
import type { Params, Result, WorkspaceId } from '../protocol.ts'
import { archiveRoots } from './archive.ts'
import { unattended } from './checkpoints.ts'
import type { openDb } from './db.ts'
import { git, tryGit } from './git.ts'

const user = () => process.env.HOME || homedir()
const restoreDir = (home: string) => join(home, 'restore')
const STAGE = /^\d{1,16}$/ // a stage's dir: its stamp
const DONE = '.done' // in a stage: archive.restore marked it
// A staged file's path in its stage: the target's, under $HOME relative, else under _root.
const staged = (abs: string) => (abs.startsWith(user() + '/') ? abs.slice(user().length + 1) : join('_root', abs))

export function createRestore(o: { home: string; roots: () => { claude: string[]; codex: string[] } }) {
  const dir = restoreDir(o.home)
  // The file a wire path names, if a restore may write it: under the set's roots (an archive's extra paths are not).
  // Its own roots, and the archive's transcript dirs (theirs: its host's CLAUDE_CONFIG_DIR or CODEX_HOME, which only
  // the archive's state.db names). Only an agent's projects or sessions dir: an archive names no other place to write.
  const target = (path: string, theirs: string[] = []) => {
    if (path.split('/').includes('..')) return undefined
    const abs = path.startsWith('/') ? path : join(user(), path)
    const { dirs, dbs } = archiveRoots(o.home, o.roots())
    const extra = theirs
      .map((d) => (d.startsWith('~/') ? join(user(), d.slice(2)) : d))
      .filter((d) => /\/(projects|sessions)$/.test(d))
    return dbs.includes(abs) || [...dirs, ...extra].some((d) => abs.startsWith(d + '/')) ? abs : undefined
  }
  return {
    write(p: Params<'archive.write'>): Result<'archive.write'> {
      const abs = target(p.path, p.roots)
      if (!abs) return { skipped: true }
      const stage = join(dir, p.stamp)
      if (existsSync(join(stage, DONE))) throw new Error(`restore ${p.stamp} is done already`)
      const part = join(stage, staged(abs))
      if (p.offset === 0) {
        mkdirSync(dirname(part), { recursive: true })
        writeFileSync(part, '', { mode: 0o600 })
      } else if (!existsSync(part) || statSync(part).size !== p.offset)
        throw new Error(`${p.path}: offset ${p.offset} is not its end`)
      appendFileSync(part, Buffer.from(p.data, 'base64'))
      if (p.sha256 !== undefined && fileSha(part) !== p.sha256) {
        rmSync(part, { force: true })
        throw new Error(`${p.path}: sha256 differs from the archive's`)
      }
      return {}
    },
    // Marks stamp's stage done, if it holds a state.db and no other stage is done: the next start takes it.
    commit(stamp: string) {
      const stage = join(dir, stamp)
      if (!existsSync(join(stage, staged(join(o.home, 'state.db')))))
        throw new Error(`restore ${stamp}: its state.db is not written`)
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
      renameSync(from, to)
    }
    for (const rel of files(stage)) {
      if (rel === DONE) continue
      const abs = rel.startsWith('_root/') ? rel.slice('_root'.length) : join(user(), rel)
      // A SQLite file goes with its -wal and -shm: a stale WAL left beside another DB would replay onto it.
      const db = rel.endsWith('.db')
      for (const x of db ? ['', '-wal', '-shm'] : ['']) move(abs + x, join(before, rel + x))
      move(join(stage, rel), abs)
    }
    rmSync(stage, { recursive: true, force: true })
    took = stamp
  }
  return took
}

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
  const net = unattended(env)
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
        const part = `${p.path}.restoring`
        rmSync(part, { recursive: true, force: true })
        mkdirSync(dirname(p.path), { recursive: true })
        await git(dirname(p.path), ['clone', '-q', '-o', o, '--', origin, part], net, 600_000)
        renameSync(part, p.path)
      } else if (p.git && (await tryGit(p.path, ['fetch', '-q', o], net, 600_000)) === null) {
        log(`restore: ${p.path}: git fetch ${o} failed`)
        left++
      }
    } catch (e) {
      log(`restore: ${p.path}: ${(e as Error).message.trim()}`)
      left++
      continue
    }
    // The checkpoints on the remote (checkpoints.ts), into refs of the restore's own: a round of this host's checkpoints
    // rewriting its auto refs meanwhile touches none of them.
    // None fetched: no tree of the project is made from its branch alone, the checkpoints' files would be lost.
    if (
      (await tryGit(
        p.path,
        ['fetch', '-q', o, '+refs/duckdock-checkpoints/auto-*:refs/duckdock-restore/auto-*'],
        net,
        600_000,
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
      const ref = `refs/duckdock-restore/auto-${w.id}`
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
      const on = await tryGit(p.path, ['rev-parse', '--verify', '-q', `refs/remotes/${o}/${w.branch}`])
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
