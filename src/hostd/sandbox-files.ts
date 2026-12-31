// Where the agent's own file tools may go in a sandbox: they read and write in the chat's folder, and write in no git
// folder. Elsewhere lie the human's keys and other projects, and a file written there can start a program on the host (a
// shell's startup file, git's global config). So can git's config and hooks in the repository, for git_run, for
// duckdock's own diffs and for the human.
import { existsSync, readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'

import { isAgent, KIT_AGENTS, traitsOf } from '../agents.ts'
import { gitDirs } from '../node/git.ts'
import { agentHome, dataHome, type Env, fromHome, kitHome } from '../node/proc.ts'
import type { AgentId } from '../protocol.ts'
import { isObj } from '../schema/settings.ts'
import { dotGit, inside } from './path.ts'

// By the names of Claude Code, of codex (its hook calls a patch Edit, mcp/hook.ts) and of opencode.
const WRITES = /^(edit|multiedit|write|notebookedit|apply_patch|patch)$/i
// An MCP server's tool has its server's name and _ first, in each agent; these of the agents' own have a _ too.
const OWN = /^(apply_patch|view_image|external_directory|read_file|list_dir|grep_files)$/
const PATHS = /^(file_?paths?|notebook_path|path|local_path|script_?path)$/i
const TEXTS = /^(content|(old|new)_?(string|source)|edits)$/i // what goes into the file: no path is in it
const IN_PATCH = /^\s*\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$/gm

function pathsIn(x: unknown, tool: string, key = ''): string[] {
  if (typeof x === 'string') {
    if (PATHS.test(key)) return [x]
    // opencode's: what a grep or a fetch asks for is no path
    if (key === 'patterns') return WRITES.test(tool) || /^(read|external_directory)$/.test(tool) ? [x] : []
    if (key === 'pattern') return tool === 'Glob' && isAbsolute(x) ? [x] : []
    return WRITES.test(tool) ? [...x.matchAll(IN_PATCH)].map((m) => m[1]!) : []
  }
  if (Array.isArray(x)) return x.flatMap((y) => pathsIn(y, tool, key))
  return isObj(x) ? Object.entries(x).flatMap(([k, y]) => (TEXTS.test(k) ? [] : pathsIn(y, tool, k))) : []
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
// What of the agent's own lies elsewhere. plans: of its plan mode; skills: its skills and plugins; output: where it keeps
// what it cut from a tool's answer, the chats' together; session: its session's id, the name of a folder with its own.
export interface AgentFolders {
  plans?: string
  skills: string[]
  output?: string
  session?: string | null
}
export function agentFolders(a: AgentId, env: Env, session?: string | null): AgentFolders {
  const { planDir, pluginDir, outputDir } = traitsOf(a),
    at = (dir?: string) => (dir && isAgent(a) ? join(agentHome(a, env), dir) : undefined)
  // opencode takes the other agents' skills too
  const skills = KIT_AGENTS.map((k) => join(kitHome(k, env), traitsOf(k).kit!.skills))
  const plugins = at(pluginDir)
  return {
    plans: at(planDir),
    skills: [...skills, ...(plugins ? [plugins] : [])],
    ...(outputDir && { output: join(dataHome(env), outputDir) }),
    session,
  }
}
// Why a call may not be, for the first such path of it. dir: the chat's folder.
export function refusedFile(dir: string, tool: string, input: unknown, own: AgentFolders): string | undefined {
  if (tool.includes('_') && !OWN.test(tool)) return
  const writes = WRITES.test(tool),
    git = writes && gitDirs(dir),
    gits = git ? [real(git.own), real(git.common)] : []
  const root = real(dir)
  // one file by its name, never the list of them: other chats' are there too
  const named = (d: string | undefined, to: string) => !!d && dirname(to) === real(d) && !/[*?[{]/.test(basename(to))
  for (const p of pathsIn(input, tool)) {
    const path = resolve(dir, fromHome(p.trim())), // an agent may read ~ as the home, and a tool drops outer spaces
      to = real(path)
    if (writes && [path, to].some((x) => x.split(sep).some(dotGit) || gits.some((d) => inside(d, x))))
      return `${p} is in a git folder`
    if (inside(root, to) || named(own.plans, to)) continue
    if (!writes) {
      // a skill is often a link that the human made
      if (own.skills.some((d) => inside(d, path) || inside(real(d), to))) continue
      if (own.session && to.split(sep).includes(own.session)) continue
      // opencode asks for the folder first, then for the file
      if (named(own.output, to) || (tool === 'external_directory' && own.output && dirname(to) === real(own.output)))
        continue
    }
    return `${p} is outside the chat's folder`
  }
}
// git_run's options whose value is a text, by the command: one word (--grep=x, -mx) or the next. Only where the option
// always takes a value: git diff's -m takes none, and a file may follow it.
const LONG = /^--(message|grep|author|committer|title|body|notes|description|subject|raw-field|jq|search)(=|$)/
function text([program = '', sub = '']: readonly string[], w: string): 'word' | 'next' | undefined {
  const long = LONG.exec(w)
  if (long) return long[2] ? 'word' : 'next'
  const letters =
    program === 'git'
      ? /^(commit|tag|merge|stash)$/.test(sub)
        ? /^-[aqsnveio]*m/
        : /^(log|diff|show)$/.test(sub) && /^-[SG]/
      : program === 'gh'
        ? sub === 'release'
          ? /^-[tn]/
          : /^-[tb]/
        : /^(mr|issue)$/.test(sub) && /^-[tdm]/
  const start = letters && letters.exec(w)?.[0]
  return start ? (start === w ? 'next' : 'word') : undefined
}
// The first word of a git_run line that names a file elsewhere: git, gh and glab read and send any file. at: where the
// line runs; dir: the chat's folder.
export function outsideWord(dir: string, at: string, argv: readonly string[]): string | undefined {
  const root = real(dir),
    [program, sub] = argv,
    isGit = program === 'git'
  const out = (x: string) => {
    const path = resolve(at, fromHome(x))
    // and as the system goes, which follows a link before the .. after it
    return path !== '/dev/null' && [path, `${at}/${x}`].some((y) => !inside(root, real(isAbsolute(x) ? path : y)))
  }
  // gh finds the files of a pattern itself: * takes no /, ** is as *
  const found = (x: string) =>
    /[*?[]/.test(x)
    && ((!/\s/.test(x) && out(x))
      || [
        ...new Bun.Glob(x.replace(/\*+/g, '*')).scanSync({
          cwd: at,
          dot: true,
          onlyFiles: false,
          followSymlinks: true,
        }),
      ].some(out))
  return argv.find((w, i) => {
    if (i < 2 || !w || text(argv, w) === 'word') return false
    const asset = !isGit && sub === 'release' && /^(create|upload)$/.test(argv[2]!)
    // -F<file>, and after the letters that take none: -qaF<file>
    const short = (isGit ? /^-\w*?[FOXSCt](.+)$/s : /^-\w*?[FDTOpoi](.+)$/s).exec(w)?.[1]
    const named = [
      ...(sub === 'api' && argv[i - 1] !== '--input' ? [] : [w, short]), // an address begins as a path does
      w.startsWith('-') ? /=(.*)$/s.exec(w)?.[1] : undefined,
      ...(isGit ? [] : [...w.matchAll(/=@/g)].map((m) => w.slice(m.index + 2))), // a field's file: body=@<file>
      ...(asset ? [w.replace(/#.*$/s, '')] : []), // a label
    ].filter((x): x is string => !!x)
    if (asset && !w.startsWith('-') && found(w)) return true
    if (text(argv, argv[i - 1]!) !== 'next') return named.some(out)
    // Maybe no text: past -- or as another option's value the word before is no option. So a file that is there counts,
    // but not a plain word where git itself takes files of the repository alone.
    if (isGit && !w.startsWith('-') && /^(log|show|shortlog|commit|tag|merge|stash)$/.test(sub!)) return false
    return named.some((x) => out(x) && existsSync(resolve(at, fromHome(x))))
  })
}
