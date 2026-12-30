// Files sent with a message: checked, then written to <dir>/.duckdock/attachments/<session>/<sha8>-<name> until the
// chat goes. In the worktree so the agent reads them without asking; the directory's own .gitignore keeps git out.
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import { sha256 } from '../../kits/kit.ts'
import { bytesOf, type TakeBlob } from '../../node/images.ts'
import { type FileInput, type FileRef, fileNameOk, MAX_FILE_BYTES } from '../../protocol.ts'

const ATTACHMENTS = '.duckdock/attachments'
const HISTORY = 'history.md' // no attachment's name: theirs start with a hash
// Decoded and checked, before anything is stored; throws naming the first bad one (1-based).
export const checkFiles = (v: FileInput[] | undefined, take: TakeBlob): { name: string; buf: Buffer; n?: number }[] =>
  (v ?? []).map((x, i) => ({
    name: x.name,
    buf: bytesOf(x, `file ${i + 1}`, MAX_FILE_BYTES, take),
    ...(x.n && { n: x.n }),
  }))

// The canonical copy is hostd's own (<home>/files/<session>/<id>): session.file reads only that, so whatever the
// agent does to the worktree copy (edits it, puts a symlink there) never comes back through a download or a retry.
export function createFiles(home: string) {
  const own = (session: string) => join(home, 'files', session)
  const fileId = (name: string, buf: Buffer) => `${sha256(buf).slice(0, 8)}-${name}`
  const validId = (id: string) => {
    const m = /^[0-9a-f]{8}-([\s\S]+)$/.exec(id)
    return m && fileNameOk(m[1]!) ? m[1]! : null
  }
  const workDir = (dir: string, session: string) => {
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
    return at
  }
  return {
    // Stores only in hostd's canonical directory (no worktree copy yet): used for queued messages so a running agent
    // does not see queued files before delivery and delete/edit leaves nothing in the worktree.
    stage(session: string, xs: { name: string; buf: Buffer; n?: number }[]): FileRef[] {
      if (!xs.length) return []
      mkdirSync(own(session), { recursive: true, mode: 0o700 })
      return xs.map(({ name, buf, n }) => {
        const id = fileId(name, buf)
        writeFileSync(join(own(session), id), buf, { mode: 0o600 })
        return { id, name, bytes: buf.length, ...(n && { n }) }
      })
    },
    // Writes each (same bytes and name: same file); refs for the user event, paths relative to dir for the agent.
    // Throws when a directory on the way into the worktree is a symlink or no directory (repo content may plant one).
    store(
      dir: string,
      session: string,
      xs: { name: string; buf: Buffer; n?: number }[],
    ): {
      refs: FileRef[]
      paths: string[]
    } {
      if (!xs.length) return { refs: [], paths: [] }
      mkdirSync(own(session), { recursive: true, mode: 0o700 })
      const at = workDir(dir, session)
      const refs: FileRef[] = [],
        paths: string[] = []
      for (const { name, buf, n } of xs) {
        const id = fileId(name, buf)
        writeFileSync(join(own(session), id), buf, { mode: 0o600 })
        const path = join(at, id)
        rmSync(path, { force: true }) // a fresh copy; wx creates it, never through a link put there meanwhile
        writeFileSync(path, buf, { mode: 0o600, flag: 'wx' })
        refs.push({ id, name, bytes: buf.length, ...(n && { n }) })
        paths.push(`${ATTACHMENTS}/${session}/${id}`)
      }
      return { refs, paths }
    },
    // The chat's whole history as text, for an agent that got a condensed transcript (protocol/handoff.ts): written anew each
    // time, by store's rules. Its path relative to dir.
    history(dir: string, session: string, text: string): string {
      const path = join(workDir(dir, session), HISTORY)
      rmSync(path, { force: true })
      writeFileSync(path, text, { mode: 0o600, flag: 'wx' })
      return `${ATTACHMENTS}/${session}/${HISTORY}`
    },
    // Materializes already-staged canonical files into the worktree right before delivery to the agent.
    materialize(dir: string, session: string, refs: FileRef[]): string[] {
      if (!refs.length) return []
      const at = workDir(dir, session)
      const paths: string[] = []
      // all read first: a missing one fails the delivery with no copy left in the worktree
      const bufs = refs.map(({ id }) => {
        if (!validId(id)) throw new Error('bad file id')
        const src = join(own(session), id)
        if (!existsSync(src)) throw new Error(`no file ${id} in session ${session}`)
        return { id, buf: readFileSync(src) }
      })
      const made: string[] = []
      try {
        for (const { id, buf } of bufs) {
          const path = join(at, id)
          const had = existsSync(path) // an earlier message's copy, the same bytes: it stays
          rmSync(path, { force: true })
          writeFileSync(path, buf, { mode: 0o600, flag: 'wx' })
          if (!had) made.push(path)
          paths.push(`${ATTACHMENTS}/${session}/${id}`)
        }
      } catch (e) {
        for (const x of made) rmSync(x, { force: true }) // the delivery failed: none of its copies stays
        throw e
      }
      return paths
    },
    // id is checked here: only a <sha8>-<name> file directly under the session's own directory is ever read.
    read(session: string, id: string): { name: string; buf: Buffer } {
      const name = validId(id)
      if (!name) throw new Error('bad file id')
      const path = join(own(session), id)
      if (!existsSync(path)) throw new Error(`no file ${id} in session ${session}`)
      return { name, buf: readFileSync(path) }
    },
    remove(session: string, id: string) {
      if (!validId(id)) return
      rmSync(join(own(session), id), { force: true })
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
