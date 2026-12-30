// The host groups' folders that sync between machines: what each machine opened, the center's pass and its rows.
import { centerIs } from '../../hostd/kits/library-marks.ts'
import { centerRow, folderPathOk, foldersOn, HostError, nested } from '../../protocol.ts'
import type { AllowedFolder, FolderSync, GroupId, Params, Result } from '../../protocol.ts'
import type { Ctx, Deps, Handlers } from './index.ts'
import { expand, mockLimits } from './seed.ts'

const noFolders = (): never => {
  throw new Error('a mock host syncs no folders')
}

export function createFolders(cx: Deps, mods: () => Ctx) {
  const { H } = cx
  const openFolders = new Map<string, AllowedFolder[]>(), // by host
    foldersOf = (host: string) => openFolders.get(host) ?? [],
    folderHosts = new Map<string, Params<'folders.hosts'>['hosts']>(), // by center
    folderHubs = new Map<string, string>(), // the hub that each machine joined by itself
    opened = new Map<string, Map<string, { host: string; group: GroupId; folder: string; error?: string }>>() // by center
  // Mutagen's install on each host, from its first folder: till when. hostd's is its first need too.
  const installs = new Map<string, number>(),
    install = (host: string) => installs.has(host) || installs.set(host, Date.now() + 1000 / mockLimits.speed),
    installing = (host: string) => Date.now() < (installs.get(host) ?? 0)
  // As hostd's folders/host.ts: the same refusals for each opening, and the same place keeps its own.
  const openFolder = (host: string, name: Pick<AllowedFolder, 'group' | 'folder'>, path: string | null) => {
    const same = (x: AllowedFolder) => x.group === name.group && x.folder === name.folder,
      was = foldersOf(host).find(same),
      rest = foldersOf(host).filter((x) => !same(x))
    if (path === null) return void openFolders.set(host, rest)
    if (!folderPathOk(path) || rest.some((x) => nested(expand(host, x.path), expand(host, path))))
      throw new HostError('refused', `${path} may not sync on this machine`)
    install(host)
    if (was?.path !== path)
      openFolders.set(host, [...rest, { ...name, path, id: crypto.randomUUID(), real: expand(host, path), dir: '1' }])
  }
  const selfOf = (host: string) => ({
    machine: cx.call(host, 'library.state', {}).id,
    group: mods().hostOf(host)?.group,
  })
  // As hostd's folders/folders.ts: each folder on the center, on each of its hosts and on each machine that joined it, where
  // it takes part.
  const isOf = (center: string) => {
    let member = folderHubs.has(center)
    try {
      mods().fromHub(center)
    } catch {
      member = true
    }
    return centerIs(cx.call(center, 'library.state', {}), member)
  }
  const partsOf = (center: string) => {
    if (isOf(center) !== 'center') return null
    const g = cx.call(center, 'group.list', {}),
      sent = folderHosts.get(center) ?? [],
      members = mods().hubMembers(center),
      hosts = members.length ? members : sent.map((h) => h.host),
      joined = [...folderHubs].flatMap(([h, hub]) =>
        hub === center && members.length && !hosts.includes(h) ? [h] : [],
      )
    return [center, ...hosts.filter((h) => h !== center), ...joined].filter(H).flatMap((host) => {
      const { machine, group } = selfOf(host),
        off = host !== center && sent.some((h) => h.host === host && h.off),
        joins = joined.includes(host)
      return foldersOn(g, machine, joins ? null : group).map((x) => ({
        ...x,
        machine,
        host,
        off,
        joins,
        center: host === center,
      }))
    })
  }
  // A folder with a path that ends in /clash has a file in conflict from the start, for the screens and their tests:
  // each version until one goes aside, by center, group and folder.
  const CLASH = 'plans/line.md'
  type Version = Result<'folders.file'> & { text: string; sha: string }
  const clashes = new Map<string, Map<string, Version>>()
  const clashOf = (center: string, x: { group: GroupId; folder: string; path: string; host: string }) => {
    if (x.host === center || !x.path.endsWith('/clash')) return
    const k = `${x.group}/${x.folder}`,
      version = (n: string, text: string): Version => ({ sha: n.repeat(40), size: text.length, at: Date.now(), text })
    if (!clashes.has(k))
      clashes.set(
        k,
        new Map([
          [center, version('a', '# Line\n\nBuild, then review.\n')],
          [x.host, version('b', '# Line\n\nPlan, build, then review.\n')],
        ]),
      )
    const v = clashes.get(k)!,
      [here, there] = [v.get(center), v.get(x.host)]
    return here && there && { path: CLASH, center: here.sha, there: there.sha }
  }
  const versionOf = (host: string, p: Params<'folders.file'>) => {
    const all = clashes.get(`${p.group}/${p.folder}`),
      v = p.file === CLASH ? all?.get(host) : undefined
    if (!all || !v) throw new HostError('absent', `${p.file} is not in the folder on this machine`)
    if (v.sha !== p.sha) throw new HostError('stale', `${p.file} changed on this machine: look at it again`)
    return { all, v }
  }
  const partKey = (x: { host: string; group: GroupId; folder: string }) => `${x.host}/${x.group}/${x.folder}`
  const rowsOf = (hub: string) => {
    const errorOf = (host: string, group: GroupId, folder: string) => {
      const error = opened.get(hub)?.get(partKey({ host, group, folder }))?.error
      return error && `${host === hub ? 'the center' : host}: ${error}`
    }
    const rows = (partsOf(hub) ?? []).map(({ group, folder, path, machine, host, off, joins, center }): FolderSync => {
      const isOpen = foldersOf(host).some((x) => x.group === group && x.folder === folder)
      const error = errorOf(host, group, folder) ?? errorOf(hub, group, folder)
      const clash = isOpen && !off ? clashOf(hub, { group, folder, path, host }) : undefined
      return {
        group,
        folder,
        machine,
        ...(center ? { center: true } : joins ? { name: host } : { host }),
        conflicts: clash ? 1 : 0,
        ...(clash && { conflictFiles: [clash] }),
        ...(error && { error }),
        state: error
          ? 'error'
          : off
            ? 'paused'
            : joins && !isOpen
              ? 'waiting'
              : !center && !H(host).connected
                ? 'offline'
                : installing(host) || installing(hub)
                  ? 'installing'
                  : clash
                    ? 'conflicts'
                    : isOpen
                      ? 'synced'
                      : 'syncing',
      }
    })
    for (const r of rows)
      if (r.center && r.state !== 'error' && r.state !== 'installing')
        Object.assign(r, centerRow(rows.filter((x) => !x.center && x.group === r.group && x.folder === r.folder)))
    return rows
  }
  // The center's pass: it closes each folder that it opened and wants no more, and opens each one that is wanted.
  const syncFolders = (center: string) => {
    const parts = partsOf(center)
    if (!parts) return void (isOf(center) === 'over' && opened.delete(center)) // it closes none
    if (parts.length) install(center)
    const mine = opened.get(center) ?? opened.set(center, new Map()).get(center)!,
      want = new Set(parts.map(partKey)),
      up = (x: { host: string }) => H(x.host)?.connected
    for (const [k, x] of mine) if (!want.has(k) && up(x)) (openFolder(x.host, x, null), mine.delete(k))
    for (const { host, group, folder, path, off, joins } of parts) {
      if (off || joins || !up({ host })) continue // a machine that joined: its own human opens it
      const x = { host, group, folder },
        k = partKey(x)
      try {
        openFolder(host, x, path)
        mine.set(k, x)
      } catch (e) {
        mine.set(k, { ...x, error: (e as Error).message })
      }
    }
  }
  const api = {
    'folders.pipe': noFolders,
    'folders.join': noFolders,
    'folders.dial': noFolders,
    'folders.hub': (host, { hub }) => {
      mods().fromHub(host)
      if (hub && mods().hubMembers(host).length) throw new HostError('hub', 'this host is the hub: it joins none')
      if (hub) folderHubs.set(host, hub)
      else folderHubs.delete(host)
      syncFolders(host)
      return {}
    },
    'folders.allow': (host, { path, ...name }) => {
      mods().fromHub(host)
      openFolder(host, name, path)
      return {}
    },
    'folders.allowed': (host) => {
      const { machine, group } = selfOf(host)
      return {
        machine,
        ...(group && { group }),
        folders: foldersOf(host).map((f) => ({ ...f, ...(installing(host) && { installing: true as const }) })),
      }
    },
    'folders.file': (host, p) => {
      const { sha: _, ...file } = versionOf(host, p).v
      return file
    },
    'folders.aside': (host, p) => {
      versionOf(host, p).all.delete(host)
      return { path: `~/.duckdock/folder-aside/${p.file.split('/').at(-1)}` }
    },
    'folders.hosts': (host, { hosts }) => (folderHosts.set(host, hosts), syncFolders(host), {}),
    'folders.status': (host) => ({
      engine: { version: 'mock', ...(installing(host) && { installing: true as const }) },
      rows: rowsOf(host),
    }),
  } satisfies Partial<Handlers>
  return { api, syncFolders }
}
