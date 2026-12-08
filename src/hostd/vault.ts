// The vault (protocol.ts vault.*): on the kits' source, secrets and files the human puts there for the host groups
// they name, in <home>/vault (0700): their values in a secretStore of its own, the files' data under files/, vault.json
// the entries; all 0600, not encrypted. On a host: its secrets are the host's shared layer (secrets.ts secretLayers);
// a file is written under $HOME and remembered (vault_files) by its sha256, so a drop removes only the vault's own.
// The file that the human keeps of their own (vault.keep) stays while it is the sha256 seen. Neither the vault nor its
// files go into the archive (hidden).
import type { Database } from 'bun:sqlite'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

import { SECRET_NAME, vaultFile, vaultJson } from '../kit-schema.ts'
import { sha256 } from '../kit.ts'
import {
  type GroupId,
  HostError,
  onGroup,
  type Params,
  type Result,
  reservedSecret,
  VAULT_FILE,
  type VaultEntry,
  type VaultHostState,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { userHome } from './proc.ts'
import { table } from './schema.ts'
import { type secretLayers, secretStore, SHARED_SECRETS } from './secrets.ts'

type Entry = Omit<VaultEntry, 'sha256' | 'size'>

export function createVault(o: {
  home: string // hostd's own home: no vault file goes in it
  raw: Database
  host: ReturnType<typeof secretLayers> // this host's secrets
  changed: () => void // the vault changed (kits {library: true}: kit-sync follows it)
  main: () => GroupId // the library's main group (kit-library.ts groups)
  notPending: () => void // throws while the library waits for its copy (kit-library.ts): the copy would undo a change
}) {
  const dir = join(o.home, 'vault')
  const ensure = () => (mkdirSync(join(dir, 'files'), { recursive: true, mode: 0o700 }), dir)
  const values = secretStore(ensure())
  const index = join(dir, 'vault.json')
  // None yet: no entry. A broken one fails every call: read as none, kit-sync would take every entry off every host.
  // An older build's entries (before 0.10.0) are written in groups once: all hosts as main's; a secret's host list as
  // main's too (it went to every host); a file's list kept (unassigned, left where it is), an empty one on none; a held
  // one on none.
  const read = (): Entry[] => {
    let text: string
    try {
      text = readFileSync(index, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw e
    }
    let j: unknown
    try {
      j = JSON.parse(text)
    } catch {
      throw new Error(`${index} is not valid JSON; fix or remove it`)
    }
    const es = parse(vaultJson, j, index).entries
    let old = false
    const now = es.map((e): Entry => {
      if (!('hosts' in e)) return e
      old = true
      const { hosts, ...rest } = e
      if (hosts === null) return { ...rest, groups: [] }
      if (hosts === 'all' || e.kind === 'secret') return { ...rest, groups: [o.main()] }
      return { ...rest, groups: [], ...(hosts.length && { kept: true as const }) }
    })
    if (old) write(now)
    return now
  }
  const atomic = (path: string, b: Uint8Array, mode = 0o600) => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`
    try {
      const fd = openSync(tmp, 'wx', mode)
      try {
        writeSync(fd, b)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      chmodSync(tmp, mode)
      renameSync(tmp, path)
    } catch (e) {
      rmSync(tmp, { force: true }) // no part left beside it
      throw e
    }
  }
  const write = (es: Entry[]) => atomic(index, Buffer.from(JSON.stringify({ entries: es }, null, 2) + '\n'))
  const fileOf = (id: string) => join(dir, 'files', id)
  const valueOf = (e: Entry): string => {
    if (e.kind === 'file') return readFileSync(fileOf(e.id)).toString('base64')
    const v = values.value(e.name)
    if (v === undefined) throw new HostError('absent', `${e.name} has no value in the vault; set it again`)
    return v
  }
  const view = (e: Entry): VaultEntry => {
    if (e.kind === 'secret') return { ...e, sha256: sha256(values.values()[e.name] ?? '') }
    const b = readFileSync(fileOf(e.id))
    return { ...e, sha256: sha256(b), size: b.length }
  }

  table(o.raw, 'CREATE TABLE IF NOT EXISTS vault_files (path TEXT PRIMARY KEY, sha TEXT NOT NULL)')
  table(o.raw, 'CREATE TABLE IF NOT EXISTS vault_keep (key TEXT PRIMARY KEY, sha TEXT NOT NULL)')
  const q = {
    file: o.raw.query<{ path: string; sha: string }, [string]>('SELECT * FROM vault_files WHERE path = ?'),
    files: o.raw.query<{ path: string; sha: string }, []>('SELECT * FROM vault_files'),
    setFile: o.raw.query('INSERT OR REPLACE INTO vault_files (path, sha) VALUES (?, ?)'),
    delFile: o.raw.query('DELETE FROM vault_files WHERE path = ?'),
    kept: o.raw.query<{ sha: string }, [string]>('SELECT sha FROM vault_keep WHERE key = ?'),
    keep: o.raw.query('INSERT OR REPLACE INTO vault_keep (key, sha) VALUES (?, ?)'),
  }

  const idOf = (st: { dev: number | bigint; ino: number | bigint }) => `${st.dev}:${st.ino}`
  const homeId = () => {
    try {
      return idOf(statSync(o.home))
    } catch {
      return null
    }
  }
  // A ~/ path's form: under ~/, no . or .. segment.
  function form(p: string) {
    vaultFile(p)
    return join(userHome(), p.slice(2))
  }
  // A ~/ path on this host, its parents checked: no link and nothing but dirs between $HOME and it, and none of them
  // hostd's own home (by its device and inode: a letter case or a second name for it is the same folder).
  function place(p: string) {
    const abs = form(p)
    const home = homeId()
    let at = userHome()
    for (const part of relative(userHome(), abs).split(sep).filter(Boolean)) {
      at = join(at, part)
      let st
      try {
        st = lstatSync(at)
      } catch {
        break // the rest is made
      }
      if (home && idOf(st) === home) throw new Error(`${p}: duckdock's own home takes no vault file`)
      if (at !== abs && (st.isSymbolicLink() || !st.isDirectory()))
        throw new Error(`${p}: ${at} is a link or no folder: refused`)
    }
    return abs
  }
  const diskSha = (abs: string) => {
    try {
      const st = lstatSync(abs)
      return st.isFile() ? sha256(readFileSync(abs)) : 'other'
    } catch {
      return ''
    }
  }
  const modeOf = (abs: string) => {
    try {
      return lstatSync(abs).mode & 0o777
    } catch {
      return undefined
    }
  }
  const keptOf = (key: string, now: string) => !!now && q.kept.get(key)?.sha === now

  // A cut write's leftovers (secretStore's write).
  const tmps = () =>
    readdirSync(o.home)
      .filter((f) => /^secrets(-shared)?\.json\..*\.tmp$/.test(f))
      .map((f) => join(o.home, f))

  return {
    // What the archive leaves out, by device and inode (a second name for one is the same file): the secrets, the
    // vault's folder (and so all in it), what it replaced, the hub's key, and every file the vault put on this host. Built once per walk.
    hidden: () => {
      const ids = new Set<string>()
      for (const f of [
        ...['secrets.json', SHARED_SECRETS].flatMap((f) => [join(o.home, f), join(o.home, `${f}.lock`)]),
        join(o.home, 'replaced'),
        join(o.home, 'hub'),
        ...tmps(),
        dir,
        ...q.files.all().map((r) => r.path),
      ])
        try {
          ids.add(idOf(statSync(f)))
        } catch {} // not there
      return (st: { dev: number | bigint; ino: number | bigint }) => ids.has(idOf(st))
    },
    // The vault's values, for redaction on its own host.
    values: () => values.values(),
    // Its secrets.json's strings while that does not read (secretStore's strays): redacted as the host's.
    strays: () => values.strays(),
    // Both, its file read once (secretStore's redaction).
    redaction: () => values.redaction(),
    // Its files' lines too (a token in a .netrc), for a kit's key scan: each line of 8 characters or more.
    fileLines: () =>
      read().flatMap((e) =>
        e.kind === 'file'
          ? readFileSync(fileOf(e.id), 'utf8')
              .split('\n')
              .map((l) => l.trim())
              .filter((l) => l.length >= 8)
          : [],
      ),

    list: (): Result<'vault.list'> => ({ entries: read().map(view) }),
    set(p: Params<'vault.set'>): VaultEntry {
      o.notPending()
      const es = read()
      let e = es.find((x) => x.kind === p.kind && x.name === p.name)
      if (p.kind === 'secret') {
        if (!SECRET_NAME.test(p.name)) throw new Error(`secret name must match ${SECRET_NAME.source}`)
        if (reservedSecret(p.name)) throw new Error(`${p.name} is duckdock's own name: not for the vault`)
      } else form(p.name) // its form; the source's own disk is not where it goes
      if (!e && p.value === undefined) throw new Error(`${p.name}: a new entry needs its value`)
      // a new secret: main's hosts; a new file: none
      if (!e)
        es.push(
          (e = {
            id: randomUUID(),
            kind: p.kind,
            name: p.name,
            groups: p.kind === 'secret' ? [o.main()] : [],
            at: Date.now(),
          }),
        )
      if (p.kind === 'file') e.mode = p.mode ?? e.mode ?? 0o600
      // the human's assignment takes kept off
      if (p.groups !== undefined) {
        e.groups = p.groups
        delete e.kept
      }
      if (p.value !== undefined) {
        if (p.kind === 'secret') values.set({ name: p.name, value: p.value })
        else {
          const b = Buffer.from(p.value, 'base64')
          if (b.length > VAULT_FILE) throw new Error(`${p.name}: a vault file is at most ${VAULT_FILE >> 20} MB`)
          atomic(fileOf(e.id), b)
        }
        e.at = Date.now()
      }
      write(es)
      o.changed()
      return view(e)
    },
    delete(p: Params<'vault.delete'>) {
      o.notPending()
      const es = read(),
        e = es.find((x) => x.id === p.id)
      if (!e) throw new Error(`no vault entry ${p.id}`)
      if (e.kind === 'secret') values.delete({ name: e.name })
      else rmSync(fileOf(e.id), { force: true })
      write(es.filter((x) => x !== e))
      o.changed()
      return {}
    },
    get(p: Params<'vault.get'>) {
      const e = read().find((x) => x.id === p.id)
      if (!e) throw new Error(`no vault entry ${p.id}`)
      return { value: valueOf(e) }
    },
    // vault.take's put: a file entry for host, of group.
    fileFor(p: Params<'vault.take'>, group: GroupId): Params<'vault.put'> {
      o.notPending()
      const e = read().find((x) => x.id === p.id)
      if (!e || e.kind !== 'file' || !onGroup(e.groups, group)) throw new Error(`no vault file ${p.id} for ${p.host}`)
      return { path: e.name, mode: e.mode ?? 0o600, data: valueOf(e), over: p.seen }
    },

    put(p: Params<'vault.put'>) {
      const abs = place(p.path)
      const b = Buffer.from(p.data, 'base64')
      if (b.length > VAULT_FILE) throw new Error(`${p.path}: a vault file is at most ${VAULT_FILE >> 20} MB`)
      const now = diskSha(abs),
        ours = q.file.get(abs)?.sha
      if (now === 'other') throw new Error(`${p.path} is no file here: left as it is`)
      // over: what the caller saw there; the host's own is replaced only by its Replace, by that sha256
      if (now && now !== (p.over ?? ours))
        throw new Error(`${p.path} is this host's own, or changed since it was shown`)
      // the host's own it replaces: a copy in duckdock's home (0600), never lost
      if (now && now !== ours) {
        const copy = join(o.home, 'replaced', `${Date.now()}-${p.path.slice(2).replaceAll('/', '_')}`)
        atomic(copy, readFileSync(abs))
      }
      atomic(abs, b, p.mode)
      q.setFile.run(abs, sha256(b))
      return {}
    },
    drop(p: Params<'vault.drop'>) {
      const abs = place(p.path),
        ours = q.file.get(abs)?.sha
      if (ours && ours === p.sha256 && diskSha(abs) === ours) rmSync(abs, { force: true })
      q.delFile.run(abs) // changed by hand: the human's now
      return {}
    },
    state(p: Params<'vault.state'>): VaultHostState {
      const hs = o.host.hashes()
      return {
        // the shared layer's: no hash of the host's own leaves it
        secrets: Object.fromEntries(
          p.secrets.map((n) => [n, { sha256: hs[n] ?? '', ...(o.host.isOwn(n) && { own: true as const }) }]),
        ),
        // a path refused here (a link on its way) is 'other': the rest still answer
        files: Object.fromEntries(
          p.files.map((f) => {
            let abs: string
            try {
              abs = place(f)
            } catch {
              return [f, { sha256: 'other' }]
            }
            const now = diskSha(abs),
              ours = q.file.get(abs)?.sha,
              mode = modeOf(abs)
            return [
              f,
              {
                sha256: now,
                ...(ours && { ours }),
                ...(mode !== undefined && { mode }),
                ...(keptOf(`file:${f}`, now) && { kept: true as const }),
              },
            ]
          }),
        ),
        owned: {
          secrets: Object.keys(hs),
          files: q.files
            .all()
            .filter((r) => r.path.startsWith(userHome() + sep))
            .map((r) => `~/${relative(userHome(), r.path)}`),
        },
      }
    },
    // A group deleted (kit-library.ts deleteGroup): its entries go off it.
    unassign(group: GroupId) {
      const es = read()
      if (!es.some((e) => e.groups.includes(group))) return
      write(es.map((e) => ({ ...e, groups: e.groups.filter((g) => g !== group) })))
    },
    keep(p: Params<'vault.keep'>) {
      const now = diskSha(place(p.name))
      if (now !== p.seen) throw new Error(`${p.name} changed since it was shown; look again`)
      q.keep.run(`file:${p.name}`, now)
      return {}
    },
    // The vault's files for a library snapshot (kit-library.ts export, import), by their path under <home>/vault:
    // its entries' own only (no part file a cut write left).
    dir,
    snapshot: () => [
      'secrets.json',
      'vault.json',
      ...read().flatMap((e) => (e.kind === 'file' ? [`files/${e.id}`] : [])),
    ],
  }
}
