// The files of a workspace's container (sessions/box.ts): what goes in (the workspace as git sees it, never a login, a
// key or .git; the .env files only where the human runs his own code), and what a command made that comes out (take).
// They go in as the difference of two git trees: the one it has and a snapshot of now.
import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, open, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { Duration } from '../../lib/time.ts'
import { git, gitDirs, gitLimits, snapshot, tryGit } from '../../node/git.ts'
import { runFile } from '../../node/proc.ts'
import { treePath } from '../path.ts'
import type { BoxAt } from './ask.ts'
import { sha } from './engine.ts'

const SEND_MS = 10 * Duration.Minute
const MAX_FILE = 200 << 20 // bytes of one file taken out
const MAX_TAKE = 2 * 2 ** 30 // and of all
const MAX_NAMES = 4 << 20 // bytes of their names

// Files that hold a secret by their name. One that HEAD has goes in as HEAD has it: the repository shows that already.
const SECRET =
  /^(\.env(\..*)?|.*\.env|\.envrc|\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials.*\.json|.*\.tfvars|.*\.tfstate.*|.*\.(pem|key|p8|p12|pfx|jks|keystore)|id_(rsa|ed25519).*)$/i
const secret = (path: string) =>
  SECRET.test(basename(path)) || /(^|\/)(\.(aws|ssh)\/|\.docker\/config\.json$|\.kube\/config$)/i.test(path)
// What the project's setup installs from: another one of them runs setup again.
const LOCKS =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock|Pipfile\.lock|requirements[^/]*\.txt|Gemfile\.lock|composer\.lock|mix\.lock|gradle\.lockfile|packages\.lock\.json|pubspec\.lock|Package\.resolved)$/

// A repository of the workspace: its folder in the container ('' the workspace's own), and its files now. env: git's, for
// trees that lie outside the repository (keep).
export type Part = { dir: string; at: string; tree: string; env?: Record<string, string> }
// null: a merge or a rebase is under way there. held: the files that it has not as they are here (secret).
export const treeOf = (dir: string, tmp: string) => snapshot(dir, tmp, gitLimits.longMs, secret)

// The lock files of a tree, as one word.
export async function locksOf(repo: string, tree: string) {
  const all = await git(repo, ['ls-tree', '-r', '-z', tree], {}, gitLimits.callMs)
  return sha(all.split('\0').filter((l) => LOCKS.test(l.slice(l.indexOf('\t') + 1))))
}
// What the repository keeps encrypted (git-crypt) stays so: of its filters only LFS's runs.
async function noFilters(repo: string, lfs: boolean) {
  const all = (await tryGit(repo, ['config', '--name-only', '--get-regexp', '^filter\\..*\\.(smudge|process)$'])) ?? ''
  const names = new Set(all.split('\n').flatMap((l) => /^filter\.(.+)\.\w+$/.exec(l)?.[1] ?? []))
  if (lfs) names.delete('lfs')
  return [...names].flatMap((n) => ['smudge=', 'process=', 'required=false'].flatMap((x) => ['-c', `filter.${n}.${x}`]))
}
export const hasTree = async (repo: string, tree: string, env?: Record<string, string>) =>
  (await tryGit(repo, ['cat-file', '-t', tree], env)) === 'tree'

