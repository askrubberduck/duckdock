// The kit library on the kits' source (protocol.ts kit.list): a folder of <name>.ddkit files (HostSettings kits.dir,
// else <home>/kits) and its kits.json, the hosts each kit is on. A file is read once per change (mtime, size); one that
// does not read as a kit is listed by none. Nothing here approves anything.
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs'
import { join } from 'node:path'

import { KIT_AGENTS } from '../agents.ts'
import { KIT_NAME, kitsJson } from '../kit-schema.ts'
import { type Kit, readKit } from '../kit.ts'
import type { BlobInfo, KitHosts, LibraryKit, Params } from '../protocol.ts'
import { parse } from '../settings-schema.ts'

type Assign = { hosts: Record<string, KitHosts> }

export function createKitLibrary(o: {
  dir: () => string
  take: (token: string) => Buffer // a blob's bytes, the blob removed
  hold: (b: Buffer) => string // bytes as a new blob's token
  info: (token: string) => Promise<BlobInfo>
  changed: () => void // kits {library: true}
}) {
  const dir = () => {
    const d = o.dir()
    mkdirSync(d, { recursive: true, mode: 0o700 })
    return d
  }
  const file = (name: string) => join(dir(), `${name}.ddkit`)
  const writeAtomic = (path: string, b: Uint8Array) => {
    const tmp = `${path}.tmp`
    const fd = openSync(tmp, 'w', 0o600)
    try {
      writeSync(fd, b)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(tmp, path)
  }
  // None yet: no kit on a host. A broken one fails every call: read as none, kit-sync would drop each kit everywhere.
  const readAssign = (): Assign => {
    const f = join(dir(), 'kits.json')
    let text: string
    try {
      text = readFileSync(f, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { hosts: {} }
      throw e
    }
    let j: unknown
    try {
      j = JSON.parse(text)
    } catch {
      throw new Error(`${f} is not valid JSON; fix or remove it`)
    }
    return parse(kitsJson, j, f)
  }
  const writeAssign = (a: Assign) =>
    writeAtomic(join(dir(), 'kits.json'), Buffer.from(JSON.stringify(a, null, 2) + '\n'))

  const cache = new Map<string, { key: string; kit: Kit | null }>()
  const kitAt = (name: string): Kit | null => {
    let key: string
    try {
      const st = statSync(file(name))
      key = `${st.mtimeMs}:${st.size}:${st.ino}`
    } catch {
      return null
    }
    const hit = cache.get(name)
    if (hit?.key === key) return hit.kit
    let kit: Kit | null = null
    try {
      kit = readKit(readFileSync(file(name)))
      if (kit.manifest.name !== name) kit = null // a file renamed by hand: its kit.toml names another
    } catch {} // not a kit
    cache.set(name, { key, kit })
    return kit
  }
  const view = (name: string, kit: Kit | null, hosts: KitHosts | undefined): LibraryKit => {
    const n = (top: string) => [...(kit?.files.keys() ?? [])].filter((p) => p.startsWith(`${top}/`))
    const text = kit?.files.get('instructions.md')
    const m = kit?.manifest
    return {
      name,
      ...(m?.description && { description: m.description }),
      version: kit?.version ?? '',
      exec: kit?.exec ?? '',
      agents: m?.agents ?? KIT_AGENTS,
      secrets: m?.secrets ?? [],
      parts: {
        skills: new Set(n('skills').map((p) => p.split('/')[1])).size,
        agents: n('agents').length,
        commands: n('commands').length,
        instructions: text ? new TextDecoder().decode(text.data).trim().split('\n').length : 0,
      },
      hosts: hosts ?? null,
      ...(!kit && { missing: true as const }),
    }
  }
  const names = () =>
    readdirSync(dir())
      .filter((f) => f.endsWith('.ddkit') && KIT_NAME.test(f.slice(0, -6)))
      .map((f) => f.slice(0, -6))

  return {
    list: () => {
      const a = readAssign()
      const all = new Set([...names(), ...Object.keys(a.hosts)])
      const kits = [...all]
        .toSorted()
        .map((n) => [n, kitAt(n)] as const)
        .filter(([n, k]) => k || a.hosts[n]) // a broken file on no host: not a kit of the library
        .map(([n, k]) => view(n, k, a.hosts[n]))
      return { dir: dir(), kits }
    },
    get: (p: Params<'kit.get'>) => {
      if (!kitAt(p.name)) throw new Error(`no kit ${p.name} in ${dir()}`)
      return o.info(o.hold(readFileSync(file(p.name))))
    },
    put: (p: Params<'kit.put'>) => {
      const bytes = o.take(p.token)
      const kit = readKit(bytes)
      const name = kit.manifest.name
      writeAtomic(file(name), bytes)
      const a = readAssign()
      if (p.hosts !== undefined) ((a.hosts[name] = p.hosts), writeAssign(a))
      o.changed()
      return view(name, kitAt(name), a.hosts[name])
    },
    assign: (p: Params<'kit.assign'>) => {
      if (!kitAt(p.name) && p.hosts !== null) throw new Error(`no kit ${p.name} in ${dir()}`)
      const a = readAssign()
      if (p.hosts === null) delete a.hosts[p.name]
      else a.hosts[p.name] = p.hosts
      writeAssign(a)
      o.changed()
      return {}
    },
    remove: (p: Params<'kit.remove'>) => {
      const a = readAssign()
      delete a.hosts[p.name]
      writeAssign(a)
      rmSync(file(p.name), { force: true })
      cache.delete(p.name)
      o.changed()
      return {}
    },
  }
}
