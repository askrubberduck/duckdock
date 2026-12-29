// The kits on this host (protocol.ts kit.apply): each one's files in its agents' dirs (AGENT_TRAITS kit), what each
// path is (kit_files), the version placed (kit_installs) and its .ddkit (<home>/kits-applied, for a conflict's take).
// A path has one owner. A file is the kit's once written by it, or found with the kit's sha256 (the host a kit was
// packed on owns its files at once). A path another kit owns it gives way to (suppressed): it takes the path once that
// kit lets it go. Anything else on the way is a conflict the human resolves.
import type { Database } from 'bun:sqlite'
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeSync,
} from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

import { AGENT_TRAITS, type AgentTraits, KIT_AGENTS } from '../../agents.ts'
import { type Kit, kitHelpers, readKit, sha256 } from '../../kits/kit.ts'
import { kitPlugins } from '../../kits/setup-kit.ts'
import {
  agentOn,
  type AgentKind,
  HostError,
  type HostKit,
  type HostSettings,
  type KitConflict,
  type KitHelper,
  type KitRef,
  type Params,
} from '../../protocol.ts'
import type { KitManifest } from '../../schema/kit.ts'
import type { HostOps } from '../host-ops.ts'
import { table } from '../schema.ts'
import { kitRoot } from './capture.ts'
import type { KitRun } from './run.ts'

type Row = {
  kit: string
  path: string
  base: string // the part's dir it sits in: no link is followed below it, and emptied dirs go up to it
  want: string // the kit's sha256 for it; '' the kit drops it
  state: 'own' | 'conflict' | 'keep' | 'suppressed'
  other: string // suppressed: the kit that has it
  mark: string // conflict: its reason; keep: the disk's sha256 kept; suppressed: the winner's sha256 then
}
type Install = {
  name: string
  version: string
  exec: string
  manifest: string
  agents: string
  text: string
  at: number
}
type Target = { data: Uint8Array; x: boolean; sha: string; base: string }

