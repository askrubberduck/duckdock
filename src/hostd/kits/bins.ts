// A kit's [[tools.bin]]: a binary from a URL checked by sha256 into ~/.local/bin, and whose it is (kit_bins). One not
// written by its kit there is a conflict, left as it is.
import type { Database } from 'bun:sqlite'
import { randomBytes } from 'node:crypto'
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
  writeFileSync,
  writeSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

import { type Kit, sha256 } from '../../kits/kit.ts'
import { Duration } from '../../lib/time.ts'
import type { KitTool } from '../../protocol.ts'
import { binDir, sys } from '../host-ops.ts'
import { table } from '../schema.ts'
import type { KitSteps } from './steps.ts'

type Row = { kit: string; name: string; path: string; sha: string; dl: string }
type Bin = NonNullable<NonNullable<Kit['manifest']['tools']>['bin']>[number]

export function createKitBins(o: { home: string; raw: Database; steps: KitSteps }) {
  const { say, mark, pass, cut, alive } = o.steps
  table(
    o.raw,
    `
    CREATE TABLE IF NOT EXISTS kit_bins (
      kit TEXT NOT NULL,
      name TEXT NOT NULL,
      path TEXT NOT NULL,
      sha TEXT NOT NULL,
      dl TEXT NOT NULL,
      PRIMARY KEY (kit, name)
    )
  `,
  )
  const q = {
    all: o.raw.query<Row, [string]>('SELECT * FROM kit_bins WHERE kit = ?'),
    at: o.raw.query<Row, [string]>('SELECT * FROM kit_bins WHERE path = ?'),
    set: o.raw.query('INSERT OR REPLACE INTO kit_bins (kit, name, path, sha, dl) VALUES (?, ?, ?, ?, ?)'),
    del: o.raw.query('DELETE FROM kit_bins WHERE kit = ? AND name = ?'),
  }
  const binPlatform = () => `${process.platform}-${process.arch}`
  // A file's sha256, read again only when its stat changed: a status reads every kit binary.
  const shas = new Map<string, { key: string; sha: string }>()
  const diskSha = (path: string) => {
    let st
    try {
      st = lstatSync(path)
    } catch {
      return ''
    }
    if (!st.isFile()) return 'other'
    const key = `${st.mtimeMs}:${st.size}:${st.ino}`
    const hit = shas.get(path)
    if (hit?.key === key) return hit.sha
    const sha = sha256(readFileSync(path))
    shas.set(path, { key, sha })
    return sha
  }
  // A binary's place, and whether it is the kit's as the kit wants it; another kit's or a file not written by it there
  // is a conflict.
  function binState(kit: string, b: Bin) {
    const path = join(binDir(), b.name)
    const want = b.sha256[binPlatform()]
    const row = q.at.get(path)
    const disk = diskSha(path)
    if ((row && row.kit !== kit) || (disk && (!row || row.sha !== disk)))
      return { path, want, state: 'conflict' as const }
    return { path, want, state: disk && row?.dl === want ? ('ok' as const) : ('missing' as const) }
  }
  async function getBin(kit: string, b: Bin) {
    const { path, want } = binState(kit, b)
    if (!want) throw new Error(`${b.name}: no build for ${binPlatform()}`)
    const url = b.url.replaceAll('{os}', process.platform).replaceAll('{arch}', process.arch)
    say(kit, `fetch ${url}\n`)
    const r = await fetch(url, { signal: AbortSignal.timeout(5 * Duration.Minute) })
    if (!r.ok) throw new Error(`${b.name}: ${url} answered ${r.status}`)
    const dl = new Uint8Array(await r.arrayBuffer())
    if (sha256(dl) !== want) throw new Error(`${b.name}: the download's sha256 is not the kit's; nothing written`)
    let data = dl
    if (/\.(tar\.gz|tgz)$/.test(new URL(url).pathname)) {
      const tmp = join(o.home, 'tmp', `kitbin-${randomBytes(4).toString('hex')}`)
      writeFileSync(tmp, dl, { mode: 0o600 })
      try {
        const tar = sys('tar')
        if (!tar) throw new Error(`${b.name}: no tar here`)
        const p = Bun.spawn([tar, '-xzOf', tmp, '--', b.path ?? b.name], { stdout: 'pipe', stderr: 'ignore' })
        data = new Uint8Array(await new Response(p.stdout).arrayBuffer())
        if ((await p.exited) !== 0 || !data.length)
          throw new Error(`${b.name}: ${b.path ?? b.name} is no file in the archive`)
      } finally {
        rmSync(tmp, { force: true })
      }
    }
    mkdirSync(dirname(path), { recursive: true })
    const part = `${path}.ddkit-${randomBytes(4).toString('hex')}`
    const fd = openSync(part, 'wx', 0o755)
    try {
      writeSync(fd, data)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    chmodSync(part, 0o755)
    // A file put there while it downloaded is the human's: left.
    if (binState(kit, b).state !== 'missing') {
      rmSync(part, { force: true })
      throw new Error(`${b.name}: ${path} appeared meanwhile; left as it is`)
    }
    renameSync(part, path)
    q.set.run(kit, b.name, path, sha256(data), want)
  }

  function drop(r: Row) {
    try {
      if (sha256(readFileSync(r.path)) === r.sha) rmSync(r.path, { force: true })
    } catch {}
    q.del.run(r.kit, r.name)
  }
  return {
    state: (kit: string, b: Bin) => binState(kit, b).state,
    async install(name: string, b: Bin) {
      alive(name)
      const x = { kind: 'bin', name: b.name } satisfies Partial<KitTool>
      if (binState(name, b).state !== 'missing') return pass(name, x)
      mark(name, { ...x, state: 'running' })
      await getBin(name, b).then(
        () => mark(name, { ...x, state: 'ok' }),
        (e: Error) => (say(name, `${e.message}\n`), mark(name, { ...x, state: 'failed', why: cut(e.message) })),
      )
    },
    // A binary that left the kit (keep: those it has), unchanged since the kit wrote it: gone.
    sweep: (name: string, keep: readonly Bin[]) => {
      for (const r of q.all.all(name)) if (!keep.some((b) => b.name === r.name)) drop(r)
    },
  }
}
