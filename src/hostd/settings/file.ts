// A project's own settings file, <project>/.duckdock/settings.toml or Conductor's: the repo's content, so untrusted.
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { checkProject, type Obj } from '../../node/settings-layers.ts'
import type { ProjectSettings, SettingsSource } from '../../protocol.ts'
import { isObj } from '../../schema/settings.ts'
import { inside } from '../path.ts'

const MAX_PROJECT_FILE = 256 << 10

// Drops undefined values and empty tables.
const prune = (o: Obj): Obj =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && !(isObj(v) && !Object.keys(v).length)))

const toml = (text: string): Obj => {
  const t = Bun.TOML.parse(text)
  return isObj(t) ? t : {} // always a table
}
// [scripts.setup] / [scripts.teardown] with a command, like a run script; the older `setup = "..."` too.
function duckdockFile(text: string): Obj {
  const t = toml(text)
  const s = t.scripts
  if (isObj(s))
    for (const k of ['setup', 'teardown']) {
      const v = s[k]
      if (isObj(v) && Object.keys(v).every((x) => x === 'command')) s[k] = v.command
    }
  return t
}

// Conductor: only scripts, env, file globs, branch prefix and the general prompt carry over.
const runs = (r: unknown) =>
  typeof r === 'string'
    ? { run: { command: r } }
    : isObj(r)
      ? Object.fromEntries(
          Object.entries(r).map(([k, v]) => [
            k,
            isObj(v) ? prune({ command: v.command, cwd: v.cwd, default: v.default }) : { command: v },
          ]),
        )
      : undefined
function conductorToml(text: string) {
  const t = toml(text)
  const s: Obj = isObj(t.scripts) ? t.scripts : {}
  const { local, ...flat }: Obj = isObj(t.environment_variables) ? t.environment_variables : {}
  return prune({
    scripts: prune({ setup: s.setup, teardown: s.archive, runMode: s.run_mode ?? t.run_mode, run: runs(s.run) }),
    env: { ...flat, ...(isObj(local) ? local : {}) },
    files: t.file_include_globs,
    branchPrefix: isObj(t.git) ? t.git.branch_prefix : undefined,
    prompt: isObj(t.prompts) ? t.prompts.general : undefined,
  })
}
function conductorJson(text: string) {
  const j: unknown = JSON.parse(text)
  const s: Obj = isObj(j) && isObj(j.scripts) ? j.scripts : {}
  return prune({
    scripts: prune({ setup: s.setup, teardown: s.archive, run: typeof s.run === 'string' ? runs(s.run) : undefined }),
  })
}

const PROJECT_FILES = [
  ['.duckdock/settings.toml', 'duckdock', duckdockFile],
  ['.conductor/settings.toml', 'conductor', conductorToml],
  ['conductor.json', 'conductor.json', conductorJson],
] as const

// parsed: the file as parsed, before validation (settings is null when that fails, error says why).
export type ProjectFile = {
  settings: ProjectSettings | null
  parsed?: Obj
  source: SettingsSource
  error?: string
  warning?: string
  lineError?: string // its factory line does not parse: the rest of it holds
  text?: string
  hash?: string
}

// Repo content, so a link, FIFO, device or huge file must neither hang hostd nor read anything
// outside the project. null: absent.
function readBounded(dir: string, rel: string): Buffer | null {
  const path = join(dir, rel)
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw new Error(code === 'ELOOP' ? 'is a symlink' : (e as Error).message)
  }
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) throw new Error('is not a regular file')
    if (st.size > MAX_PROJECT_FILE) throw new Error(`is larger than ${MAX_PROJECT_FILE >> 10} KiB`)
    const real = realpathSync(path)
    const rst = statSync(real) // a parent swapped for a link resolves elsewhere
    if (!inside(realpathSync(dir), real) || rst.dev !== st.dev || rst.ino !== st.ino)
      throw new Error('resolves outside the project')
    const buf = Buffer.alloc(MAX_PROJECT_FILE + 1)
    let n = 0
    for (let r; n < buf.length && (r = readSync(fd, buf, n, buf.length - n, null)) > 0;) n += r
    if (n > MAX_PROJECT_FILE) throw new Error(`is larger than ${MAX_PROJECT_FILE >> 10} KiB`)
    return buf.subarray(0, n)
  } finally {
    closeSync(fd)
  }
}

// First file found wins; a broken one is reported, not skipped. hash identifies the exact content
// (and which file it came from) for trust. Never throws: an untrusted file must not break the project.
export function readProjectFile(dir: string): ProjectFile {
  for (const [rel, source, parse] of PROJECT_FILES) {
    let raw: Buffer | null
    try {
      raw = readBounded(dir, rel)
    } catch (e) {
      return { settings: null, source, error: `${rel}: ${(e as Error).message}` }
    }
    if (!raw) continue
    const text = raw.toString('utf8')
    const hash = createHash('sha256').update(`${source}\0`).update(raw).digest('hex')
    let parsed: Obj
    try {
      parsed = parse(text)
    } catch (e) {
      return { settings: null, source, error: `${rel}: ${(e as Error).message}`, text, hash }
    }
    try {
      const copy = structuredClone(parsed), // a copy: parsed stays as read
        dropped: string[] = [],
        line: string[] = [],
        settings = checkProject(copy, 'project', dropped, line)
      return {
        settings,
        parsed,
        source,
        text,
        hash,
        ...(dropped.length && { warning: `ignored ${dropped.join('; ')}` }),
        ...(line.length && { lineError: line[0] }),
      }
    } catch (e) {
      return { settings: null, parsed, source, error: `${rel}: ${(e as Error).message}`, text, hash }
    }
  }
  return { settings: null, source: null }
}

// readProjectFile's choice without its read: the project folder's lstat, then each candidate's (and its folder's) up to
// the first there, the one it reads. The same key: the same file, link rule and all, so its read still holds.
export function fileKey(dir: string) {
  const at = (p: string) => {
    try {
      const s = lstatSync(p, { bigint: true })
      return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.mode}`
    } catch (e) {
      return (e as NodeJS.ErrnoException).code ?? 'error'
    }
  }
  const parts = [at(dir)]
  for (const [rel] of PROJECT_FILES) {
    const k = at(join(dir, rel))
    parts.push(rel.includes('/') ? `${at(join(dir, dirname(rel)))}/${k}` : k)
    if (k !== 'ENOENT' && k !== 'ENOTDIR') break // readBounded's null: the next candidate
  }
  return parts.join(',')
}
