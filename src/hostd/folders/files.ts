// The human settles a file that a folder sync cannot: a look at this machine's version, and its way out of the folder.
// The sync then brings the other version. A version is named by its hash, so one that changed since it was shown stays.
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, type FileHandle, lstat, mkdir, open, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { HostError, type Params, type Result } from '../../protocol.ts'

const MAX_TEXT = 256 * 1024

// The file's own path under root, with no link on the way: one could lead out of the folder.
async function pathIn(root: string, file: string) {
  let at = root
  for (const x of ['', ...file.split('/').slice(0, -1)]) {
    at = join(at, x)
    if (!(await lstat(at).catch(() => null))?.isDirectory())
      throw new HostError('absent', `${file} is not in the folder on this machine`)
  }
  return join(root, file)
}
async function shaOf(f: FileHandle) {
  const h = createHash('sha1') // Mutagen's, as FolderSync has it
  for await (const b of f.createReadStream({ start: 0, autoClose: false })) h.update(b as Uint8Array)
  return h.digest('hex')
}
async function withVersion<T>(
  path: string,
  { file, sha }: { file: string; sha: string },
  f: (h: FileHandle) => Promise<T>,
) {
  const h = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => {
    throw new HostError('absent', `${file} is not in the folder on this machine`)
  })
  try {
    if (!(await h.stat()).isFile()) throw new HostError('refused', `${file} is not a file`)
    if ((await shaOf(h)) !== sha) throw new HostError('stale', `${file} changed on this machine: look at it again`)
    return await f(h)
  } finally {
    await h.close()
  }
}

// root: the real place of an open folder on this machine, or why it has none.
export function createFolderFiles(o: {
  home: string
  root: (x: { group: Params<'folders.file'>['group']; folder: string }) => Promise<string>
  redact: (s: string) => string
}) {
  return {
    'folders.file': async (p: Params<'folders.file'>): Promise<Result<'folders.file'>> =>
      withVersion(await pathIn(await o.root(p), p.file), p, async (h) => {
        const { size, mtimeMs } = await h.stat(),
          facts = { size, at: Math.round(mtimeMs) }
        if (size > MAX_TEXT) return facts
        const b = Buffer.alloc(size),
          { bytesRead } = await h.read(b, 0, size, 0),
          data = b.subarray(0, bytesRead)
        return data.includes(0) ? facts : { ...facts, text: o.redact(data.toString('utf8')) }
      }),
    'folders.aside': async (p: Params<'folders.aside'>): Promise<Result<'folders.aside'>> => {
      const from = await pathIn(await o.root(p), p.file),
        dir = join(o.home, 'folder-aside', `${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`),
        to = join(dir, basename(p.file))
      await withVersion(from, p, async () => {
        await mkdir(dir, { recursive: true, mode: 0o700 })
        try {
          await rename(from, to)
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
          // the folder is on another disk: the original goes only once its copy is whole
          await copyFile(from, to, constants.COPYFILE_EXCL)
          await withVersion(to, p, () => withVersion(from, p, () => rm(from)))
        }
      })
      return { path: to }
    },
  }
}
