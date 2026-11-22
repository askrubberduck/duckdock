// A host's archive (src/archive.ts's dir) restored onto another host (protocol.ts archive.write, archive.restore): the
// same $HOME only (transcripts and state.db hold absolute paths; claude keys a project's folder by its cwd). Every file
// but the archive's own (archive.json, .lock, a dated copy, a .part) staged there, under the archive's lock (no pull
// grows a file meanwhile); then archive.restore makes the target take them at its restart. One the target skips (an
// extra path) is left out, named in the answer.
import { createHash } from 'node:crypto'
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

import type { HostCall } from '../archive.ts'
import { withLock } from '../hostd/flock.ts'
import { type ArchiveMeta, isKind } from '../protocol.ts'

const CHUNK = 1 << 20
const CONFIRM_MS = 180_000 // the target's restart: its hostd stops, the client's connect starts it again
const OWN = /(\.\d{4}-\d\d-\d\d|\.part)$/

function files(dir: string, root = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const f = join(dir, e.name)
    if (e.isDirectory()) return files(f, root)
    if (!e.isFile() || OWN.test(e.name) || (dir === root && (e.name === 'archive.json' || e.name === '.lock')))
      return []
    return [relative(root, f)]
  })
}

// The archive's home, refused unless it is the target's.
export async function archiveCheck(dir: string, call: HostCall) {
  const meta = JSON.parse(readFileSync(join(dir, 'archive.json'), 'utf8')) as ArchiveMeta
  const { home } = await call('host.info', {})
  if (meta.home !== home)
    throw new Error(`the archive's home is ${meta.home}, the target's ${home}: its paths would not resolve there`)
  return meta
}

export async function archiveRestore(
  dir: string,
  call: HostCall,
  confirmMs = CONFIRM_MS,
): Promise<{ skipped: string[] }> {
  const { roots } = await archiveCheck(dir, call)
  return withLock(join(dir, '.lock'), 60_000, `${dir}: a pull holds it`, () => stage(dir, call, confirmMs, roots))
}

async function stage(dir: string, call: HostCall, confirmMs: number, roots?: string[]) {
  const stamp = String(Date.now()),
    skipped: string[] = []
  for (const rel of files(dir)) {
    const f = join(dir, rel),
      path = rel.startsWith('_root/') ? rel.slice('_root'.length) : rel
    const size = statSync(f).size
    const hash = createHash('sha256') // by chunk: a file of gigabytes is never in memory whole
    const fd = openSync(f, 'r')
    try {
      for (let at = 0; ; at += CHUNK) {
        const b = Buffer.alloc(Math.min(CHUNK, size - at))
        readSync(fd, b, 0, b.length, at)
        hash.update(b)
        const last = at + b.length >= size
        const r = await call('archive.write', {
          stamp,
          path,
          offset: at,
          data: b.toString('base64'),
          ...(last && { sha256: hash.digest('hex') }),
          ...(roots?.length && { roots }),
        })
        if (r.skipped) skipped.push(path)
        if (last || r.skipped) break
      }
    } finally {
      closeSync(fd)
    }
  }
  // The target stops as it answers, so its reply may be lost with the connection. Done only once the restarted target
  // says it took this stamp: a request lost before it arrived leaves a stage the next start drops.
  await call('archive.restore', { stamp }).catch((e: unknown) => {
    if (!isKind(e, 'disconnected')) throw e
  })
  await taken(call, stamp, confirmMs)
  return { skipped }
}

// Asks host.info till it names stamp as the restore its start took, through the restart's disconnects.
async function taken(call: HostCall, stamp: string, ms: number) {
  let why = 'it did not answer'
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(1000)) {
    const r = await call('host.info', {}).then(
      (i) => i.restored,
      (e: unknown) => void (why = (e as Error)?.message ?? String(e)),
    )
    if (r === stamp) return
    if (r !== undefined) why = `it took restore ${r}`
  }
  throw new Error(`the target did not confirm the restore: ${why}`)
}