// A repository's files in the container go from one tree to another; from null: it has none. plain: the tree is a
// container's own work (keep): what it says of filters starts none here, LFS neither, which would call an address of its choice.
export async function send(
  b: Pick<BoxAt, 'exec'>,
  p: Part,
  from: string | null,
  tmp: string,
  signal: AbortSignal,
  plain = false,
) {
  const base = from ?? (await git(p.dir, ['hash-object', '-t', 'tree', '/dev/null'])).trim()
  if (base === p.tree) return
  const raw = await git(
    p.dir,
    ['diff-tree', '-r', '-z', '--raw', '--no-renames', base, p.tree],
    p.env,
    gitLimits.callMs,
  )
  const f = raw.split('\0')
  const all: string[] = [],
    put: string[] = []
  for (let i = 0; i + 1 < f.length; i += 2) {
    const mode = f[i]!.split(' ')[1],
      path = f[i + 1]!
    all.push(path)
    if (mode !== '000000' && mode !== '160000') put.push(path) // gone, or a submodule: it has a repository of its own
  }
  const into = async (what: string, argv: string[], stdin: Blob) => {
    const r = await b.exec(argv, { stdin, ms: SEND_MS, signal })
    if (r.code !== 0) throw new Error(`the workspace's files did not get into the container (${what}): ${r.output}`)
  }
  if (from !== null)
    await into('rm', ['sh', '-c', 'xargs -0 rm -rf --'], new Blob([all.map((x) => `${p.at}${x}\0`).join('')]))
  if (!put.length) return
  const t = await mkdtemp(join(tmp, 'box-'))
  try {
    const files = join(t, 'files'),
      env = { ...p.env, GIT_INDEX_FILE: join(t, 'index') }
    mkdirSync(join(files, p.at), { recursive: true })
    await git(p.dir, ['read-tree', p.tree], env, gitLimits.callMs)
    const only = await noFilters(p.dir, !plain)
    const argv = ['git', ...only, 'checkout-index', '-f', '-q', '-z', '--stdin', `--prefix=${join(files, p.at)}/`]
    const stdin = new Blob([put.map((x) => `${x}\0`).join('')])
    const out = await runFile(argv, { cwd: p.dir, env, stdin, timeoutMs: gitLimits.longMs })
    if (out.code !== 0) throw new Error(`git checkout-index: ${out.stderr}`)
    // Each top name, not ".": the container's user may not change its own root folder.
    const tar = await runFile(
      ['tar', '--no-xattrs', '-cf', join(t, 'files.tar'), '-C', files, ...readdirSync(files).map((n) => `./${n}`)],
      { env: { COPYFILE_DISABLE: '1' }, timeoutMs: gitLimits.longMs },
    )
    if (tar.code !== 0) throw new Error(`tar: ${tar.stderr}`)
    await into('tar', ['tar', '-xf', '-'], Bun.file(join(t, 'files.tar')))
  } finally {
    await rm(t, { recursive: true, force: true })
  }
}

// The .env files that git does not have: from the disk, never through git's objects. They go anew each time, and what
// the last time brought goes away first: so before send, which may bring one that is git's by now. The folders that git
// ignores whole are not searched. Gives their names.
const ENVS = `list="$HOME/.duckdock-env"; [ ! -f "$list" ] || xargs -0 rm -f -- <"$list"; rm -f "$list"
[ $# = 0 ] || { printf '%s\\0' "$@" >"$list" && tar -xf -; }`
export async function sendEnv(b: Pick<BoxAt, 'exec'>, parts: Part[], tmp: string, signal: AbortSignal) {
  const half = await mkdtemp(join(tmp, 'env-'))
  try {
    const names: string[] = []
    for (const p of parts) {
      const of = ['--exclude-standard', '--directory', '-z', '--', ':(glob)**/.env', ':(glob)**/.env.*']
      for (const kind of [['-o'], ['-o', '-i']])
        for (const x of (await git(p.dir, ['ls-files', ...kind, ...of], {}, gitLimits.callMs)).split('\0')) {
          const at = p.at + x
          if (!x || x.endsWith('/') || names.includes(at)) continue
          const from = join(p.dir, x)
          if (!lstatSync(from).isFile()) continue
          await mkdir(dirname(join(half, 'f', at)), { recursive: true })
          await copyFile(from, join(half, 'f', at))
          names.push(at)
        }
    }
    let stdin: Blob = new Blob([])
    if (names.length) {
      const file = join(half, 'tar'),
        argv = ['tar', '--no-xattrs', '-cf', file, '-C', join(half, 'f')]
      const r = await runFile([...argv, ...names.map((x) => `./${x}`)], {
        env: { COPYFILE_DISABLE: '1' },
        timeoutMs: gitLimits.callMs,
      })
      if (r.code !== 0) throw new Error(`tar: ${r.stderr}`)
      stdin = Bun.file(file)
    }
    const r = await b.exec(['sh', '-c', ENVS, 'sh', ...names], { stdin, ms: Duration.Minute, signal })
    if (r.code !== 0) throw new Error(`the .env files did not get into the container: ${r.output}`)
    return names
  } finally {
    await rm(half, { recursive: true, force: true })
  }
}

