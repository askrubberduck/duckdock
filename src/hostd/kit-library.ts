// The kit library on the kits' source (protocol.ts kit.list): a folder of <name>.ddkit files (HostSettings kits.dir,
// else <home>/kits), its kits.json (the groups each kit goes to, the execs the human approved), groups.json (the host
// groups, protocol/groups.ts), automations.json (protocol/automation.ts) and .approved/<name>.ddkit, the version hosts get. A version whose exec is '' or approved goes there at once; another waits for kit.approve.
// A file is read once per change (mtime, size); one that does not read as a kit is listed by none. Only kit.approve
// approves: put (an import, a pack) never does. A version an agent made (save) waits for it even if it runs nothing.
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  cpSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { KIT_AGENTS } from '../agents.ts'
import { itemsNeed } from '../client/setup-kit.ts'
import { asGroupId, asMachineId } from '../ids.ts'
import {
  groupsJson,
  KIT_NAME,
  kitsJson,
  type KitsJson,
  libraryJson,
  librarySnapshot,
  vaultJson,
  vaultSecrets,
} from '../kit-schema.ts'
import {
  editKit,
  encodeKit,
  showKit,
  execView,
  type Kit,
  type KitFiles,
  kitOf,
  kitParts,
  kitTools,
  readKit,
  renamed,
  scanKit,
  sha256,
} from '../kit.ts'
import { automationsJson } from '../params-automation-schema.ts'
import {
  type Automation,
  AUTOMATIONS_FORMAT,
  type AutomationId,
  type BlobInfo,
  firstGroups,
  type GroupId,
  HostError,
  type HostGroups,
  LIBRARY_FORMAT,
  groupsHold,
  groupsNeed,
  type KitReview,
  type KitShow,
  type LibraryKit,
  offGroup,
  switched,
  type Params,
  putAutomation,
  putGroup,
  withoutFolders,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import * as rules from './library-marks.ts'
import type { Marks } from './library-marks.ts'
import { inside } from './path.ts'

export function createKitLibrary(o: {
  dir: () => string
  marks: string // <home>/library.json
  replaced: string // <home>/replaced: what an import took the place of (vault.ts hidden keeps it out of the archive)
  vault: string // the vault's dir (hostd/vault.ts): it moves with the library
  vaultFiles: () => string[] // its files a snapshot carries, under that dir
  secrets: () => string[] // the values a key scan looks for: this host's secrets and the vault's
  take: (token: string) => Buffer // a blob's bytes, the blob removed
  path: (token: string) => string // a blob's file, kept (a dry put)
  hold: (b: Buffer) => string // bytes as a new blob's token
  info: (token: string) => Promise<BlobInfo>
  changed: () => void // kits {library: true}
  unassign: (group: GroupId) => void // a group deleted: the vault's entries go off it
}) {
  const dir = () => {
    const d = o.dir()
    mkdirSync(d, { recursive: true, mode: 0o700 })
    return d
  }
  const file = (name: string) => join(dir(), `${name}.ddkit`)
  const ready = (name: string) => join(dir(), '.approved', `${name}.ddkit`)
  const writeAtomic = (path: string, b: Uint8Array) => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const tmp = `${path}.tmp`
    try {
      const fd = openSync(tmp, 'w', 0o600)
      try {
        writeSync(fd, b)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(tmp, path)
    } catch (e) {
      rmSync(tmp, { force: true })
      throw e
    }
  }
  // A JSON file of the folder; none: null. One that does not read throws.
  const readJson = (f: string): unknown => {
    let text: string
    try {
      text = readFileSync(f, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
    try {
      return JSON.parse(text)
    } catch {
      throw new Error(`${f} is not valid JSON; fix it`)
    }
  }
  // None yet: made with its main group (its name stored; a page may show main's in its own language).
  const readGroups = (): HostGroups => {
    const f = join(dir(), 'groups.json'),
      j = readJson(f)
    if (j !== null) return parse(groupsJson, j, f)
    const g = firstGroups(asGroupId(randomUUID()))
    writeGroups(g)
    return g
  }
  const writeGroups = (g: HostGroups) =>
    writeAtomic(join(dir(), 'groups.json'), Buffer.from(JSON.stringify(g, null, 2) + '\n'))
  // None yet: no kit on a host. A broken one fails every call: read as none, kit-sync would drop each kit everywhere.
  const readAssign = (): KitsJson => {
    const f = join(dir(), 'kits.json'),
      j = readJson(f)
    return j === null ? { groups: {} } : parse(kitsJson, j, f)
  }
  const writeAssign = (a: KitsJson) =>
    writeAtomic(join(dir(), 'kits.json'), Buffer.from(JSON.stringify(a, null, 2) + '\n'))
  const autoFile = () => join(o.dir(), 'automations.json')
  const readAutos = (): Automation[] => {
    const f = autoFile(),
      j = readJson(f)
    return j === null ? [] : parse(automationsJson, j, f).automations
  }
  const writeAutos = (automations: Automation[]) =>
    writeAtomic(autoFile(), Buffer.from(JSON.stringify({ automations }, null, 2) + '\n'))
  const mustAuto = (all: Automation[], id: AutomationId) => {
    const a = all.find((x) => x.id === id)
    if (!a) throw new HostError('absent', `no automation ${id}`)
    return a
  }
  // kit.assign's, kit.put's: [] none.
  const setGroups = (a: KitsJson, name: string, groups: GroupId[]) => {
    if (groups.length) a.groups[name] = groups
    else delete a.groups[name]
  }

  const cache = new Map<string, { key: string; kit: Kit | null }>()
  const readAt = (name: string, path: string): Kit | null => {
    let key: string
    try {
      const st = statSync(path)
      key = `${st.mtimeMs}:${st.size}:${st.ino}`
    } catch {
      return null
    }
    const hit = cache.get(path)
    if (hit?.key === key) return hit.kit
    let kit: Kit | null = null
    try {
      kit = readKit(readFileSync(path))
      if (kit.manifest.name !== name) kit = null // a file renamed by hand: its kit.toml names another
    } catch {} // not a kit
    cache.set(path, { key, kit })
    return kit
  }
  const kitAt = (name: string) => readAt(name, file(name))
  // Its id and marks: in hostd's home, so another kits.dir keeps them.
  const readMarks = (): Marks => {
    let text: string
    try {
      text = readFileSync(o.marks, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      const made = { id: asMachineId(randomUUID()) }
      writeMarks(made)
      return made
    }
    let j: unknown
    try {
      j = JSON.parse(text)
    } catch {
      throw new Error(`${o.marks} is not valid JSON; fix it`)
    }
    return parse(libraryJson, j, o.marks)
  }
  const writeMarks = (m: Marks) => writeAtomic(o.marks, Buffer.from(JSON.stringify(m, null, 2) + '\n'))
  const notPending = () => rules.notPending(readMarks())
  // Its values, index and files; the folder stays (it may be a link).
  const eraseVault = () => {
    if (existsSync(o.vault)) for (const f of readdirSync(o.vault)) rmSync(join(o.vault, f), { recursive: true })
    mkdirSync(join(o.vault, 'files'), { recursive: true, mode: 0o700 })
  }
  // groups.json as it is: null if there is none yet, and none made by the look. One that does not read throws.
  const groupsNow = () => {
    const f = join(o.dir(), 'groups.json'),
      j = readJson(f)
    return j === null ? null : parse(groupsJson, j, f)
  }
  const dropFolders = () => {
    const g = groupsNow()
    if (g && groupsHold(g)) writeGroups(withoutFolders(g))
  }
  // Kits, secrets or automations are kept here; not made by the look (kit-agent.ts here). One that does not read counts.
  const holds = () => {
    try {
      const ls = (d: string) => (existsSync(d) ? readdirSync(d) : [])
      const json = (f: string): unknown => JSON.parse(readFileSync(join(o.vault, f), 'utf8'))
      return (
        ls(o.dir())
          .concat(ls(join(o.dir(), '.approved')))
          .some((f) => f.endsWith('.ddkit'))
        || readAutos().length > 0
        || ls(join(o.vault, 'files')).some((f) => !f.endsWith('.tmp'))
        || (existsSync(join(o.vault, 'vault.json'))
          && parse(vaultJson, json('vault.json'), 'vault.json').entries.length > 0)
        || (existsSync(join(o.vault, 'secrets.json'))
          && Object.keys(parse(vaultSecrets, json('secrets.json'), 'secrets.json')).length > 0)
      )
    } catch {
      return true
    }
  }
  // What groups.json keeps and the format it takes; one that does not read counts as kept, in the newest format.
  const groupsHeld = (): rules.Held => {
    try {
      const g = groupsNow()
      return { holds: !!g && groupsHold(g), needs: g ? groupsNeed(g) : undefined }
    } catch {
      return { holds: true, needs: LIBRARY_FORMAT }
    }
  }
  // As the marks' rules take it; what does not read takes the newest format.
  const contents = (): rules.Held => {
    const g = groupsHeld()
    let items: number | undefined = LIBRARY_FORMAT
    try {
      const kits = existsSync(o.dir()) ? names() : [] // names() makes the folder, and here() goes by it
      const kinds = kits.flatMap((n) => [kitAt(n)?.manifest, readyAt(n)?.manifest])
      items = readAutos().length ? AUTOMATIONS_FORMAT : itemsNeed(kinds)
    } catch {}
    return { holds: g.holds || holds(), needs: items ?? g.needs }
  }
  const readyAt = (name: string) => readAt(name, ready(name))
  // A version an agent made, or one made from it: held till the human approves that very version (approve takes it out).
  type Marked = Pick<KitsJson, 'approved' | 'held'>
  const held = (a: Marked, k: Kit | null) => !!k && !!a.held?.[k.manifest.name]?.includes(k.version)
  const key = (a: Marked, k: Kit) => (held(a, k) ? k.version : k.exec) // what kit.approve takes
  const ok = (a: Marked, k: Kit) => !held(a, k) && (!k.exec || !!a.approved?.[k.manifest.name]?.includes(k.exec))
  // Before its file is written: a cut save leaves a hold, never a version that goes by itself. The ready one needs none.
  const hold = (k: Kit) => {
    const a = readAssign(),
      n = k.manifest.name
    if (readyAt(n)?.version === k.version) return
    writeAssign({ ...a, held: { ...a.held, [n]: [...new Set([...(a.held?.[n] ?? []), k.version])] } })
  }
  // The folder's version into .approved when it may go.
  // One read: the bytes checked are the bytes copied (a sync tool may replace the file between two).
  const promote = (name: string, a: KitsJson) => {
    const k = kitAt(name)
    if (!k || !ok(a, k) || readyAt(name)?.version === k.version) return
    const b = readFileSync(file(name))
    const x = readKit(b)
    if (x.manifest.name !== name || !ok(a, x)) return
    mkdirSync(join(dir(), '.approved'), { recursive: true, mode: 0o700 })
    writeAtomic(ready(name), b)
  }
  // On a list: a promote that fails (a read-only or full disk) leaves that kit as it was, the list still answers.
  const tryPromote = (name: string, a: KitsJson) => {
    try {
      promote(name, a)
    } catch (e) {
      console.error(`duckdock hostd: kit ${name}: ${(e as Error).message}`)
    }
  }
  const view = (name: string, kit: Kit | null, a: KitsJson): LibraryKit => {
    const r = readyAt(name)
    const m = kit?.manifest,
      tools = r && kitTools(r.manifest) // what a host gets: the ready version's
    return {
      name,
      ...(m?.title && { title: m.title }),
      ...(m?.description && { description: m.description }),
      version: kit?.version ?? '',
      exec: kit?.exec ?? '',
      agents: m?.agents ?? KIT_AGENTS,
      secrets: m?.secrets ?? [],
      parts: kitParts(kit),
      ...(tools && { tools }),
      ...(r?.files.has('install.sh') && { install: true as const }),
      groups: a.groups[name] ?? [],
      ...(!kit && { missing: true as const }),
      ...(r && { ready: { version: r.version, exec: r.exec } }),
      ...(kit && !ok(a, kit) && { approve: true as const }),
    }
  }
  const names = () =>
    readdirSync(dir())
      .filter((f) => f.endsWith('.ddkit') && KIT_NAME.test(f.slice(0, -6)))
      .map((f) => f.slice(0, -6))

  // The library's own files in a folder: its kits, .approved/ and its JSON files, not what else the human keeps
  // there.
  const ownIn = (d: string) =>
    existsSync(d)
      ? readdirSync(d).filter(
          (f) => f.endsWith('.ddkit') || ['.approved', 'kits.json', 'groups.json', 'automations.json'].includes(f),
        )
      : []
  const real = (p: string) => {
    try {
      return realpathSync(p)
    } catch {
      return resolve(p)
    }
  }

  return {
    notPending,
    // Another kits.dir (settings.setHost), before it is saved: the library's own files are copied there, the old
    // folder untouched. A copy goes through a staging dir in the target, then each item is renamed into place. The
    // end it returns: true once the setting is saved, the old copies removed; false, the new copies removed. A crash
    // leaves the old folder with the old setting, or both copies with the new one: never an empty library.
    move: (to: string): ((saved: boolean) => void) | undefined => {
      const from = o.dir()
      if (existsSync(from) && existsSync(to) && realpathSync(from) === realpathSync(to)) return
      if (ownIn(to).some((f) => f !== '.approved') || ownIn(join(to, '.approved')).length)
        throw new HostError('choose', `${to} holds a kit library already: empty it, or choose another folder`)
      const t = real(to)
      if (
        inside(join(real(from), '.approved'), t)
        || inside(t, real(dirname(o.marks))) // hostd's home: <home>/kits, the default, is under it
        || [o.vault, o.replaced].some((d) => inside(real(d), t) || inside(t, real(d)))
      )
        throw new HostError('choose', `${to} holds hostd's own files: choose another folder`)
      const own = ownIn(from)
      if (!own.length) return
      // its files are a hub's move's (groups.json alone, with no folders: made by a read)
      if (own.some((f) => f !== 'groups.json') || groupsHeld().holds) notPending()
      const made = !existsSync(to),
        stage = join(to, `.moving-${randomUUID()}`),
        placed: string[] = []
      const undo = () => {
        rmSync(stage, { recursive: true, force: true })
        for (const f of placed) rmSync(join(to, f), { recursive: true, force: true })
        if (made) rmSync(to, { recursive: true, force: true })
      }
      try {
        mkdirSync(stage, { recursive: true, mode: 0o700 })
        for (const f of own) cpSync(join(from, f), join(stage, f), { recursive: true, preserveTimestamps: true })
        for (const f of own) (renameSync(join(stage, f), join(to, f)), placed.push(f))
        rmSync(stage, { recursive: true })
      } catch (e) {
        undo()
        throw e
      }
      return (saved) => {
        if (!saved) return undo()
        for (const f of own)
          try {
            rmSync(join(from, f), { recursive: true })
          } catch (e) {
            console.error(`duckdock hostd: kits: ${join(from, f)} stays: ${(e as Error).message}`)
          }
      }
    },
    // A client lists the library on the kits' source alone, so a host without the folder is not one (kit-agent.ts).
    here: () => existsSync(o.dir()),
    kit: kitAt,
    // An agent's version (kit.agent_save): base null makes a kit, else it replaces that version. Held, never promoted.
    save: (files: KitFiles, name: string, base: string | null) => {
      notPending()
      const a = readAssign(),
        k = kitAt(name)
      if (base === null) {
        if (existsSync(file(name)) || existsSync(ready(name)) || a.groups[name] !== undefined)
          throw new Error(`a kit ${name} is there already: read it, and save with its version as base`)
      } else if (!k) throw new Error(`no kit ${name} in ${dir()}`)
      else if (k.version !== base) throw new HostError('stale', `${name} changed since you read it; read it again`)
      const bytes = encodeKit(files),
        kit = readKit(bytes) // the whole contract: its limits and letter case too
      if (kit.manifest.name !== name) throw new Error(`kit.toml names ${kit.manifest.name}, not ${name}`)
      const found = scanKit(kit.files, o.secrets())
      if (found.length)
        throw new Error(`what looks like a key is in the kit: ${found.slice(0, 5).join(', ')}; take it out`)
      hold(kit)
      writeAtomic(file(name), bytes)
      o.changed()
      return view(name, kitAt(name), readAssign())
    },
    list: () => {
      const a = readAssign()
      const all = new Set([...names(), ...Object.keys(a.groups)])
      const kits = [...all]
        .toSorted()
        .map((n) => [n, kitAt(n)] as const)
        .filter(([n, k]) => k || a.groups[n]) // a broken file on no host: not a kit of the library
        .map(([n, k]) => (tryPromote(n, a), view(n, k, a)))
      return {
        dir: dir(),
        kits,
        ...rules.stateOf(readMarks(), contents()),
      }
    },
    // A wiped vault reads as empty: kit-sync, half way through a pass, would take every entry off its hosts.
    notWiped: () => rules.notWiped(readMarks()),
    state: () => rules.stateOf(readMarks(), contents()),
    // from null: the copy given up, the library started again empty (kit-sync then takes its kits off the hosts);
    // its groups stay, with no folders.
    pending: (p: Params<'kit.pending'>) => {
      const was = readMarks(),
        now = rules.marked(was, p, contents())
      if (now === was) return {}
      if (p.from === null) {
        dropFolders() // first: a groups.json that does not read stops it before anything goes
        eraseVault()
        for (const n of names()) rmSync(file(n), { force: true })
        rmSync(join(dir(), '.approved'), { recursive: true, force: true })
        rmSync(autoFile(), { force: true })
        writeAssign({ groups: {} })
      }
      writeMarks(now)
      o.changed()
      return {}
    },
    export: (p: Params<'library.export'>) => {
      const move = rules.exported(readMarks(), p.self)
      const files: Record<string, string> = {}
      const at = (rel: string) => (files[rel] = readFileSync(join(dir(), rel)).toString('base64'))
      if (existsSync(join(dir(), 'kits.json'))) at('kits.json')
      if (existsSync(join(dir(), 'groups.json'))) at('groups.json')
      if (readAutos().length) at('automations.json') // an empty one would keep the library off an older hostd
      // what reads as a kit only: a broken file would fail every import of it
      for (const n of names()) if (kitAt(n)) at(`${n}.ddkit`)
      for (const n of names()) if (readyAt(n)) at(`.approved/${n}.ddkit`)
      const v = (rel: string) => (files[`vault/${rel}`] = readFileSync(join(o.vault, rel)).toString('base64'))
      for (const f of o.vaultFiles()) if (existsSync(join(o.vault, f))) v(f)
      return o.info(o.hold(Buffer.from(JSON.stringify({ move, files }))))
    },
    // Each file checked first (a kit by readKit, kits.json by its schema), then this library replaced by it whole.
    import: (p: Params<'library.import'>) => {
      let j: unknown
      try {
        j = JSON.parse(o.take(p.token).toString('utf8'))
      } catch {
        throw new Error('not a library snapshot')
      }
      const snap = parse(librarySnapshot, j, 'library')
      const was = readMarks(),
        now = rules.imported(was, snap.move, contents().holds)
      if (now === was) return {}
      const all = Object.entries(snap.files).map(([f, b]) => [f, Buffer.from(b, 'base64')] as const)
      const json = all.find(([f]) => f === 'kits.json')?.[1],
        groups = all.find(([f]) => f === 'groups.json')?.[1],
        autos = all.find(([f]) => f === 'automations.json')?.[1]
      const kitFiles = all.filter(([f]) => f.endsWith('.ddkit'))
      const vaultFiles = all.filter(([f]) => f.startsWith('vault/'))
      const vj = vaultFiles.find(([f]) => f === 'vault/vault.json')?.[1],
        vs = vaultFiles.find(([f]) => f === 'vault/secrets.json')?.[1]
      if (vj) parse(vaultJson, JSON.parse(vj.toString('utf8')), 'vault/vault.json') // a broken one: refused here
      if (vs) parse(vaultSecrets, JSON.parse(vs.toString('utf8')), 'vault/secrets.json')
      if (groups) parse(groupsJson, JSON.parse(groups.toString('utf8')), 'groups.json')
      const { automations } = autos
        ? parse(automationsJson, JSON.parse(autos.toString('utf8')), 'automations.json')
        : { automations: [] }
      const a: KitsJson = parse(kitsJson, json ? JSON.parse(json.toString('utf8')) : { groups: {} }, 'kits.json')
      for (const [f, b] of kitFiles) {
        const k = readKit(b),
          name = f.replace(/^\.approved\//, '').slice(0, -6)
        if (k.manifest.name !== name) throw new Error(`${f} holds another kit`)
        // a ready version is one that runs nothing or one the snapshot's approvals name
        if (f.startsWith('.approved/') && !ok(a, k)) throw new Error(`${f} runs what the library never approved`)
      }
      if (!groups) dropFolders() // a wiped library's own, which would sync again
      // an old copy of its own, or put here by hand since the wipe: kept, as vault.ts keeps a host's own file
      for (const n of names()) {
        const b = readFileSync(file(n))
        if (!kitFiles.some(([f, x]) => f === `${n}.ddkit` && x.equals(b)))
          writeAtomic(join(o.replaced, `${Date.now()}-${n}.ddkit`), b)
      }
      writeMarks({ ...was, wiped: true }) // a cut import may land again over its own half
      for (const n of names()) rmSync(file(n), { force: true })
      rmSync(join(dir(), '.approved'), { recursive: true, force: true })
      mkdirSync(join(dir(), '.approved'), { recursive: true, mode: 0o700 })
      for (const [f, b] of kitFiles) writeAtomic(join(dir(), f), b)
      rmSync(o.vault, { recursive: true, force: true })
      mkdirSync(join(o.vault, 'files'), { recursive: true, mode: 0o700 })
      for (const [f, b] of vaultFiles) writeAtomic(join(o.vault, f.slice('vault/'.length)), b)
      if (groups) writeAtomic(join(dir(), 'groups.json'), groups)
      if (automations.length || existsSync(autoFile())) writeAutos(automations)
      writeAssign(a)
      writeMarks(now) // last: a cut import leaves the pending mark
      o.changed()
      return {}
    },
    // The old source once its copy landed. The mark first: cut between, an empty vault is never exported.
    wipe: (p: Params<'library.wipe'>) => {
      const was = readMarks(),
        now = rules.wiped(was, p)
      if (now !== was) writeMarks(now)
      // again on a frozen one: a crash between the two left the values
      if (now.frozen) eraseVault()
      if (now !== was) o.changed()
      return {}
    },
    wiped: (p: Params<'library.wiped'>) => (writeMarks(rules.wipedOff(readMarks(), p)), {}),
    get: (p: Params<'kit.get'>) => {
      const cur = p.current || p.export
      const path = cur ? file(p.name) : ready(p.name)
      const k = cur ? kitAt(p.name) : readyAt(p.name)
      if (!k) throw new Error(cur ? `no kit ${p.name} in ${dir()}` : `${p.name} has no approved version yet`)
      const found = p.export ? scanKit(k.files, o.secrets()) : []
      if (found.length)
        throw new Error(`what looks like a key is in ${p.name}: ${found.slice(0, 5).join(', ')}; take it out first`)
      return o.info(o.hold(readFileSync(path)))
    },
    review: (p: Params<'kit.review'>): KitReview => {
      const k = kitAt(p.name)
      if (!k) throw new Error(`no kit ${p.name} in ${dir()}`)
      const r = readyAt(p.name)
      const shas = (x: Kit | null) => new Map([...(x?.files ?? [])].map(([f, d]) => [f, sha256(d.data)]))
      const was = shas(r),
        now = shas(k)
      return {
        name: p.name,
        from: r && execView(r),
        to: { ...execView(k), exec: key(readAssign(), k) },
        files: {
          added: [...now.keys()].filter((f) => !was.has(f)),
          removed: [...was.keys()].filter((f) => !now.has(f)),
          changed: [...now.keys()].filter((f) => was.has(f) && was.get(f) !== now.get(f)),
        },
      }
    },
    approve: (p: Params<'kit.approve'>) => {
      notPending()
      const k = kitAt(p.name)
      if (!k) throw new Error(`no kit ${p.name} in ${dir()}`)
      const a = readAssign()
      if (key(a, k) !== p.exec) throw new HostError('stale', `${p.name} changed since it was shown; look again`)
      if (k.exec) a.approved = { ...a.approved, [p.name]: [...new Set([...(a.approved?.[p.name] ?? []), k.exec])] }
      if (held(a, k)) a.held = { ...a.held, [p.name]: a.held![p.name]!.filter((v) => v !== k.version) }
      writeAssign(a)
      promote(p.name, a)
      o.changed()
      return view(p.name, k, a)
    },
    // from pack: a key in it refuses it; from import: it warns. as: under that name. dry: only what it would be.
    put: (p: Params<'kit.put'>) => {
      notPending()
      let bytes: Uint8Array = p.dry ? readFileSync(o.path(p.token)) : o.take(p.token)
      let kit = readKit(bytes)
      const b4 = readAssign(),
        agents = held(b4, kit) || !!b4.held?.[p.as ?? kit.manifest.name]?.length // from an agent's version, or a kit with one not approved
      if (p.as && p.as !== kit.manifest.name) kit = kitOf(renamed(kit.files, p.as))
      if (p.as && kit.manifest.name !== p.as) throw new Error(`kit.toml's name could not be changed to ${p.as}`)
      // as: beside the kit of the same name, never over another
      if (p.as && (kitAt(p.as) || readAssign().groups[p.as] !== undefined))
        throw new Error(`a kit ${p.as} is there already`)
      if (p.as) bytes = encodeKit(kit.files)
      const name = kit.manifest.name
      const found = scanKit(kit.files, o.secrets())
      if (found.length && p.from !== 'import')
        throw new Error(
          `what looks like a key is in the kit: ${found.slice(0, 5).join(', ')}; take it out and pack again`,
        )
      const was = readAssign().groups[name] !== undefined || kitAt(name) ? view(name, kitAt(name), readAssign()) : null
      if (p.dry)
        return {
          ...view(name, kit, readAssign()),
          version: kit.version,
          exec: kit.exec,
          ...(agents && readyAt(name)?.version !== kit.version && { approve: true as const }),
          ...(found.length && { warnings: found }),
          ...(was && { replaces: was }),
        }
      if (agents) hold(kit)
      writeAtomic(file(name), bytes)
      const a = readAssign()
      if (p.groups !== undefined) (setGroups(a, name, p.groups), writeAssign(a))
      promote(name, a)
      o.changed()
      return { ...view(name, kitAt(name), a), ...(found.length && { warnings: found }) }
    },
    show: (p: Params<'kit.show'>): KitShow => {
      const k = kitAt(p.name)
      if (!k) throw new Error(`no kit ${p.name} in ${dir()}`)
      return showKit(k)
    },
    file: (p: Params<'kit.file'>) => {
      const f = kitAt(p.name)?.files.get(p.path)
      if (!f) throw new Error(`no ${p.path} in kit ${p.name}`)
      return { data: Buffer.from(f.data).toString('base64') }
    },
    // A new version from the one the editor showed (base); a key in it refuses it, as a pack's.
    edit: (p: Params<'kit.edit'>) => {
      notPending()
      const k = kitAt(p.name)
      if (!k) throw new Error(`no kit ${p.name} in ${dir()}`)
      if (k.version !== p.base) throw new HostError('stale', `${p.name} changed since it was shown; look again`)
      // the captures' blobs read, taken only once the edit holds: a refused edit leaves them for the next try
      const merge = p.merge ?? []
      const kit = editKit(
        k,
        p,
        kitAt,
        merge.map((t) => readKit(readFileSync(o.path(t)))),
      )
      const found = scanKit(kit.files, o.secrets())
      if (found.length)
        throw new Error(`what looks like a key is in the kit: ${found.slice(0, 5).join(', ')}; take it out`)
      const was = readAssign()
      if ([k, ...(p.take ?? []).map((t) => kitAt(t.kit))].some((x) => held(was, x))) hold(kit)
      writeAtomic(file(p.name), encodeKit(kit.files))
      for (const t of merge) o.take(t)
      const a = readAssign()
      promote(p.name, a)
      o.changed()
      return view(p.name, kitAt(p.name), a)
    },
    assign: (p: Params<'kit.assign'>) => {
      notPending()
      if (!kitAt(p.name) && p.groups.length) throw new Error(`no kit ${p.name} in ${dir()}`)
      const a = readAssign()
      setGroups(a, p.name, p.groups)
      writeAssign(a)
      o.changed()
      return {}
    },
    // groups.json (protocol.ts group.*). put: no id makes one; delete: never main, its assignments gone with it.
    groups: readGroups,
    // The groups for the folder sync, or why this is not their center now (library-marks.ts centerIs). null: no groups
    // yet. The look makes no file.
    folderGroups: (elsewhere: boolean) => {
      const is = rules.centerIs(existsSync(o.marks) ? readMarks() : {}, elsewhere)
      return is === 'center' ? groupsNow() : is
    },
    putGroup: (p: Params<'group.put'>): { id: GroupId } => {
      notPending()
      const g = readGroups()
      if (p.id && !Object.hasOwn(g.groups, p.id)) throw new Error(`no group ${p.id}`)
      const id = p.id ?? asGroupId(randomUUID())
      writeGroups(putGroup(g, id, p))
      o.changed()
      return { id }
    },
    deleteGroup: (p: Params<'group.delete'>) => {
      notPending()
      const g = readGroups()
      if (p.id === g.main) throw new HostError('refused', 'the main group stays: a host with no group is in it')
      if (!Object.hasOwn(g.groups, p.id)) throw new Error(`no group ${p.id}`)
      const a = readAssign(),
        autos = readAutos() // before any write: one that does not read stops it whole
      for (const [n, gs] of Object.entries(a.groups))
        if (gs.includes(p.id))
          setGroups(
            a,
            n,
            gs.filter((x) => x !== p.id),
          )
      writeAssign(a)
      o.unassign(p.id)
      if (autos.length) writeAutos(offGroup(autos, p.id))
      delete g.groups[p.id]
      writeGroups(g)
      o.changed()
      return {}
    },
    automations: {
      list: () => (rules.notWiped(readMarks()), { automations: readAutos() }),
      put: ({ automation }: Params<'automation.put'>) => {
        notPending()
        writeAutos(putAutomation(readAutos(), automation))
        o.changed()
        return {}
      },
      toggle: ({ id, on }: Params<'automation.toggle'>) => {
        notPending()
        const all = readAutos()
        writeAutos(putAutomation(all, switched(mustAuto(all, id), on)))
        o.changed()
        return {}
      },
      delete: ({ id }: Params<'automation.delete'>) => {
        notPending()
        const all = readAutos()
        mustAuto(all, id)
        writeAutos(all.filter((x) => x.id !== id))
        o.changed()
        return {}
      },
    },
    remove: (p: Params<'kit.remove'>) => {
      notPending()
      const a = readAssign()
      delete a.groups[p.name]
      delete a.approved?.[p.name]
      delete a.held?.[p.name]
      writeAssign(a)
      rmSync(file(p.name), { force: true })
      rmSync(ready(p.name), { force: true })
      o.changed()
      return {}
    },
  }
}
