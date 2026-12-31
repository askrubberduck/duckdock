// Where the agent's own file tools may write in a sandbox: in the chat's folder, but in no git folder. What they write
// elsewhere can start a program on the host (a shell's startup file, git's global config), and so can git's config and
// hooks in the repository, for git_run, for duckdock's own diffs and for the human.
import { readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'

import { gitDirs } from '../node/git.ts'
import { fromHome } from '../node/proc.ts'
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
// Why not, for the first such path. dir: the chat's folder; plans: where the agent keeps the plans of its plan mode.
export function refusedFile(dir: string, tool: string, input: unknown, plans?: string): string | undefined {
  if (!WRITES.test(tool)) return
  const at = gitDirs(dir),
    own = at ? [real(at.own), real(at.common)] : []
  const roots = [dir, ...(plans ? [plans] : [])].map((x) => real(x))
  for (const p of pathsIn(input)) {
    const path = resolve(dir, fromHome(p)), // an agent may read ~ as the home
      to = real(path)
    if ([path, to].some((x) => x.split(sep).some(dotGit) || own.some((d) => inside(d, x))))
      return `${p} is in a git folder`
    if (!roots.some((d) => inside(d, to))) return `${p} is outside the chat's folder`
  }
}
