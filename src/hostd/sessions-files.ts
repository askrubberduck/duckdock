import { closeSync, constants, fstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

import { archiveRoot } from '../client/archive-run.ts'
import { CONFIG } from '../client/hosts.ts'
import { byteType, MAX_READ_BYTES, type Params, type Workspace } from '../protocol.ts'
import { gitNames } from './git.ts'
import { expandHome } from './sessions-projects.ts'
import type { Ctx, Deps } from './sessions.ts'
import { inside } from './settings.ts'

const MAX_FILES = 20000
export const MAX_READ = 1 << 20

// A workspace's files: list and read, and the guard that keeps duckdock's own files out of every workspace read.
export function createFiles(cx: Deps, mods: () => Ctx) {
  const { home } = cx
  // duckdock's own files (secrets.json, the db) never leave through a workspace; its worktrees are workspaces.
  const homeReal = realpathSync(home)
  const ownFile = (real: string) => inside(homeReal, real) && !inside(join(homeReal, 'wt'), real)
  // A host-wide read (hostFile) also leaves out this machine's client config and its archive of the hosts' databases.
  // ponytail: an archive that settings.dock puts elsewhere is not known here.
  const ownDirs = [CONFIG, archiveRoot()]
  const ownAnywhere = (real: string) =>
    ownFile(real)
    || ownDirs.some((d) => {
      try {
        return inside(realpathSync(d), real)
      } catch {
        return false // none on this host
      }
    })
  // A diff snapshots untracked files too: a dir holding the home would show them. Export takes worktrees only.
  const holdsHome = (w: Workspace) => {
    if (inside(realpathSync(mods().dirOf(w)), homeReal))
      throw new Error(`workspace ${w.name} holds duckdock's own files (${home}); use a workspace without them`)
  }

  const api = {
    fileIn, // kit.agent_save's
    async workspaceFiles(p: Params<'workspace.files'>) {
      const w = mods().mustWs(p.id)
      const out = await gitNames(mods().dirOf(w), ['ls-files', '--cached', '--others', '--exclude-standard'])
      if (out !== null) {
        const files = [...new Set(out)] // a conflicted path is listed per stage
        return { files: files.slice(0, MAX_FILES), truncated: files.length > MAX_FILES }
      }
      const files: string[] = []
      let truncated = false
      const walk = (rel: string) => {
        let entries
        try {
          entries = readdirSync(join(w.dir, rel), { withFileTypes: true })
        } catch {
          return // unreadable: skip
        }
        for (const e of entries) {
          if (files.length >= MAX_FILES) return void (truncated = true)
          const r = rel ? `${rel}/${e.name}` : e.name
          if (!e.isDirectory()) files.push(r) // symlinks are listed, never followed
          else if (e.name !== '.git' && e.name !== 'node_modules') walk(r)
        }
      }
      walk('')
      return { files, truncated }
    },

    async workspaceRead(p: Params<'workspace.read'>) {
      const w = mods().mustWs(p.id),
        abs = expandHome(p.path),
        outside = isAbsolute(abs) // the human's alone: an agent may not call this (AGENT_METHODS)
      const { root, real } = outside ? { root: '/', real: hostFile(abs, p.path) } : fileIn(w, p.path)
      // One fd for check and read: the path can't be swapped for a link, and a FIFO can't block us.
      let fd: number
      try {
        fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      } catch {
        throw new Error(`no such file: ${p.path}`)
      }
      try {
        const st = fstatSync(fd)
        // O_NOFOLLOW guards only the last component: a parent swapped for a link after the
        // realpath check would escape. Re-resolve and require the same, still-contained inode.
        let again: string, st2
        try {
          again = realpathSync(resolve(root, abs))
          st2 = statSync(again)
        } catch {
          throw new Error(`no such file: ${p.path}`)
        }
        if (
          (outside ? ownAnywhere(again) : !inside(root, again) || ownFile(again))
          || st2.dev !== st.dev
          || st2.ino !== st.ino
        ) {
          throw new Error(outside ? `file changed or not readable: ${p.path}` : `path escapes the workspace: ${p.path}`)
        }
        if (!st.isFile()) throw new Error(`not a file: ${p.path}`)
        const bytes = p.as === 'bytes',
          at = { path: p.path, ...(outside && { real }) }
        if (bytes && !byteType(p.path)) throw new Error(`not a type read as bytes: ${p.path}`)
        // Past the cap: none of it, so a client shows the binary stub with its size.
        if (bytes && st.size > MAX_READ_BYTES)
          return { ...at, size: st.size, binary: true, truncated: true, text: null }
        const buf = Buffer.alloc(bytes ? st.size : Math.min(st.size, MAX_READ))
        let n = 0
        for (let r; n < buf.length && (r = readSync(fd, buf, n, buf.length - n, n));) n += r
        const data = buf.subarray(0, n)
        const binary = data.subarray(0, 8000).includes(0)
        if (bytes) return { ...at, size: st.size, binary, truncated: false, text: null, data: data.toString('base64') }
        return {
          ...at,
          size: st.size,
          binary,
          truncated: st.size > MAX_READ,
          text: binary ? null : data.toString('utf8'),
        }
      } finally {
        closeSync(fd)
      }
    },
  }
  // The real path of a host's file, refused when it is duckdock's own.
  function hostFile(abs: string, path: string) {
    let real: string
    try {
      real = realpathSync(abs)
    } catch {
      throw new Error(`no such file: ${path}`)
    }
    if (ownAnywhere(real)) throw new Error(`duckdock's own files are not readable: ${path}`)
    return real
  }
  // A path of w's tree as a client or an agent names it: its real path, refused when it leaves the tree or is
  // duckdock's own. A reader opens it with its own checks against a swap (workspaceRead).
  function fileIn(w: Workspace, path: string) {
    if (!path || isAbsolute(path)) throw new Error('path must be relative to the workspace')
    const root = realpathSync(mods().dirOf(w))
    let real: string
    try {
      real = realpathSync(resolve(root, path))
    } catch {
      throw new Error(`no such file: ${path}`)
    }
    // realpath resolves .. and symlinks, so this also catches links pointing outside.
    if (!inside(root, real)) throw new Error(`path escapes the workspace: ${path}`)
    if (ownFile(real)) throw new Error(`duckdock's own files are not readable: ${path}`)
    return { root, real }
  }

  return { ownFile, holdsHome, fileIn, api }
}