export function createKits(o: {
  home: string
  raw: Database
  host: () => HostSettings
  hasSecret: (name: string) => boolean
  take: (token: string) => Buffer // a blob's bytes, the blob removed
  run: KitRun // its tools and install.sh, once its files are placed
  ops: Pick<HostOps, 'serial' | 'queue'> // the host's one queue: its calls and runs wait behind an install
  changed: () => void // a kit placed or dropped: the slash menus and the clients follow
}) {
  table(
    o.raw,
    `
    CREATE TABLE IF NOT EXISTS kit_installs (
      name TEXT PRIMARY KEY,
      version TEXT NOT NULL,
      exec TEXT NOT NULL,
      manifest TEXT NOT NULL,
      agents TEXT NOT NULL,
      text TEXT NOT NULL DEFAULT '',
      at INTEGER NOT NULL
    )
  `,
  )
  table(
    o.raw,
    `
    CREATE TABLE IF NOT EXISTS kit_files (
      kit TEXT NOT NULL,
      path TEXT NOT NULL,
      base TEXT NOT NULL,
      want TEXT NOT NULL,
      state TEXT NOT NULL,
      other TEXT NOT NULL DEFAULT '',
      mark TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (kit, path)
    )
  `,
  )
  const store = join(o.home, 'kits-applied')
  mkdirSync(store, { recursive: true, mode: 0o700 })
  const q = {
    rows: o.raw.query<Row, [string]>('SELECT * FROM kit_files WHERE kit = ?'),
    row: o.raw.query<Row, [string, string]>('SELECT * FROM kit_files WHERE kit = ? AND path = ?'),
    owner: o.raw.query<Row, [string, string]>("SELECT * FROM kit_files WHERE path = ? AND kit != ? AND state = 'own'"),
    byPath: o.raw.query<Row, [string, string]>('SELECT * FROM kit_files WHERE path = ? AND kit != ?'),
    put: o.raw.query(
      'INSERT OR REPLACE INTO kit_files (kit, path, base, want, state, other, mark) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ),
    del: o.raw.query('DELETE FROM kit_files WHERE kit = ? AND path = ?'),
    install: o.raw.query<Install, [string]>('SELECT * FROM kit_installs WHERE name = ?'),
    installs: o.raw.query<Install, []>('SELECT * FROM kit_installs ORDER BY name'),
    setInstall: o.raw.query(
      'INSERT OR REPLACE INTO kit_installs (name, version, exec, manifest, agents, text, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ),
    unInstall: o.raw.query('DELETE FROM kit_installs WHERE name = ?'),
  }
  const put = (r: Row) => q.put.run(r.kit, r.path, r.base, r.want, r.state, r.other, r.mark)

  // One call at a time, in the host's queue: two applies never write the same dirs at once.
  const serial = o.ops.serial

  const agentsOf = (m: KitManifest, h: HostSettings) => {
    const all = m.agents ?? KIT_AGENTS
    return { placed: all.filter((a) => agentOn(h, a)), skipped: all.filter((a) => !agentOn(h, a)) }
  }
  // Each file of the kit at each of its agents' places.
  function targets(kit: Kit, h: HostSettings) {
    const out = new Map<string, Target>()
    for (const a of agentsOf(kit.manifest, h).placed) {
      const k: NonNullable<AgentTraits['kit']> = AGENT_TRAITS[a].kit!,
        root = kitRoot(a, h)
      for (const [p, f] of kit.files) {
        const [top, ...rest] = p.split('/')
        const part = top === 'skills' ? k.skills : top === 'agents' ? k.agents : top === 'commands' ? k.commands : null
        if (!part || !rest.length) continue
        const base = join(root, part)
        out.set(join(base, ...rest), { data: f.data, x: f.x, sha: sha256(f.data), base })
      }
    }
    return out
  }

  // What is at path: its sha256, '' none, or link (a link, or something not a file, on the way below base).
  function disk(path: string, base: string): string {
    const parts = relative(base, path).split(sep)
    let at = base
    for (let i = 0; i < parts.length; i++) {
      at = join(at, parts[i]!)
      let st
      try {
        st = lstatSync(at)
      } catch {
        return ''
      }
      if (st.isSymbolicLink()) return 'link'
      if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile()) return 'link'
    }
    return sha256(readFileSync(path))
  }
  // Written beside it and renamed: a cut write leaves the old file or none, never half.
  function write(path: string, t: Target) {
    mkdirSync(t.base, { recursive: true })
    for (let d = t.base, parts = relative(t.base, dirname(path)).split(sep).filter(Boolean); parts.length;) {
      d = join(d, parts.shift()!)
      try {
        mkdirSync(d)
      } catch {
        if (!lstatSync(d).isDirectory()) throw new Error(`${d} is not a directory`)
      }
    }
    const tmp = `${path}.ddkit-${randomBytes(4).toString('hex')}`
    const fd = openSync(tmp, 'wx', t.x ? 0o755 : 0o644)
    try {
      writeSync(fd, t.data)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    try {
      renameSync(tmp, path)
    } catch (e) {
      rmSync(tmp, { force: true })
      throw e
    }
  }
  // The file, then each dir it emptied up to base.
  function remove(path: string, base: string) {
    rmSync(path, { force: true })
    for (let d = dirname(path); d.startsWith(base + sep); d = dirname(d)) {
      try {
        if (readdirSync(d).length) break
        rmdirSync(d)
      } catch {
        break
      }
    }
  }

  // kit's files in place (null: none, a drop): what the module comment says. A file the kit found with its sha256 and
  // never wrote (mark found) is the human's again once the kit lets it go: released, not removed. A path that fails
  // (no right to write it) is a conflict of its own; the rest still go. Returns the paths it removed or released.
  function place(name: string, kit: Kit | null) {
    const want = kit ? targets(kit, o.host()) : new Map<string, Target>()
    const rows = new Map(q.rows.all(name).map((r) => [r.path, r]))
    const freed: string[] = []
    const conflict = (path: string, t: Target | null, base: string, mark: string) =>
      put({ kit: name, path, base, want: t?.sha ?? '', state: 'conflict', other: '', mark })
    const tried = (path: string, t: Target | null, base: string, f: () => void) => {
      try {
        f()
      } catch {
        conflict(path, t, base, 'error')
      }
    }
    for (const [path, t] of want) {
      const r = rows.get(path),
        d = disk(path, t.base)
      const own = (mark = '') => put({ kit: name, path, base: t.base, want: t.sha, state: 'own', other: '', mark })
      const wrote = () => tried(path, t, t.base, () => (write(path, t), own()))
      if (d === 'link') {
        conflict(path, t, t.base, 'link')
        continue
      }
      if (r?.state === 'own') {
        if (d === t.sha) own(r.mark)
        else if (d === r.want || d === '') wrote()
        else conflict(path, t, t.base, 'edited')
        continue
      }
      if (r?.state === 'keep' && d === r.mark) {
        put({ ...r, want: t.sha })
        continue
      }
      const w = q.owner.get(path, name)
      if (w) put({ kit: name, path, base: t.base, want: t.sha, state: 'suppressed', other: w.kit, mark: w.want })
      else if (d === '') wrote()
      else if (d === t.sha) own('found')
      else conflict(path, t, t.base, r?.state === 'conflict' && r.mark === 'edited' ? 'edited' : 'foreign')
    }
    for (const r of rows.values()) {
      if (want.has(r.path)) continue
      const d = disk(r.path, r.base)
      if (r.state === 'own' && r.mark === 'found') (q.del.run(name, r.path), freed.push(r.path))
      else if (r.state === 'own' && (d === r.want || d === ''))
        tried(r.path, null, r.base, () => (remove(r.path, r.base), q.del.run(name, r.path), freed.push(r.path)))
      else if (r.state === 'own' || (r.state === 'conflict' && r.want === '' && d !== ''))
        conflict(r.path, null, r.base, 'edited')
      else q.del.run(name, r.path)
    }
    return freed
  }
  // The kits that gave way to name on a path it freed: placed again from their copies, so the path is theirs now.
  function revive(name: string, freed: string[]) {
    const others = new Set(
      freed.flatMap((path) =>
        q.byPath.all(path, name).flatMap((r) => (r.state === 'suppressed' || r.state === 'conflict' ? [r.kit] : [])),
      ),
    )
    for (const k of others)
      try {
        place(k, readKit(readFileSync(copy(k))))
      } catch {} // its copy gone or broken: it shows as it was till its next apply
  }
  const placed = (name: string, kit: Kit | null) => o.raw.transaction(() => revive(name, place(name, kit)))()
  // The agents placed for and the dirs they were placed in: a change of either is a redo.
  const placedFor = (m: KitManifest) => {
    const h = o.host()
    return JSON.stringify(agentsOf(m, h).placed.map((a) => [a, kitRoot(a, h)]))
  }

  // Each placed kit as read from its copy, by version: status asks for its tools often.
  const read = new Map<string, Kit>()
  const placedKit = (i: Install) => {
    const k = read.get(i.name)
    if (k?.version === i.version) return k
    try {
      const x = readKit(readFileSync(copy(i.name)))
      read.set(i.name, x)
      return x
    } catch {
      return null // its copy gone: no tools shown
    }
  }
  // The plugins the kits here name, their agents on or off: an agent turned off keeps its plugins.
  const wanted = () => q.installs.all().flatMap((i) => kitPlugins(JSON.parse(i.manifest) as KitManifest))
  // Its tools and install.sh, an op after what the queue holds; the call that placed it answers first. Each run is its
  // own op: one asked while another runs still runs after it (a new version's). Its log is the kit's.
  let runs = 0
  const runAfter = (name: string, force = false) =>
    void o.ops.queue(
      { key: `kit/${name}/${++runs}`, kind: 'kit', kit: name },
      async () => {
        const i = q.install.get(name),
          k = i && placedKit(i)
        const failed = (e: Error) => (console.error(`duckdock hostd: kit ${name}: ${e.message}`), false)
        const ran = !k || (await o.run.run(name, k, force).catch(failed))
        // a kit dropped meanwhile: its drop sweeps
        const ok = (!i || (await o.run.sweep(wanted(), name).catch(failed))) && ran
        return { state: ok ? 'ok' : 'failed' }
      },
      () => o.run.log(name),
    )

  function statusOf(i: Install): HostKit {
    const h = o.host()
    const m = JSON.parse(i.manifest) as KitManifest
    const { skipped } = agentsOf(m, h)
    const rows = q.rows.all(i.name)
    const conflicts: KitConflict[] = rows
      .filter((r) => r.state === 'conflict')
      .map((r) => {
        const d = disk(r.path, r.base)
        return { path: r.path, reason: r.mark as KitConflict['reason'], disk: d === 'link' ? '' : d, kit: r.want }
      })
    const shared = new Map<string, number>()
    for (const r of rows) if (r.state === 'suppressed') shared.set(r.other, (shared.get(r.other) ?? 0) + 1)
    return {
      name: i.name,
      version: i.version,
      exec: i.exec,
      files: rows.filter((r) => r.state === 'own').length,
      conflicts,
      shared: [...shared].map(([kit, files]) => ({ kit, files })),
      skipped,
      missingSecrets: (m.secrets ?? []).filter((n) => !o.hasSecret(n)),
      instructions: !!i.text,
      at: i.at,
      ...(placedFor(m) !== i.agents && { redo: true as const }),
      ...(() => {
        const k = placedKit(i)
        return k ? o.run.state(i.name, k) : { tools: [] }
      })(),
    }
  }
  const status = (name: string) => {
    const i = q.install.get(name)
    if (!i) throw new Error(`no kit ${name} on this host`)
    return statusOf(i)
  }
  const copy = (name: string) => join(store, `${name}.ddkit`)

  return {
    apply: (p: Params<'kit.apply'>) =>
      serial(() => {
        const bytes = o.take(p.token)
        const kit = readKit(bytes)
        if (kit.manifest.name !== p.name) throw new Error(`the kit is ${kit.manifest.name}, not ${p.name}`)
        if (kit.version !== p.version || kit.exec !== p.exec)
          throw new Error(`${p.name}: its version or what it may run is not the one sent; nothing placed`)
        const tmp = `${copy(p.name)}.tmp`
        const fd = openSync(tmp, 'w', 0o600)
        try {
          writeSync(fd, bytes)
          fsyncSync(fd)
        } finally {
          closeSync(fd)
        }
        renameSync(tmp, copy(p.name))
        placed(p.name, kit)
        const text = kit.files.get('instructions.md')
        q.setInstall.run(
          p.name,
          kit.version,
          kit.exec,
          JSON.stringify(kit.manifest),
          placedFor(kit.manifest),
          text ? new TextDecoder().decode(text.data).trim() : '',
          Date.now(),
        )
        o.changed()
        runAfter(p.name)
        return status(p.name)
      }),
    drop: (p: Params<'kit.drop'>) => (
      o.run.kill(p.name),
      serial(() => {
        try {
          placed(p.name, null)
          // A file it could not remove (edited) stays the human's; a kit that gave way to it is placed again (a conflict).
          const left = q.rows.all(p.name).map((r) => r.path)
          o.raw.query("DELETE FROM kit_files WHERE kit = ? AND state != 'own'").run(p.name)
          o.raw.transaction(() => revive(p.name, left))()
          q.unInstall.run(p.name)
          o.run.drop(p.name)
          read.delete(p.name)
          rmSync(copy(p.name), { force: true })
          o.changed()
          return {}
        } finally {
          o.run.dropEnd(p.name)
          // after the answer: an uninstall takes seconds
          void serial(() => o.run.sweep(wanted())).then(
            (ok) => ok || console.error(`duckdock hostd: kit ${p.name}: a plugin of it was not removed`),
            (e: Error) => console.error(`duckdock hostd: kit ${p.name}: ${e.message}`),
          )
        }
      })
    ),
    status: (): { kits: HostKit[] } => ({ kits: q.installs.all().map(statusOf) }),
    resolve: (p: Params<'kit.resolve'>) =>
      serial(() => {
        const r = q.row.get(p.name, p.path)
        if (!r || r.state !== 'conflict') throw new Error(`${p.path} is no conflict of ${p.name}`)
        const d = disk(r.path, r.base)
        if (d === 'link' && p.take === 'take') throw new Error(`${p.path}: a link on its way; remove it by hand first`)
        if ((d === 'link' ? '' : d) !== p.disk || r.want !== p.kit)
          throw new HostError('stale', `${p.path} changed since it was shown; look again`)
        const w = q.owner.get(r.path, p.name)
        if (p.take === 'keep') {
          if (!r.want) (q.del.run(p.name, r.path), o.raw.transaction(() => revive(p.name, [r.path]))())
          else if (w) put({ ...r, state: 'suppressed', other: w.kit, mark: w.want })
          else put({ ...r, state: 'keep', other: '', mark: d })
        } else if (!r.want) {
          remove(r.path, r.base)
          q.del.run(p.name, r.path)
          o.raw.transaction(() => revive(p.name, [r.path]))()
        } else {
          const t = targets(readKit(readFileSync(copy(p.name))), o.host()).get(r.path)
          if (!t || t.sha !== r.want) throw new HostError('stale', `${p.path} is not the kit's now; look again`)
          write(r.path, t)
          if (w) put({ ...w, state: 'suppressed', other: p.name, mark: r.want })
          put({ ...r, state: 'own', other: '', mark: '' })
        }
        o.changed()
        return status(p.name)
      }),
    rerun: (p: Params<'kit.rerun'>) => {
      const s = status(p.name)
      runAfter(p.name, !!p.script)
      return s
    },
    log: (p: Params<'kit.log'>) => (status(p.name), { text: o.run.log(p.name, p.tail) }),
    answer: (p: Params<'kit.answer'>) => (status(p.name), o.run.answer(p)),
    // The MCP servers of the kits here, by name: the first kit's (by name) of two that name one; kit: whose (its
    // file's name, and the name the human gave it).
    mcp: (): Record<string, NonNullable<KitManifest['mcp']>[string] & { kit: KitRef }> => {
      const out: Record<string, NonNullable<KitManifest['mcp']>[string] & { kit: KitRef }> = {}
      for (const i of q.installs.all()) {
        const m = JSON.parse(i.manifest) as KitManifest
        for (const [n, srv] of Object.entries(m.mcp ?? {}))
          out[n] ??= { ...srv, kit: { name: i.name, ...(m.title && { title: m.title }) } }
      }
      return out
    },
    // The helpers that the kits here offer.
    helpers: (): KitHelper[] =>
      q.installs.all().flatMap((i) => {
        const { title } = JSON.parse(i.manifest) as KitManifest
        return kitHelpers(placedKit(i)?.files ?? new Map()).map((x) => ({ kit: i.name, ...(title && { title }), ...x }))
      }),
    root: (a: AgentKind) => kitRoot(a, o.host()), // an agent's kit dir, as its chats get it (sessions/peers.ts ownAgent)
    // Every kit's instructions.md here, by name: the chats' instructions after the style.
    instructions: () => q.installs.all().flatMap((i) => (i.text ? [i.text] : [])),
  }
}
