// The folders that this machine's human opened to a folder sync, and the sync's agent for each. The center asks for a
// folder by its name alone (folder-link.ts) and may be hostile: the path comes from the list here, and each start checks
// the real one again, as a link can change.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync, renameSync, statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { type AllowedFolder, fold, folderPathOk, HostError, nested, type Params, type Result } from '../protocol.ts'
import type { FolderEnds } from './folder-link.ts'
import { createMutagenFiles } from './mutagen-files.ts'
import { exitOf, userHome } from './proc.ts'
import type { Program } from './splice.ts'

type Name = Pick<AllowedFolder, 'group' | 'folder'>
const SANDBOX = '/usr/bin/sandbox-exec'

// A path with no link in it. What is not there stays as written, after the real place of what is.
const realOf = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    const up = dirname(path)
    return up === path ? path : join(realOf(up), basename(path))
  }
}
const placeOf = (path: string) => realOf(path.startsWith('~/') ? join(userHome(), path.slice(2)) : path)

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
  joins: () => boolean // a hub, by itself: that hub has no other access here
  log: (s: string) => void
}) {
  const mutagen = createMutagenFiles(o.home, o.log)
  const running = new Map<string, Name & { p: Program; root: string }>() // each till it has exited
  let stopped = false
  const key = (f: Name) => `${f.group}/${f.folder}`
  // Its agent has exited then; another may have started.
  const end = ({ p }: { p: Program }) => (p.kill('SIGKILL'), exitOf(p))
  // Hashed: a disk may take "Src" and "src" for one, and two agents share nothing.
  const dataOf = (f: Name) => join(o.home, 'folders', createHash('sha256').update(key(f)).digest('hex'))

  // Its real path, there or not, or a throw that says why it may not sync.
  function placed(f: AllowedFolder) {
    const real = placeOf(f.path),
      home = realOf(userHome())
    const shown = real.startsWith(`${home}/`) ? `~${real.slice(home.length)}` : nested(real, home) ? '~' : real
    if (!folderPathOk(shown)) throw new HostError('refused', `${f.path} is ${shown} on this machine: it may not sync`)
    if (nested(real, realOf(o.home))) throw new HostError('refused', `${f.path} meets duckdock's own folder`)
    // An agent keeps the root it started with, wherever its folder's link leads by now.
    const others = [...o.list.get().map((x) => ({ ...x, root: placeOf(x.path) })), ...running.values()],
      hit = others.find((x) => key(x) !== key(f) && nested(real, x.root))
    if (hit)
      // the center reads this: not the other one's path
      throw new HostError(
        'refused',
        `${f.path} meets the folder ${hit.folder}, open on this machine too: they may not be the same or one inside the other`,
      )
    return { real, inHome: shown !== real }
  }
  function isThere({ path }: AllowedFolder, real: string) {
    const st = statSync(real, { throwIfNoEntry: false })
    if (!st) throw new Error(`the folder ${path} is not on this machine`)
    if (!st.isDirectory()) throw new Error(`${path} is not a folder`)
  }
  function agent() {
    if (process.platform === 'darwin' && !existsSync(SANDBOX))
      throw new Error('this Mac has no sandbox-exec: it cannot limit a sync to one folder')
    if (process.platform !== 'darwin' && o.joins())
      throw new Error('a Linux computer that joins a hub cannot limit a sync to one folder yet: it syncs none')
    return mutagen.ready().agent
  }
  function ready(f: AllowedFolder) {
    const { real } = placed(f)
    isThere(f, real)
    return { root: real, agent: agent() }
  }

  return {
    // The center always names the root "~": HOME leads it to the folder, so it needs no path of this machine.
    start: (async (name) => {
      for (let r; (r = running.get(key(name)));) await end(r)
      // No await from here on: what is checked is what starts, and it is alone.
      if (stopped) throw new HostError('disconnected', 'duckdock stops on this machine')
      const f = o.list.get().find((x) => key(x) === key(name))
      if (!f) throw new HostError('refused', `the folder ${name.folder} is not open on this machine`)
      const { root, agent } = ready(f),
        data = dataOf(f)
      mkdirSync(data, { recursive: true, mode: 0o700 })
      const own = realpathSync(data),
        bin = realpathSync(agent)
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
        const all = o.list.get(),
          was = all.find((x) => key(x) === key(name)),
          rest = all.filter((x) => x !== was)
        if (path === null) {
          o.list.set(rest)
          const r = running.get(key(name))
          if (r) await end(r)
          if (o.list.get().some((x) => key(x) === key(name))) return {} // open again meanwhile
          const gone = join(o.home, 'tmp', `folder-${randomUUID()}`)
          try {
            renameSync(dataOf(name), gone)
            void rm(gone, { recursive: true, force: true }).catch(() => {}) // a hostd's start empties tmp
          } catch {} // it never ran
          return {}
        }
        const f = { ...name, path },
          { real, inHome } = placed(f)
        // Made once. Open already, it vanished: an empty one in its place would look like a deletion of all its files.
        // Out of the home, only in a folder that is there: that of a disk not mounted would come to be on this one.
        if (!existsSync(real) && !(was && fold(placeOf(was.path)) === fold(real))) {
          if (!inHome) isThere({ ...f, path: dirname(real) }, dirname(real))
          mkdirSync(real, { recursive: inHome })
        }
        isThere(f, real)
        o.list.set([...rest, f])
        const r = running.get(key(f))
        if (r && r.root !== real) await end(r)
        try {
          agent() // starts its install
        } catch {} // folders.allowed says it
        return {}
      },
      'folders.allowed': (): Result<'folders.allowed'> => ({
        folders: o.list.get().map((f) => {
          try {
            ready(f)
            return f
          } catch (e) {
            return { ...f, error: (e as Error).message }
          }
        }),
      }),
    },
    stop() {
      stopped = true
      mutagen.stop()
      for (const r of running.values()) void end(r)
    },
  }
}