// The files and links of $1, a file or a folder; an empty name ends them: without it the list came cut.
const LIST = `exec 2>/dev/null; { [ -e "./$1" ] || [ -L "./$1" ]; } && find "./$1" -name .git -prune -o \\( -type f -o -type l \\) -print0
printf '\\0'`
// Each name of stdin: its kind and size on a line, then its bytes. x: a file that runs; -: gone or no file, or too large.
const READ = `exec 2>/dev/null; xargs -0 sh -c 'for f; do
if [ ! -L "$f" ] && [ -f "$f" ] && [ -r "$f" ]; then n=$(wc -c <"$f"); k=f; [ ! -x "$f" ] || k=x
if [ "$n" -le ${MAX_FILE} ]; then printf "%s %s\\n" $k $n; head -c $n "$f"; else printf -- "- 1\\n"; fi
else printf -- "- 0\\n"; fi; done' sh`

const said = (e: unknown) => (e as Error).message
// What the command made at paths, into the workspace at dir. The container's word is not trusted: a name is checked
// before it is used, no link is followed here, and nothing goes past the workspace or into .git. A cut in the middle leaves
// what came before it: taken names that.
export async function take(b: Pick<BoxAt, 'out'>, dir: string, paths: string[], tmp: string, signal: AbortSignal) {
  const taken: string[] = [],
    refused: string[] = [],
    all = new Set<string>()
  for (const path of paths) {
    const bits: Uint8Array[] = []
    let size = 0
    for await (const x of await b.out(['sh', '-c', LIST, 'sh', path], new Blob([]), signal)) {
      if ((size += x.length) > MAX_NAMES) throw new Error(`${path} has too many files`)
      bits.push(x)
    }
    const names = Buffer.concat(bits).toString().split('\0'),
      end = names.indexOf('')
    if (end < 0) throw new Error(`the files of ${path} were not read`)
    if (!end) refused.push(`${path}: no such file there`)
    for (const n of names.slice(0, end)) {
      const x = n.replace(/^\.\//, '')
      if (treePath(x) && !x.includes('\ufffd') && (x === path || x.startsWith(`${path}/`))) all.add(x)
      else refused.push(`${path}: a file whose name is no safe path`)
    }
  }
  if (!all.size) return { taken, refused }
  const root = realpathSync(dir)
  try {
    await bring(b, [...all], MAX_TAKE, tmp, signal, async (path, got) => {
      if (typeof got === 'string') return void refused.push(`${path}: ${got}`)
      await put(got.file, root, path, got.runs).then(
        () => taken.push(path),
        (e: unknown) => refused.push(said(e)),
      )
      await rm(got.file, { force: true })
    })
  } catch (e) {
    refused.push(signal.aborted ? 'the other files did not come in time' : said(e))
  }
  return { taken, refused }
}
// The container's files of list, one after another: each a file here that lasts until bring ends, or why it did not come.
async function bring(
  b: Pick<BoxAt, 'out'>,
  list: string[],
  max: number, // bytes of all
  tmp: string,
  signal: AbortSignal,
  each: (path: string, got: { file: string; runs: boolean } | string) => Promise<void>,
  done?: () => Promise<void>,
) {
  const src = frames(await b.out(['sh', '-c', READ, 'sh'], new Blob([list.map((x) => `./${x}\0`).join('')]), signal))
  const half = await mkdtemp(join(tmp, 'take-'))
  let left = max
  try {
    for (const [i, path] of list.entries()) {
      const [kind, size] = await src.head()
      if (kind === '-') {
        await each(path, size ? `larger than ${MAX_FILE >> 20} MB` : 'a link, or not to be read')
        continue
      }
      if ((left -= size) < 0)
        throw new Error(`the files are larger than ${max < 2 ** 30 ? `${max >> 20} MB` : `${max / 2 ** 30} GB`} in all`)
      const file = join(half, String(i)),
        w = await open(file, 'wx', 0o600)
      try {
        for await (const x of src.body(size)) await w.writeFile(x)
      } finally {
        await w.close()
      }
      await each(path, { file, runs: kind === 'x' })
    }
    await done?.()
  } finally {
    await src.close()
    await rm(half, { recursive: true, force: true })
  }
}

// What a sandbox has, as git sees it, for another one in its place (sessions/box.ts): a list of its files with their
// times stays in it, and the next look brings what is new since. Names that git ignores at any depth are not looked into.
const DEEP = ['node_modules', '.venv', 'venv', 'target', 'dist', 'build', '.next', '.cache', '.turbo', '__pycache__']
const KEEP_MAX = 100 << 20
const OBJECTS_MAX_KB = 1 << 20
const SEEN = `s="$HOME/.duckdock-seen"`
const LOOK = `${SEEN}; export LC_ALL=C; command -v comm >/dev/null || exit 1; stat -c %z . >/dev/null || exit 1
for n; do set -- "$@" -name "$n" -o; shift; done
find . \\( "$@" -name .git \\) -prune -o -type f -exec stat -c '%z|%s|%n' {} + 2>/dev/null | sort >"$s.new"`
const deepOf = async (parts: Part[]) => {
  const all = await Promise.all(
    parts.map((p) => tryGit(p.dir, ['check-ignore', '--no-index', ...DEEP.map((n) => `duckdock-any/${n}/`)])),
  )
  return DEEP.filter((n) => all.every((x) => x?.split('\n').includes(`duckdock-any/${n}/`)))
}
// From here on what changes is new. False: its image lacks what this takes.
export async function mark(b: Pick<BoxAt, 'exec'>, parts: Part[], signal: AbortSignal) {
  const argv = ['sh', '-c', `${LOOK}; mv "$s.new" "$s"`, 'sh', ...(await deepOf(parts))]
  return (await b.exec(argv, { ms: 2 * Duration.Minute, signal })).code === 0
}
// Each part's files as a tree: was's, by its folder, with what the workspace changed since was's base and what is new in the
// container since the last look. Its secrets stay there. The trees lie in each part's env, never in the repository.
// missed: what did not come, for its size.
export async function keep(
  b: Pick<BoxAt, 'exec' | 'out'>,
  parts: Part[],
  was: Record<string, { tree: string; base: string }>,
  tmp: string,
  signal: AbortSignal,
  // The trees are whole. Only after it the next look begins here: whatever cuts this, nothing is passed over.
  save: (got: { trees: Record<string, string>; missed: string[]; put: ReadonlySet<string> }) => void,
) {
  const bits: Uint8Array[] = [],
    missed: string[] = []
  let size = 0
  const look = ['sh', '-c', `${LOOK}; comm -3 "$s" "$s.new"; printf '.\\n'`, 'sh', ...(await deepOf(parts))]
  for await (const x of await b.out(look, new Blob([]), signal)) {
    if ((size += x.length) > MAX_NAMES) break
    bits.push(x)
  }
  const lines = Buffer.concat(bits).toString().split('\n')
  if (size > MAX_NAMES) (missed.push('too many files changed at once'), (lines.length = 0))
  else if (lines.at(-2) !== '.') throw new Error('the list of the files came cut')
  const put = new Set<string>(),
    gone = new Set<string>()
  let bytes = 0
  const sizes = new Map<string, number>()
  for (const l of lines.slice(0, -2)) {
    const m = /^(\t?)[^|]*\|(\d+)\|\.\/(.+)$/.exec(l),
      x = m?.[3]
    if (!x || !treePath(x) || x.includes('\ufffd') || secret(x)) continue
    ;(m[1] ? put : gone).add(x)
    if (m[1]) sizes.set(x, Number(m[2]))
  }
  const last = `${SEEN}; mv "$s.new" "$s"`
  const t = await mkdtemp(join(tmp, 'keep-')),
    deep = parts.toSorted((a, c) => c.at.length - a.at.length)
  const ownOf = (x: string) => deep.find((p) => x.startsWith(p.at))
  try {
    const repos = new Map<Part, { run: (args: string[], stdin?: string) => Promise<string>; list: string[] }>()
    for (const [i, p] of parts.entries()) {
      const work = join(t, `w${i}`),
        own = (await git(p.dir, ['rev-parse', '--absolute-git-dir'])).trim(),
        env = { ...p.env, GIT_DIR: own, GIT_WORK_TREE: work, GIT_INDEX_FILE: join(t, `i${i}`) }
      mkdirSync(work)
      const run = async (args: string[], stdin = '', more: Record<string, string> = {}) => {
        signal.throwIfAborted()
        const o = { cwd: work, env: { ...env, ...more }, stdin, signal, timeoutMs: gitLimits.longMs }
        const r = await runFile(['git', ...args], o)
        // check-ignore: 1 for none
        if (r.code !== 0 && !(args[0] === 'check-ignore' && r.code === 1))
          throw new Error(`git ${args[0]}: ${r.stderr}`)
        return r.stdout
      }
      const { tree, base } = was[p.at]!
      await run(['read-tree', tree])
      const raw = (await run(['diff-tree', '-r', '-z', '--raw', '--no-renames', base, p.tree])).split('\0')
      let rows = ''
      for (let j = 0; j + 1 < raw.length; j += 2) {
        const [, mode, , to] = raw[j]!.split(' ')
        rows += `${mode === '000000' ? '0' : mode} ${to}\t${raw[j + 1]}\0`
      }
      if (rows) await run(['update-index', '--replace', '-z', '--index-info'], rows)
      const mine = [...put, ...gone].filter((x) => ownOf(x) === p).map((x) => x.slice(p.at.length))
      // The rules above them alone, in a folder without links: a name of the container's leads nowhere in it. From an index
      // without its .gitattributes: what that says of filters starts none here.
      const names = mine.toSorted((x, y) => (x < y ? -1 : 1))
      const above = (rule: string) => {
        const at = rule.slice(0, -'.gitignore'.length)
        let lo = 0
        for (let hi = names.length; lo < hi;) {
          const mid = (lo + hi) >> 1
          if (names[mid]! < at) lo = mid + 1
          else hi = mid
        }
        return !!names[lo]?.startsWith(at)
      }
      const rules = (await run(['ls-files', '-s', '-z', '--', ':(glob)**/.gitignore']))
        .split('\0')
        .filter((l) => l.startsWith('100') && above(l.slice(l.indexOf('\t') + 1)))
      if (rules.length) {
        const own = { GIT_INDEX_FILE: join(t, `r${i}`) }
        await run(['update-index', '--add', '-z', '--index-info'], rules.map((l) => `${l}\0`).join(''), own)
        await run([...(await noFilters(p.dir, false)), 'checkout-index', '-a', '-f', '-q'], '', own)
      }
      const no = new Set(
        mine.length
          ? (await run(['check-ignore', '-z', '--stdin'], mine.map((x) => `${x}\0`).join(''))).split('\0')
          : [],
      )
      repos.set(p, { run, list: mine.filter((x) => !no.has(x)) })
    }
    const got = new Map<string, { file: string; runs: boolean }>(),
      trees: Record<string, string> = {}
    const all = new Set([...repos].flatMap(([p, r]) => r.list.map((x) => p.at + x)).filter((x) => put.has(x)))
    const want = [...all].filter((x) => {
      if (bytes + sizes.get(x)! > KEEP_MAX) return (missed.push(x), false)
      bytes += sizes.get(x)!
      return true
    })
    const write = async () => {
      for (const [p, { run, list }] of repos) {
        const has = list.filter((x) => got.has(p.at + x)),
          files = has.map((x) => got.get(p.at + x)!)
        const shas = has.length
          ? (
              await run(
                ['hash-object', '-w', '--no-filters', '--stdin-paths'],
                files.map((f) => `${f.file}\n`).join(''),
              )
            )
              .trim()
              .split('\n')
          : []
        const none = '0'.repeat(p.tree.length)
        const rows = [
          ...list.filter((x) => gone.has(p.at + x) && !put.has(p.at + x)).map((x) => `0 ${none}\t${x}\0`),
          ...has.map((x, i) => `${files[i]!.runs ? '100755' : '100644'} ${shas[i]}\t${x}\0`),
        ]
        if (rows.length) await run(['update-index', '--replace', '-z', '--index-info'], rows.join(''))
        trees[p.at] = (await run(['write-tree'])).trim()
      }
    }
    if (want.length)
      await bring(
        b,
        want,
        2 * KEEP_MAX, // some grew since
        tmp,
        signal,
        async (x, f) => void (typeof f !== 'string' && got.set(x, f)),
        write,
      )
    else await write()
    save({ trees, missed, put: new Set(got.keys()) })
    await b.exec(['sh', '-c', last], { ms: Duration.Minute, signal })
    for (const p of parts) await thin(p, trees[p.at]!)
  } finally {
    await rm(t, { recursive: true, force: true })
  }
}
// The folder of p's own objects, where git writes them: the repository gets none of a container's files.
export function objectsAt(p: Part, dir: string): Part {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return {
    ...p,
    env: { GIT_OBJECT_DIRECTORY: dir, GIT_ALTERNATE_OBJECT_DIRECTORIES: join(gitDirs(p.dir)!.common, 'objects') },
  }
}
// Past a limit, those of tree alone stay there.
async function thin(p: Part, tree: string) {
  const dir = p.env?.GIT_OBJECT_DIRECTORY
  if (!dir) return
  const { stdout } = await runFile(['du', '-sk', dir], { timeoutMs: gitLimits.callMs })
  if (!(Number.parseInt(stdout) > OBJECTS_MAX_KB)) return
  const next = `${dir}.new`
  await rm(next, { recursive: true, force: true })
  await mkdir(join(next, 'pack'), { recursive: true })
  const raw = await git(
    p.dir,
    ['diff-tree', '-r', '-t', '-z', '--raw', '--no-renames', p.tree, tree],
    p.env,
    gitLimits.longMs,
  )
  const ids = raw.split('\0').flatMap((x) => /^:\d+ \d+ \w+ (\w*[1-9a-f]\w*) /.exec(x)?.[1] ?? [])
  const r = await runFile(['git', 'pack-objects', '-q', join(next, 'pack/pack')], {
    ...{ cwd: p.dir, env: p.env!, stdin: [tree, ...ids].map((x) => `${x}\n`).join(''), timeoutMs: gitLimits.longMs },
  })
  if (r.code !== 0) throw new Error(`git pack-objects: ${r.stderr}`)
  await rm(`${dir}.old`, { recursive: true, force: true })
  await rename(dir, `${dir}.old`)
  await rename(next, dir)
  await rm(`${dir}.old`, { recursive: true, force: true })
}
async function put(file: string, root: string, path: string, runs: boolean) {
  const to = join(root, path)
  const was = lstatSync(to, { throwIfNoEntry: false })
  if (was && !was.isFile()) throw new Error(`${path} is a link or a folder here`)
  // No link on the way: it may lead out of the workspace, or into .git.
  let up = root
  for (const part of path.split('/').slice(0, -1)) {
    up = join(up, part)
    if (lstatSync(up, { throwIfNoEntry: false })?.isDirectory() === false)
      throw new Error(`${path} is behind a link or a file here`)
  }
  await mkdir(dirname(to), { recursive: true })
  const next = `${to}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await copyFile(file, next)
    await chmod(next, was ? was.mode & 0o777 : runs ? 0o755 : 0o644)
    await rename(next, to)
  } finally {
    await rm(next, { force: true })
  }
}

// READ's stream.
function frames(s: AsyncIterable<Uint8Array>) {
  const it = s[Symbol.asyncIterator]()
  let left: Uint8Array = new Uint8Array(0)
  const more = async () => {
    const b = await it.next()
    if (b.done) throw new Error('the files did not come whole')
    left = left.length ? Buffer.concat([left, b.value]) : b.value
  }
  return {
    close: async () => void (await it.return?.()),
    async head(): Promise<['f' | 'x' | '-', number]> {
      while (!left.includes(10)) {
        if (left.length > 40) throw new Error('the files came broken')
        await more()
      }
      const i = left.indexOf(10),
        m = /^([fx-]) +(\d+)$/.exec(Buffer.from(left.subarray(0, i)).toString())
      if (!m || Number(m[2]) > MAX_FILE) throw new Error('the files came broken')
      left = left.subarray(i + 1)
      return [m[1] as 'f', Number(m[2])]
    },
    async *body(n: number) {
      while (n > 0) {
        if (!left.length) await more()
        const b = left.subarray(0, n)
        left = left.subarray(b.length)
        n -= b.length
        yield b
      }
    },
  }
}
