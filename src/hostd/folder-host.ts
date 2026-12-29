// The folders that this machine's human opened to a folder sync, and the sync's agent for each. The center asks for a
// folder by its name alone (folder-link.ts) and may be hostile: the path comes from the list here, and each start checks
// the real one again, as a link can change.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync, renameSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { exitOf, userHome } from '../node/proc.ts'
import {
  type AllowedFolder,
  fold,
  folderPathOk,
  HostError,
  isKind,
  nested,
  type OpenFolder,
  type Params,
  type Result,
} from '../protocol.ts'
import type { FolderEnds } from './folder-link.ts'
import { isIn, type Place, type Places, realOf, renewed } from './folder-place.ts'
import type { MutagenFiles } from './mutagen-files.ts'
import type { Program } from './splice.ts'

type Name = Pick<AllowedFolder, 'group' | 'folder'>
const SANDBOX = '/usr/bin/sandbox-exec'

// The disk of a Mac takes "Src" for "src", and realpath may answer with either. Elsewhere they are two folders.
const samePlace = (a: string, b: string) => a === b || (process.platform === 'darwin' && fold(a) === fold(b))
const full = (path: string) => (path.startsWith('~/') ? join(userHome(), path.slice(2)) : path)

// All is denied but the folder, the agent's own data and what a Go program reads of the system. "/" itself: the agent
// opens each folder of its path from there. Real paths only: the kernel compares what a link leads to.
// hw.* alone of sysctl, and no process-info: either one gives any process's arguments and environment, with its keys.
// FSEvents tells the names of files that change elsewhere too: without it an agent would have to scan all the time.
function profile(root: string, data: string, agent: string) {
  const q = (x: string) => JSON.stringify(x), // a string here has the same escapes
    up = new Set<string>()
  for (let p of [root, data]) while (p !== '/') up.add((p = dirname(p)))
  return `(version 1)
(deny default)
(allow process-exec (literal ${q(agent)}))
(allow file-read* file-map-executable (literal ${q(agent)}) (subpath "/usr/lib") (subpath "/System/Library") (subpath "/System/Volumes/Preboot/Cryptexes"))
(allow file-read* (literal "/") (literal "/dev/null") (literal "/dev/urandom") (literal "/private/etc/localtime") (subpath "/usr/share/zoneinfo") (subpath "/private/var/db/timezone"))
(allow file-write-data (literal "/dev/null"))
(allow sysctl-read (sysctl-name-prefix "hw."))
(deny process-info*)
(allow signal (target self))
(allow mach-lookup (global-name "com.apple.FSEvents"))
(allow file-read-metadata ${[...up].map((x) => `(literal ${q(x)})`).join(' ')})
(allow file-read* file-write* (subpath ${q(root)}) (subpath ${q(data)}))
`
}

