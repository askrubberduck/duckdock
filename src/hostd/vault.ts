// The vault (protocol.ts vault.*): on the kits' source, secrets and files the human puts there for the hosts they
// name, in <home>/vault (0700): their values in a secretStore of its own, the files' data under files/, vault.json
// the entries; all 0600, not encrypted. On a host: a secret is the host's secret marked from vault (settings.ts
// secretStore); a file is written under $HOME and remembered (vault_files) by its sha256, so a drop removes only the
// vault's own. What the human keeps of their own (vault.keep) stays while it is the sha256 seen. Neither the vault
// nor its files go into the archive (hidden).
import type { Database } from 'bun:sqlite'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'

import {
  type Params,
  type Result,
  TRACKER_SECRETS,
  VAULT_FILE,
  type VaultEntry,
  type VaultHostState,
} from '../protocol.ts'
import { table } from './schema.ts'
import { SECRET_NAME, secretStore } from './settings.ts'

type Entry = Omit<VaultEntry, 'sha256' | 'size'>
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex')
const VAULT_PATH = /^~\/[^/]/

export function createVault(o: {
  home: string // hostd's own home: no vault file goes in it
  raw: Database
  host: ReturnType<typeof secretStore> // this host's secrets
  changed: () => void // the vault changed (kits {library: true}: kit-sync follows it)
  notPending: () => void // throws while the library waits for its copy (kit-library.ts): the copy would undo a change
}) {
  const dir = join(o.home, 'vault')
  const ensure = () => (mkdirSync(join(dir, 'files'), { recursive: true, mode: 0o700 }), dir)
  const values = secretStore(ensure())
  const index = join(dir, 'vault.json')
  const read = (): Entry[] => {
    try {
      return (JSON.parse(readFileSync(index, 'utf8')) as { entries: Entry[] }).entries
    } catch {
      return [] // none yet
    }
  }
  const atomic = (path: string, b: Uint8Array, mode = 0o600) => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`
    const fd = openSync(tmp, 'wx', mode)
    try {
      writeSync(fd, b)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    chmodSync(tmp, mode)
    renameSync(tmp, path)
  }
  const write = (es: Entry[]) => atomic(index, Buffer.from(JSON.stringify({ entries: es }, null, 2) + '\n'))
  const fileOf = (id: string) => join(dir, 'files', id)
  const valueOf = (e: Entry): string =>
    e.kind === 'secret' ? (values.values()[e.name] ?? '') : readFileSync(fileOf(e.id)).toString('base64')
  const view = (e: Entry): VaultEntry => {
    if (e.kind === 'secret') return { ...e, sha256: sha(values.values()[e.name] ?? '') }
    const b = readFileSync(fileOf(e.id))
    return { ...e, sha256: sha(b), size: b.length }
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

  const user = () => process.env.HOME || homedir()
  // A ~/ path on this host, its parents checked: no link and nothing but dirs between $HOME and it, not in hostd's home.
  function place(p: string) {
    if (!VAULT_PATH.test(p) || p.split('/').some((x) => x === '..' || x === '.' || !x))
      throw new Error(`${p}: a vault file is a path under ~/`)
    const abs = join(user(), p.slice(2))
    if (abs === o.home || abs.startsWith(o.home + sep)) throw new Error(`${p}: duckdock's own home takes no vault file`)
    let at = user()
    for (const part of relative(user(), dirname(abs)).split(sep).filter(Boolean)) {
      at = join(at, part)
      let st
      try {
        st = lstatSync(at)
      } catch {
        break // the rest is made
      }
      if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${p}: ${at} is a link or no folder: refused`)
    }
    return abs
  }
  const diskSha = (abs: string) => {
    try {
      const st = lstatSync(abs)
      return st.isFile() ? sha(readFileSync(abs)) : 'other'
    } catch {
      return ''
    }
  }
  const keptOf = (key: string, now: string) => !!now && q.kept.get(key)?.sha === now

  return {
    // What the archive leaves out: the secrets, the vault, and every file the vault put on this host.
    hidden: (abs: string) =>
      abs === join(o.home, 'secrets.json') || abs === dir || abs.startsWith(dir + sep) || !!q.file.get(abs),
    // The vault's values, for redaction on its own host.
    values: () => values.values(),

    list: (): Result<'vault.list'> => ({ entries: read().map(view) }),
    set(p: Params<'vault.set'>): VaultEntry {
      o.notPending()
      const es = read()
      let e = es.find((x) => x.kind === p.kind && x.name === p.name)
      if (p.kind === 'secret') {
        if (!SECRET_NAME.test(p.name)) throw new Error(`secret name must match ${SECRET_NAME.source}`)
        if ((Object.values(TRACKER_SECRETS) as string[]).includes(p.name))
          throw new Error(`${p.name} is a tracker's: set it on the Account page`)
      } else place(p.name) // its form; the source's own disk is not where it goes
      if (!e && p.value === undefined) throw new Error(`${p.name}: a new entry needs its value`)
      if (!e) es.push((e = { id: randomUUID(), kind: p.kind, name: p.name, hosts: null, at: Date.now() }))
      if (p.kind === 'file') e.mode = p.mode ?? e.mode ?? 0o600
      if (p.hosts !== undefined) e.hosts = p.hosts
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

    put(p: Params<'vault.put'>) {
      const abs = place(p.path)
      const b = Buffer.from(p.data, 'base64')
      if (b.length > VAULT_FILE) throw new Error(`${p.path}: a vault file is at most ${VAULT_FILE >> 20} MB`)
      const now = diskSha(abs),
        ours = q.file.get(abs)?.sha
      if (now === 'other') throw new Error(`${p.path} is no file here: left as it is`)
      if (now && now !== ours && !p.replace) throw new Error(`${p.path} is this host's own; refused unless replaced`)
      atomic(abs, b, p.mode)
      q.setFile.run(abs, sha(b))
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
      const hs = o.host.hashes(p.secrets)
      return {
        secrets: Object.fromEntries(
          Object.entries(hs).map(([n, x]) => [
            n,
            { ...x, ...(keptOf(`secret:${n}`, x.sha256) && { kept: true as const }) },
          ]),
        ),
        files: Object.fromEntries(
          p.files.map((f) => {
            const abs = place(f),
              now = diskSha(abs),
              ours = q.file.get(abs)?.sha
            return [f, { sha256: now, ...(ours && { ours }), ...(keptOf(`file:${f}`, now) && { kept: true as const }) }]
          }),
        ),
        owned: {
          secrets: o.host.fromVault(),
          files: q.files
            .all()
            .filter((r) => r.path.startsWith(user() + sep))
            .map((r) => `~/${relative(user(), r.path)}`),
        },
      }
    },
    keep(p: Params<'vault.keep'>) {
      const now = p.kind === 'secret' ? (o.host.hashes([p.name])[p.name]?.sha256 ?? '') : diskSha(place(p.name))
      if (now !== p.seen) throw new Error(`${p.name} changed since it was shown; look again`)
      q.keep.run(`${p.kind}:${p.name}`, now)
      return {}
    },
    // The vault's files for a library snapshot (kit-library.ts export, import), by their path under <home>/vault.
    dir,
  }
}
export type Vault = ReturnType<typeof createVault>
