// Files sent with a message: checked, then written to <dir>/.duckdock/attachments/<session>/<sha8>-<name> until the
// chat goes. In the worktree so the agent reads them without asking; the directory's own .gitignore keeps git out.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import { type FileInput, type FileRef, fileNameOk, MAX_FILE_BYTES, MAX_FILES, MAX_SEND_BYTES } from '../protocol.ts'
import { B64 } from './images.ts'

export const ATTACHMENTS = '.duckdock/attachments'
const mb = (n: number) => `${n >> 20} MB`

// Decoded and checked, before anything is stored; throws naming the first bad one (1-based). imageBytes: the
// message's images, counted against MAX_SEND_BYTES with the files.
export function checkFiles(v: FileInput[] | undefined, imageBytes = 0): { name: string; buf: Buffer }[] {
  if (v === undefined) return []
  if (v.length > MAX_FILES) throw new Error(`at most ${MAX_FILES} files per message, got ${v.length}`)
  let total = imageBytes
  return v.map((x, i) => {
    const n = i + 1
    if (x.data.length % 4 || !B64.test(x.data)) throw new Error(`file ${n}: data must be base64`)
    if ((x.data.length / 4) * 3 > MAX_FILE_BYTES + 2) throw new Error(`file ${n} is over ${mb(MAX_FILE_BYTES)}`)
    const buf = Buffer.from(x.data, 'base64')
    if (buf.length > MAX_FILE_BYTES) throw new Error(`file ${n} is over ${mb(MAX_FILE_BYTES)}`)
    if ((total += buf.length) > MAX_SEND_BYTES)
      throw new Error(`a message's images and files are over ${mb(MAX_SEND_BYTES)}`)
    return { name: x.name, buf }
  })
}

// The canonical copy is hostd's own (<home>/files/<session>/<id>): session.file reads only that, so whatever the
// agent does to the worktree copy (edits it, puts a symlink there) never comes back through a download or a retry.
export function createFiles(home: string) {
  const own = (session: string) => join(home, 'files', session)
  return {
    // Writes each (same bytes and name: same file); refs for the user event, paths relative to dir for the agent.
    // Throws when a directory on the way into the worktree is a symlink or no directory (repo content may plant one).
    store(dir: string, session: string, xs: { name: string; buf: Buffer }[]): { refs: FileRef[]; paths: string[] } {
      if (!xs.length) return { refs: [], paths: [] }
      mkdirSync(own(session), { recursive: true, mode: 0o700 })
      let at = dir
      for (const part of [...ATTACHMENTS.split('/'), session]) {
        at = join(at, part)
        const st = lstatSync(at, { throwIfNoEntry: false })
        if (!st) mkdirSync(at, { mode: 0o700 })
        else if (!st.isDirectory()) throw new Error(`${relative(dir, at)} in the workspace is not a directory`)
      }
      const root = join(dir, ATTACHMENTS)
      if (!lstatSync(join(root, '.gitignore'), { throwIfNoEntry: false }))
        writeFileSync(join(root, '.gitignore'), '*\n', { flag: 'wx' })
      const refs: FileRef[] = [],
        paths: string[] = []
      for (const { name, buf } of xs) {
        const id = `${createHash('sha256').update(buf).digest('hex').slice(0, 8)}-${name}`
        writeFileSync(join(own(session), id), buf, { mode: 0o600 })
        const path = join(at, id)
        rmSync(path, { force: true }) // a fresh copy; wx creates it, never through a link put there meanwhile
        writeFileSync(path, buf, { mode: 0o600, flag: 'wx' })
        refs.push({ id, name, bytes: buf.length })
        paths.push(`${ATTACHMENTS}/${session}/${id}`)
      }
      return { refs, paths }
    },
    // id is checked here: only a <sha8>-<name> file directly under the session's own directory is ever read.
    read(session: string, id: string): { name: string; data: string } {
      const m = /^[0-9a-f]{8}-([\s\S]+)$/.exec(id)
      if (!m || !fileNameOk(m[1]!)) throw new Error('bad file id')
      const path = join(own(session), id)
      if (!existsSync(path)) throw new Error(`no file ${id} in session ${session}`)
      return { name: m[1]!, data: readFileSync(path).toString('base64') }
    },
    // The worktree copy goes only when it is a real directory (no link followed out of the worktree).
    drop(dir: string, session: string) {
      rmSync(own(session), { recursive: true, force: true })
      let at = dir
      for (const part of ATTACHMENTS.split('/'))
        if (!lstatSync((at = join(at, part)), { throwIfNoEntry: false })?.isDirectory()) return
      rmSync(join(at, session), { recursive: true, force: true })
    },
  }
}

// What the agent's text ends with.
export const filesText = (paths: string[]) =>
  paths.length ? `Attached files (in the workspace):\n${paths.map((p) => `- ${p}`).join('\n')}` : ''
