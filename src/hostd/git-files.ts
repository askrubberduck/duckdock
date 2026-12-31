// Whether a call of an agent's own file tools writes to a git folder. In a sandbox it may not: git reads its config and
// hooks there and starts programs from them on the host, for git_run, for duckdock's own diffs and for the human.
import { readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'

import { gitDirs } from '../node/git.ts'
import { isObj } from '../schema/settings.ts'
import { dotGit, inside } from './path.ts'

// By the names of Claude Code, of codex (its hook calls a patch Edit, mcp/hook.ts) and of opencode.
const WRITES = /^(edit|multiedit|write|notebookedit|apply_patch|patch)$/i
const PATHS = /^(file_?path|notebook_path|path|patterns)$/i
const TEXTS = /^(content|(old|new)_?(string|source)|edits)$/i // what goes into the file: no path is in it
const IN_PATCH = /^\s*\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$/gm

function pathsIn(x: unknown, key = ''): string[] {
  if (typeof x === 'string') return PATHS.test(key) ? [x] : [...x.matchAll(IN_PATCH)].map((m) => m[1]!)
  if (Array.isArray(x)) return x.flatMap((y) => pathsIn(y, key))
  return isObj(x) ? Object.entries(x).flatMap(([k, y]) => (TEXTS.test(k) ? [] : pathsIn(y, k))) : []
}
// With each link on the way followed, one to a file that is not there yet too. left: links in a circle end.
function real(path: string, left = 40): string {
  try {
    return realpathSync.native(path)
  } catch {
    const up = dirname(path)
    if (up === path) return path
    const at = join(real(up, left), basename(path))
    try {
      return left ? real(resolve(dirname(at), readlinkSync(at)), left - 1) : at
    } catch {
      return at
    }
  }
}
// The first such path; dir: the chat's folder.
export function gitFile(dir: string, tool: string, input: unknown): string | undefined {
  if (!WRITES.test(tool)) return
  const at = gitDirs(dir),
    own = at ? [real(at.own), real(at.common)] : []
  return pathsIn(input).find((p) =>
    [resolve(dir, p), real(resolve(dir, p))].some((x) => x.split(sep).some(dotGit) || own.some((d) => inside(d, x))),
  )
}
