// A host's secrets: the stores (own and shared), ${secret:…} resolution, and what redaction takes from them.
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import type { z } from 'zod'

import { SECRET_NAME, vaultSecrets } from '../kit-schema.ts'
import { sha256 } from '../kit.ts'
import { HostError, type Params, type Result, SECRET_REF } from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { withLockSync } from './flock.ts'

// What redaction takes from a secrets.json that fails its read, for redaction's own rules (secretLines) to match:
// every whole JSON string in it, keys too, each decoded alone (its raw text when that fails); and, for a damaged tail
// no whole string covers, every fragment between JSON's marks and white space of 8 characters or more but for the
// schema's own words. It over-redacts only while the file is broken, which hostd says loudly.
const SCHEMA_WORDS = new Set(['value', 'updatedAt', 'from', 'vault', 'true', 'false', 'null'])
const strays = (text: string): string[] => {
  const whole = [...text.matchAll(/"((?:[^"\\]|\\.)*)"/gs)].map((m) => {
    try {
      return JSON.parse(m[0]) as string
    } catch {
      return m[1]!
    }
  })
  const bits = text.split(/[\s{}[\]",:\\]+/).filter((x) => x.length >= 8 && !SCHEMA_WORDS.has(x))
  return [...new Set([...whole, ...bits])]
}

// A secrets file, 0600: {NAME: {value, updatedAt}}. Values only ever leave through secretLayers' resolve(), and the vault's
// through vault.get. An older build's row from the vault (before 0.10.0) is no secret of it: the source sends it to the shared layer;
// its value is redacted while the file holds it. One store a file in a hostd; a write's whole read-modify-write holds
// its lock (serve's push writes the host's file too).
export function secretStore(home: string, file = 'secrets.json') {
  const path = join(home, file)
  type Data = z.infer<typeof vaultSecrets>
  const unreadable = () => new Error(`${path} is unreadable; fix its permissions`)
  // The file's text; null: not there.
  const textOf = (): string | null => {
    let mode: number
    try {
      mode = statSync(path).mode
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw unreadable()
    }
    if (mode & 0o077) {
      console.warn(`duckdock hostd: ${path} was readable by group/others; setting it to 0600`)
      chmodSync(path, 0o600)
    }
    try {
      return readFileSync(path, 'utf8')
    } catch {
      throw unreadable()
    }
  }
  const strict = (text: string | null): Data => {
    if (text === null) return {}
    let j: unknown
    try {
      j = JSON.parse(text)
    } catch {
      throw new Error(`${path} is not valid JSON; fix or remove it`) // never the parser's message: it quotes the content
    }
    try {
      return parse(vaultSecrets, j, path)
    } catch {
      throw new Error(`${path} is invalid: an entry fails the schema`) // never the schema's message: it quotes a key
    }
  }
  // An older build's vault rows (from: 'vault', before 0.10.0): never a value of this host's own.
  const held = (d: Data): Data => Object.fromEntries(Object.entries(d).filter(([, x]) => x.from !== 'vault'))
  const read = () => held(strict(textOf()))
  const write = (d: Data) => {
    const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`
    const fd = openSync(tmp, 'wx', 0o600) // created 0600, never wider
    try {
      try {
        writeFileSync(fd, JSON.stringify(d))
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(tmp, path)
    } catch (e) {
      rmSync(tmp, { force: true })
      throw e
    } // the secrets never left beside it
  }
  // fn's result written over the file it read, under the lock; undefined: nothing to write.
  const change = (fn: (d: Data) => Data | undefined) =>
    withLockSync(`${path}.lock`, 5000, `${path} is held by another write; try again`, () => {
      const d = fn(read())
      if (d) write(d)
    })
  // good: the last valid read's values, what resolve takes. failed: the file's read error since then; stray: what else
  // it holds (then every string in it), redacted beside good, under a marker. A failed read is tried again once a
  // second while the file's stat holds, at once when it moves. Both keep their objects till a read: redaction builds
  // its lines again only then (settings.ts).
  let at = '-',
    good: Record<string, string> = {},
    stray: [string, string][] = [],
    failed: string | undefined,
    failedAt = 0
  const marked = (v: string): [string, string] => ['?', v] // ${secret:?}: a marker that names no secret
  const load = () => {
    let key = ''
    try {
      const st = statSync(path) // ctime and mode: a chmod moves them alone
      key = `${st.mtimeMs}:${st.ctimeMs}:${st.size}:${st.ino}:${st.mode}`
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') key = 'unreadable'
    }
    if (key === at && (!failed || Date.now() - failedAt < 1000)) return
    at = key
    let text: string | null = null
    try {
      text = textOf()
      const d = strict(text)
      good = Object.fromEntries(Object.entries(held(d)).map(([n, x]) => [n, x.value]))
      stray = Object.values(d).flatMap((x) => (x.from === 'vault' /* before 0.10.0 */ ? [marked(x.value)] : []))
      failed = undefined
    } catch (e) {
      failed = (e as Error).message
      failedAt = Date.now()
      stray = text === null ? [] : strays(text).map(marked)
    }
  }
  // The values, or kind settings naming the file while it does not read: nothing resolves from a last good read.
  const current = () => {
    load()
    if (failed) throw new HostError('settings', failed)
    return good
  }
  const name = (n: unknown) => {
    if (typeof n !== 'string' || !SECRET_NAME.test(n)) throw new Error(`secret name must match ${SECRET_NAME.source}`)
    return n
  }
  return {
    set(p: Params<'secret.set'>) {
      const n = name(p.name)
      change((d) => ({ ...d, [n]: { value: p.value, updatedAt: Date.now() } }))
      return {}
    },
    delete(p: Params<'secret.delete'>) {
      const n = name(p.name)
      change(({ [n]: _, ...rest }) => rest)
      return {}
    },
    // All of it, in one write; null: that one as it is. The names that changed; none: nothing written.
    replace(values: Record<string, string | null>): string[] {
      let moved: string[] = []
      change((d) => {
        const next: Data = {}
        for (const [n, value] of Object.entries(values)) {
          const had = d[name(n)]
          if (value === null ? had : had?.value === value) next[n] = had!
          else if (value !== null) next[n] = { value, updatedAt: Date.now() }
        }
        moved = [...new Set([...Object.keys(d), ...Object.keys(next)])].filter((n) => d[n]?.value !== next[n]?.value)
        return moved.length ? next : undefined
      })
      return moved
    },
    // The file itself gone, whatever it holds. The names it held.
    wipe(): string[] {
      const had = Object.keys(this.values())
      withLockSync(`${path}.lock`, 5000, `${path} is held by another write; try again`, () =>
        rmSync(path, { force: true }),
      )
      return had
    },
    list: () => Object.entries(read()).map(([name, s]) => ({ name, updatedAt: s.updatedAt })),
    // Each secret's sha256, by name.
    hashes: () => Object.fromEntries(Object.entries(read()).map(([n, x]) => [n, sha256(x.value)])),
    // Every stored value by name, for redaction: an agent can read secrets.json (or any other chat's env) as well
    // as its own. Re-read when the file changes; the last good values while it does not read (error says why).
    values(): Record<string, string> {
      load()
      return good
    },
    // What the file holds beside values(): all of it while it does not read, an older build's vault rows (before 0.10.0). Redacted
    // under a marker.
    strays(): [string, string][] {
      load()
      return stray
    },
    // values() and strays() after one read, for redaction on each event. Both are the store's own objects till its
    // next read, so redaction keeps its lines while they hold: callers never mutate them.
    redaction(): [Record<string, string>, [string, string][]] {
      load()
      return [good, stray]
    },
    // The file's read error, naming the file; undefined: it reads, or is not there.
    error() {
      load()
      return failed
    },
    current,
    // One value, or kind settings while the file does not read: never a last good one in its place.
    value: (n: string): string | undefined => current()[n],
  }
}

// The shared secrets' file, beside the host's own secrets.json.
export const SHARED_SECRETS = 'secrets-shared.json'
// A host's secrets: its own over the shared ones its vault's source sends (vault.secrets). The own value of a name
// wins; redaction takes both. A file of either that does not read fails every resolve.
export function secretLayers(home: string) {
  const own = secretStore(home),
    shared = secretStore(home, SHARED_SECRETS)
  let at: [object, object] = [{}, {}],
    merged: Record<string, string> = {}
  // One object till a layer moves: settings' snapshots compare it.
  const values = () => {
    const now: [object, object] = [own.values(), shared.values()]
    if (now[0] !== at[0] || now[1] !== at[1]) ((at = now), (merged = { ...shared.values(), ...own.values() }))
    return merged
  }
  const current = () => ({ ...shared.current(), ...own.current() })
  return {
    set: own.set,
    // A shared one alone: its copy goes only while the source does not answer (sourceDown); it sends it again later.
    delete(p: Params<'secret.delete'>, sourceDown = false) {
      const has = (s: typeof own) => Object.hasOwn(s.values(), p.name)
      if (has(own) || !has(shared)) return own.delete(p)
      if (!sourceDown) throw new Error(`${p.name} is the vault's: delete it there`)
      return shared.delete(p)
    },
    share: shared.replace,
    unshare: () => shared.wipe(),
    hashes: shared.hashes,
    isOwn: (n: string) => Object.hasOwn(own.values(), n),
    list: (): Result<'secret.list'> => {
      const mine = own.list(),
        both = shared.values()
      return [
        ...mine.map((m) => (Object.hasOwn(both, m.name) ? { ...m, over: true as const } : m)),
        ...shared
          .list()
          .filter((s) => !mine.some((m) => m.name === s.name))
          .map((s) => ({ ...s, from: 'vault' as const })),
      ]
    },
    values,
    current,
    value: (n: string): string | undefined => current()[n],
    // Every value of either layer, for redaction and a key scan: never one name's alone.
    layers: () => [own.values(), shared.values()],
    strays: () => [...own.strays(), ...shared.strays()],
    // layers() and either's strays, each file read once: [own, shared, own's strays, shared's strays].
    redaction: () => {
      const [o, os] = own.redaction(),
        [sh, ss] = shared.redaction()
      return [o, sh, os, ss]
    },
    error: () => [own.error(), shared.error()].filter(Boolean).join('; ') || undefined,
    // Replaces ${secret:NAME}; a missing one is an error naming it, never the value. used: the
    // values substituted, by name, for redacting them from agent output. Kind settings while a file does not read.
    resolve(e: Record<string, string>, used: Record<string, string> = {}) {
      const d = current()
      return Object.fromEntries(
        Object.entries(e).map(([k, v]) => [
          k,
          v.replace(SECRET_REF, (_, n: string) => {
            if (!Object.hasOwn(d, n)) throw new Error(`missing secret ${n} (used by env ${k}); add it with secret.set`)
            return (used[n] = d[n]!)
          }),
        ]),
      )
    },
  }
}