export function createFolderHost(o: {
  home: string
  list: { get: () => AllowedFolder[]; set: (l: AllowedFolder[]) => void }
  mutagen: MutagenFiles
  places: Places
  self: () => Pick<Result<'folders.allowed'>, 'machine' | 'group'>
  joins: () => boolean // a hub, by itself: that hub has no other access here
}) {
  const running = new Map<string, Name & { p: Program; root: string }>() // each till it has exited
  let stopped = false
  const key = (f: Name) => `${f.group}/${f.folder}`
  // Its agent has exited then; another may have started.
  const end = ({ p }: { p: Program }) => (p.kill('SIGKILL'), exitOf(p))
  const endAll = () => {
    for (const r of running.values()) void end(r)
  }
  // Hashed: a disk may take "Src" and "src" for one, and two agents share nothing.
  const dataOf = (f: Name) => join(o.home, 'folders', createHash('sha256').update(key(f)).digest('hex'))

  // Whether it may sync at its real path, there or not, or a throw that says why not. Of the other folders it asks no
  // disk: one of them may be dead.
  function placed(f: Name & { path: string }, real: string) {
    const home = realOf(userHome())
    const shown = real.startsWith(`${home}/`) ? `~${real.slice(home.length)}` : nested(real, home) ? '~' : real
    if (!folderPathOk(shown)) throw new HostError('refused', `${f.path} is ${shown} on this machine: it may not sync`)
    if (nested(real, realOf(o.home))) throw new HostError('refused', `${f.path} meets duckdock's own folder`)
    // An agent keeps the root it started with, wherever its folder's link leads by now.
    // The sync of one whose link has moved may still run in its old place, too.
    const others = [
        ...o.list
          .get()
          .flatMap((x) => [x.real, o.places.last(full(x.path))?.real ?? x.real].map((root) => ({ ...x, root }))),
        ...running.values(),
      ],
      hit = others.find((x) => key(x) !== key(f) && nested(real, x.root))
    if (hit)
      // the center reads this: not the other one's path
      throw new HostError(
        'refused',
        `${f.path} meets the folder ${hit.folder}, open on this machine too: they may not be the same or one inside the other`,
      )
    return shown !== real
  }
  function isThere(path: string, at: Place | undefined) {
    if (!at || at.is === 'silent') throw new Error(`the folder ${path} does not answer on this machine`)
    if (at.is === 'none') throw new Error(`the folder ${path} is not on this machine`)
    if (at.is === 'other') throw new Error(`${path} is not a folder`)
  }
  function agent() {
    if (process.platform === 'darwin' && !existsSync(SANDBOX))
      throw new Error('this Mac has no sandbox-exec: it cannot limit a sync to one folder')
    if (process.platform !== 'darwin' && o.joins())
      throw new Error('a Linux computer that joins a hub cannot limit a sync to one folder yet: it syncs none')
    return o.mutagen.ready().agent
  }
  function rootOf(f: AllowedFolder, at = o.places.last(full(f.path))) {
    if (at && at.is !== 'silent') placed(f, at.real)
    isThere(f.path, at) // before the place: a link to a disk that is gone leads nowhere
    if (!samePlace(at!.real, f.real)) throw new Error(`${f.path} leads to another place now: allow it again`)
    if (at!.dir !== f.dir) throw new Error(`another folder is in the place of ${f.path} now: allow it again`)
    return at!.real
  }
  // At its path, which may be a link by now, and at the real place that it syncs.
  const refresh = () =>
    Promise.all(o.list.get().flatMap((f) => [...new Set([full(f.path), f.real])].map((path) => o.places.ask(path))))
  // Each open folder, as refresh last saw it, with why it may not sync, if check throws.
  const checked = (check: (f: AllowedFolder) => void) =>
    o.list.get().map((f): OpenFolder => {
      try {
        check(f)
        return f
      } catch (e) {
        if (isKind(e, 'installing')) return { ...f, installing: true }
        return { ...f, error: (e as Error).message.slice(0, 2000) } // as foldersAnswer takes it
      }
    })
  const list = () => checked((f) => (rootOf(f), agent()))

  return {
    // The center always names the root "~": HOME leads it to the folder, so it needs no path of this machine.
    start: (async (name) => {
      const opened = () => {
        const f = o.list.get().find((x) => key(x) === key(name))
        if (!f) throw new HostError('refused', `the folder ${name.folder} is not open on this machine`)
        if (f.id !== name.opening)
          throw new HostError('stale', `the folder ${name.folder} was opened anew on this machine`)
        return f
      }
      const { path } = opened() // first: a center behind the times ends no agent
      await refresh()
      // Its own disk last, after all that may be slow: the other disks, the end of its agent or of another start's.
      for (;;) {
        const at = await o.places.ask(full(path))
        if (at.is === 'silent') isThere(path, at)
        const r = running.get(key(name))
        if (!r) break
        await end(r)
      }
      // No await from here on: what is checked is what starts, and it is alone.
      if (stopped) throw new HostError('disconnected', 'duckdock stops on this machine')
      const at = o.places.now(full(path)), // first: it may renew the opening
        f = opened(),
        root = rootOf(f, at),
        bin = realpathSync(agent()),
        data = dataOf(f)
      mkdirSync(data, { recursive: true, mode: 0o700 })
      const own = realpathSync(data)
      const p = Bun.spawn(
        [...(process.platform === 'darwin' ? [SANDBOX, '-p', profile(root, own, bin)] : []), bin, 'synchronizer'],
        {
          cwd: own,
          env: { HOME: root, MUTAGEN_DATA_DIRECTORY: own },
          stdin: 'pipe',
          stdout: 'pipe',
          stderr: 'ignore',
        },
      )
      running.set(key(f), { group: f.group, folder: f.folder, p, root })
      void exitOf(p).then(() => running.get(key(f))?.p === p && running.delete(key(f)))
      return p
    }) satisfies FolderEnds['start'],
    handlers: {
      'folders.allow': async ({ path, ...name }: Params<'folders.allow'>) => {
        if (path !== null) {
          await refresh()
          const at = await o.places.ask(full(path)) // last: another disk may have been slow
          if (stopped) throw new HostError('disconnected', 'duckdock stops on this machine')
          if (at.is === 'silent') isThere(path, at)
        }
        // No await from here to the new list. An answer may change the list: read it after.
        const last = () => o.list.get().find((x) => key(x) === key(name)),
          rest = () => o.list.get().filter((x) => key(x) !== key(name))
        if (path === null) {
          o.list.set(rest())
          const r = running.get(key(name))
          if (r) await end(r)
          if (last()) return {} // open again meanwhile
          const gone = join(o.home, 'tmp', `folder-${randomUUID()}`)
          try {
            renameSync(dataOf(name), gone)
            void rm(gone, { recursive: true, force: true }).catch(() => {}) // a hostd's start empties tmp
          } catch {} // it never ran
          return {}
        }
        const { real, is } = o.places.now(full(path)),
          inHome = placed({ ...name, path }, real),
          old = last()
        // Made once. Open already, it vanished: an empty one in its place would look like a deletion of all its files.
        // Out of the home, only in a folder that is there: that of a disk not mounted would come to be on this one.
        if (is === 'none' && !(old && samePlace(o.places.last(full(old.path))?.real ?? old.real, real))) {
          if (!inHome) isThere(dirname(real), o.places.now(dirname(real)))
          mkdirSync(real, { recursive: inHome })
        }
        const made = o.places.now(full(path)),
          { disk } = made,
          dir = made.dir!
        isThere(path, made)
        const was = last(),
          same = !!was && was.path === path && samePlace(was.real, real) && isIn(was, made)
        o.list.set([...rest(), { ...name, path, real, dir, disk, id: same ? was.id : randomUUID() }])
        const r = running.get(key(name))
        if (r && !same) await end(r)
        try {
          agent() // starts its install
        } catch {} // folders.allowed says it
        return {}
      },
      'folders.allowed': async (): Promise<Result<'folders.allowed'>> => {
        await refresh()
        return { ...o.self(), folders: list() }
      },
    },
    // An answer of places. The agent of a folder that vanished ends at once: the engine may take long to see it.
    seen(path: string, at: Place) {
      if (stopped) return
      const all = o.list.get(),
        now = all.map((f) => {
          // That its real place is there again does not tell that its path leads to it.
          if (full(f.path) !== path && (f.real !== path || at.dir === f.dir)) return f
          if (isIn(f, at)) return f
          const r = running.get(key(f))
          if (r) void end(r)
          return renewed(f, at) ?? f
        })
      if (now.some((f, i) => f !== all[i])) o.list.set(now)
    },
    // The center's own part, which needs no agent, as refresh last saw it.
    open: () => checked((f) => rootOf(f)),
    refresh,
    // The real place of an open folder.
    root: async (name: Name) => {
      await refresh()
      const f = o.list.get().find((x) => key(x) === key(name))
      if (!f) throw new HostError('refused', `the folder ${name.folder} is not open on this machine`)
      return rootOf(f)
    },
    // What a hub may know of this machine: no path, so no error that names one.
    forHub: async () => {
      await refresh()
      return list().map(({ group, folder, id, error, installing }) => ({
        group,
        folder,
        id,
        ...(installing && { installing }),
        ...(error && { error: 'it cannot sync this folder now: duckdock there says why' }),
      }))
    },
    // The system's change events started again (folder-watch.ts). Each agent ends, and the center connects again to a new
    // one, which watches anew.
    rewatch: endAll,
    stop() {
      stopped = true
      endAll()
    },
  }
}
