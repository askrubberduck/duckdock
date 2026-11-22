// Kits as hostd's (kit-library.ts on each host, kits.ts per host): a library of .ddkit bytes checked by readKit, each
// host's kits by name. The mock places no file: a kit's files are its parts per agent, a seeded conflict on server-1.
import { KIT_AGENTS } from '../../agents.ts'
import { encodeKit, execView, type Kit, readKit } from '../../kit.ts'
import { agentOn, HostError, type HostKit, type KitHosts, type LibraryKit } from '../../protocol.ts'
import type { Ctx, Deps, Handlers } from './index.ts'

const text = (s: string) => ({ data: new TextEncoder().encode(s), x: false })
const seedKit = (name: string, description: string, parts: string[]) =>
  encodeKit(
    new Map([
      ['kit.toml', text(`name = "${name}"\ndescription = "${description}"\n`)],
      ...parts.map(
        (p) => [p, text(p.endsWith('SKILL.md') ? `---\nname: ${p.split('/')[1]}\n---\n` : `# ${p}\n`)] as const,
      ),
    ]),
  )

export function createKits(cx: Deps, mods: () => Ctx) {
  type Lib = {
    bytes: Map<string, Uint8Array>
    ready: Map<string, Uint8Array>
    hosts: Map<string, KitHosts>
    approved: Map<string, Set<string>>
    pending?: string
  }
  const libs = new Map<string, Lib>()
  const libOf = (host: string) =>
    libs.get(host)
    ?? (libs.set(host, { bytes: new Map(), ready: new Map(), hosts: new Map(), approved: new Map() }), libs.get(host)!)
  // As hostd's promote: the folder's version is the ready one once it runs nothing or its exec is approved.
  const promote = (l: Lib, name: string) => {
    const b = l.bytes.get(name)
    if (!b) return
    const k = readKit(b)
    if (!k.exec || l.approved.get(name)?.has(k.exec)) l.ready.set(name, b)
  }
  const local = libOf('local')
  local.bytes.set('vk-base', seedKit('vk-base', 'Skills and agents', ['skills/review/SKILL.md', 'agents/reviewer.md']))
  local.bytes.set('notes', seedKit('notes', 'Note skills', ['skills/notes/SKILL.md', 'instructions.md']))
  local.hosts.set('vk-base', 'all')
  const snaps = new Map<string, Lib>() // library.export's, by their token
  const placed = new Map<string, Map<string, HostKit>>()
  const placedOf = (host: string) => placed.get(host) ?? (placed.set(host, new Map()), placed.get(host)!)

  const view = (l: Lib, name: string): LibraryKit => {
    const b = l.bytes.get(name),
      hosts = l.hosts.get(name),
      r = l.ready.get(name)
    let k: Kit | null = null
    try {
      k = b ? readKit(b) : null
    } catch {}
    const n = (top: string) => [...(k?.files.keys() ?? [])].filter((p) => p.startsWith(`${top}/`))
    return {
      name,
      ...(k?.manifest.description && { description: k.manifest.description }),
      version: k?.version ?? '',
      exec: k?.exec ?? '',
      agents: k?.manifest.agents ?? KIT_AGENTS,
      secrets: k?.manifest.secrets ?? [],
      parts: {
        skills: new Set(n('skills').map((p) => p.split('/')[1])).size,
        agents: n('agents').length,
        commands: n('commands').length,
        instructions: k?.files.has('instructions.md') ? 1 : 0,
      },
      hosts: hosts ?? null,
      ...(!k && { missing: true as const }),
      ...(r && { ready: { version: readKit(r).version, exec: readKit(r).exec } }),
      ...(k?.exec && !l.approved.get(name)?.has(k.exec) && { approve: true as const }),
    }
  }
  // As hostd's: a library waiting for its copy takes no change.
  const notPending = (host: string) => {
    const from = libOf(host).pending
    if (from) throw new Error(`the kit library waits for its copy from ${from}; wait for it, or start again here`)
  }
  const take = (host: string, token: string) =>
    Buffer.from(cx.call(host, 'blob.read', { token, offset: 0 }).data, 'base64')
  const changed = (host: string, library: boolean) => cx.emit({ type: 'kits', host, library })
  // As hostd's server.ts fromHub: a hub's member takes kits from its hub alone; the mock's client is no hub.
  const fromHub = (host: string) => {
    if (mods().hostOf(host)?.hub?.name) throw new HostError('hub', "this host's kits come from its hub; refused")
  }

  const api = {
    'kit.list': (host) => {
      const l = libOf(host)
      const names = [...new Set([...l.bytes.keys(), ...l.hosts.keys()])].toSorted()
      names.forEach((n) => promote(l, n))
      const kits = names.map((n) => view(l, n))
      return {
        dir: '/home/mock/.duckdock/kits',
        kits: kits.filter((k) => !k.missing || k.hosts), // as hostd's
        ...(l.pending && { pending: l.pending }),
      }
    },
    'kit.get': (host, p) => {
      const l = libOf(host)
      const b = (p.current ? l.bytes : l.ready).get(p.name)
      if (!b) throw new Error(p.current ? `no kit ${p.name}` : `${p.name} has no approved version yet`)
      const { token } = cx.call(host, 'blob.write', { offset: 0, data: Buffer.from(b).toString('base64') })
      return { token, size: b.length, sha256: new Bun.CryptoHasher('sha256').update(b).digest('hex') }
    },
    'kit.put': (host, p) => {
      notPending(host)
      const b = take(host, p.token)
      const k = readKit(b)
      const l = libOf(host)
      l.bytes.set(k.manifest.name, b)
      if (p.hosts !== undefined) l.hosts.set(k.manifest.name, p.hosts)
      promote(l, k.manifest.name)
      changed(host, true)
      return view(l, k.manifest.name)
    },
    'kit.assign': (host, p) => {
      notPending(host)
      const l = libOf(host)
      if (!l.bytes.has(p.name) && p.hosts !== null) throw new Error(`no kit ${p.name}`)
      if (p.hosts === null) l.hosts.delete(p.name)
      else l.hosts.set(p.name, p.hosts)
      changed(host, true)
      return {}
    },
    'kit.pending': (host, p) => {
      const l = libOf(host)
      // as hostd's: null starts the library again empty
      if (p.from === null) libs.set(host, { bytes: new Map(), ready: new Map(), hosts: new Map(), approved: new Map() })
      else l.pending = p.from
      changed(host, true)
      return {}
    },
    // The snapshot: the library itself, by a token of its own (the mock keeps no files).
    'library.export': (host) => {
      const token = `lib-${host}-${Date.now()}`
      snaps.set(token, libOf(host))
      const { token: t } = cx.call(host, 'blob.write', { offset: 0, data: Buffer.from(token).toString('base64') })
      return { token: t, size: token.length, sha256: '' }
    },
    'library.import': (host, p) => {
      const from = snaps.get(take(host, p.token).toString())
      if (!from) throw new Error('not a library snapshot')
      libs.set(host, {
        bytes: new Map(from.bytes),
        ready: new Map(from.ready),
        hosts: new Map(from.hosts),
        approved: new Map(from.approved),
      })
      changed(host, true)
      return {}
    },
    'kit.remove': (host, p) => {
      notPending(host)
      const l = libOf(host)
      l.bytes.delete(p.name)
      l.ready.delete(p.name)
      l.approved.delete(p.name)
      l.hosts.delete(p.name)
      changed(host, true)
      return {}
    },
    'kit.apply': (host, p) => {
      fromHub(host)
      const k = readKit(take(host, p.token))
      if (k.manifest.name !== p.name || k.version !== p.version || k.exec !== p.exec)
        throw new Error(`${p.name}: its version or what it may run is not the one sent; nothing placed`)
      const h = mods().hostOf(host)
      const agents = k.manifest.agents ?? KIT_AGENTS
      const files = [...k.files.keys()].filter((f) => /^(skills|agents|commands)\//.test(f)).length
      const kit: HostKit = {
        name: p.name,
        version: p.version,
        exec: p.exec,
        files: files * agents.filter((a) => agentOn(h, a)).length,
        conflicts:
          host === 'server-1' && p.name === 'vk-base'
            ? [
                {
                  path: '/home/me/.claude/agents/reviewer.md',
                  reason: 'edited',
                  disk: 'a'.repeat(64),
                  kit: 'b'.repeat(64),
                },
              ]
            : [],
        skipped: agents.filter((a) => !agentOn(h, a)),
        missingSecrets: [],
        instructions: k.files.has('instructions.md'),
        at: Date.now(),
        tools: [],
      }
      placedOf(host).set(p.name, kit)
      changed(host, false)
      return kit
    },
    'kit.drop': (host, p) => {
      fromHub(host)
      placedOf(host).delete(p.name)
      changed(host, false)
      return {}
    },
    'kit.status': (host) => ({ kits: [...placedOf(host).values()] }),
    'kit.review': (host, p) => {
      const l = libOf(host),
        b = l.bytes.get(p.name)
      if (!b) throw new Error(`no kit ${p.name}`)
      const r = l.ready.get(p.name)
      return {
        name: p.name,
        from: r ? execView(readKit(r)) : null,
        to: execView(readKit(b)),
        files: { added: [], removed: [], changed: [] },
      }
    },
    'kit.approve': (host, p) => {
      notPending(host)
      const l = libOf(host),
        b = l.bytes.get(p.name)
      if (!b) throw new Error(`no kit ${p.name}`)
      if (readKit(b).exec !== p.exec) throw new HostError('stale', `${p.name} changed since it was shown; look again`)
      l.approved.set(p.name, new Set([...(l.approved.get(p.name) ?? []), p.exec]))
      promote(l, p.name)
      changed(host, true)
      return view(l, p.name)
    },
    'kit.rerun': (host, p) => {
      const k = placedOf(host).get(p.name)
      if (!k) throw new Error(`no kit ${p.name} on this host`)
      return k
    },
    'kit.log': (host, p) => {
      if (!placedOf(host).has(p.name)) throw new Error(`no kit ${p.name} on this host`)
      return { text: '' }
    },
    'kit.resolve': (host, p) => {
      const k = placedOf(host).get(p.name)
      const c = k?.conflicts.find((x) => x.path === p.path)
      if (!k || !c) throw new Error(`${p.path} is no conflict of ${p.name}`)
      if (c.disk !== p.disk || c.kit !== p.kit) throw new HostError('stale', `${p.path} changed since it was shown`)
      k.conflicts = k.conflicts.filter((x) => x !== c)
      if (p.take === 'take') k.files++
      changed(host, false)
      return k
    },
  } satisfies Partial<Handlers>
  return { api }
}
