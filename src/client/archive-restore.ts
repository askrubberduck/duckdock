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

export async function archiveRestore(dir: string, call: HostCall): Promise<{ skipped: string[] }> {
  await archiveCheck(dir, call)
  return withLock(join(dir, '.lock'), 60_000, `${dir}: a pull holds it`, () => stage(dir, call))
}

async function stage(dir: string, call: HostCall) {
  const stamp = String(Date.now()),
    skipped: string[] = []
  for (const rel of files(dir)) {
    const f = join(dir, rel),
      path = rel.startsWith('_root/') ? rel.slice('_root'.length) : rel
    const size = statSync(f).size
    const sha256 = createHash('sha256').update(readFileSync(f)).digest('hex')
    const fd = openSync(f, 'r')
    try {
      for (let at = 0; ; at += CHUNK) {
        const b = Buffer.alloc(Math.min(CHUNK, size - at))
        readSync(fd, b, 0, b.length, at)
        const last = at + b.length >= size
        const r = await call('archive.write', {
          stamp,
          path,
          offset: at,
          data: b.toString('base64'),
          ...(last && { sha256 }),
        })
        if (r.skipped) skipped.push(path)
        if (last || r.skipped) break
      }
    } finally {
      closeSync(fd)
    }
  }
  // The target stops as it answers: a reply lost with its connection is the restore under way, not a failure.
  await call('archive.restore', { stamp }).catch((e: unknown) => {
    if (!isKind(e, 'disconnected')) throw e
  })
  return { skipped }
}
