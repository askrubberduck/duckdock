// The files of a workspace's container (sessions-box.ts): what goes in (the workspace as git sees it, never a login, a
// key or .git; the .env files only where the human runs his own code), and what a command made that comes out (take).
// They go in as the difference of two git trees: the one it has and a snapshot of now.
import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, open, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import type { BoxAt } from './box-ask.ts'
import { sha } from './box-docker.ts'
import { git, gitLimits, snapshot, tryGit } from './git.ts'
import { treePath } from './path.ts'
import { runFile } from './proc.ts'

const SEND_MS = 10 * 60_000
const MAX_FILE = 200 << 20 // bytes of one file taken out
const MAX_TAKE = 2 * 2 ** 30 // and of all
const MAX_NAMES = 4 << 20 // bytes of their names

// Files that hold a secret by their name. One that HEAD has goes in as HEAD has it: the repository shows that already.
const SECRET =
  /^(\.env(\..*)?|.*\.env|\.envrc|\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials.*\.json|.*\.tfvars|.*\.tfstate.*|.*\.(pem|key|p8|p12|pfx|jks|keystore)|id_(rsa|ed25519).*)$/i
export const secret = (path: string) =>
  SECRET.test(basename(path)) || /(^|\/)(\.(aws|ssh)\/|\.docker\/config\.json$|\.kube\/config$)/i.test(path)
// What the project's setup installs from: another one of them runs setup again.
const LOCKS =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock|Pipfile\.lock|requirements[^/]*\.txt|Gemfile\.lock|composer\.lock|mix\.lock|gradle\.lockfile|packages\.lock\.json|pubspec\.lock|Package\.resolved)$/

// A repository of the workspace: its folder in the container ('' the workspace's own), and its files now.
export type Part = { dir: string; at: string; tree: string }
// null: a merge or a rebase is under way there. held: the files that it has not as they are here (secret).
export const treeOf = (dir: string, tmp: string) => snapshot(dir, tmp, gitLimits.longMs, secret)

// The lock files of a tree, as one word.
export async function locksOf(repo: string, tree: string) {
  const all = await git(repo, ['ls-tree', '-r', '-z', tree], {}, gitLimits.callMs)
  return sha(all.split('\0').filter((l) => LOCKS.test(l.slice(l.indexOf('\t') + 1))))
}
// What the repository keeps encrypted (git-crypt) stays so: of its filters only LFS's runs.
async function noFilters(repo: string) {
  const all = (await tryGit(repo, ['config', '--name-only', '--get-regexp', '^filter\\..*\\.(smudge|process)$'])) ?? ''
  const names = new Set(all.split('\n').flatMap((l) => /^filter\.(.+)\.\w+$/.exec(l)?.[1] ?? []))
  names.delete('lfs')
  return [...names].flatMap((n) => ['smudge=', 'process=', 'required=false'].flatMap((x) => ['-c', `filter.${n}.${x}`]))
}
export const hasTree = async (repo: string, tree: string) => (await tryGit(repo, ['cat-file', '-t', tree])) === 'tree'

// A repository's files in the container go from one tree to another; from null: it has none.
export async function send(b: Pick<BoxAt, 'exec'>, p: Part, from: string | null, tmp: string, signal: AbortSignal) {
  const base = from ?? (await git(p.dir, ['hash-object', '-t', 'tree', '/dev/null'])).trim()
  if (base === p.tree) return
  const raw = await git(p.dir, ['diff-tree', '-r', '-z', '--raw', '--no-renames', base, p.tree], {}, gitLimits.callMs)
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
      env = { GIT_INDEX_FILE: join(t, 'index') }
    mkdirSync(join(files, p.at), { recursive: true })
    await git(p.dir, ['read-tree', p.tree], env, gitLimits.callMs)
    const only = await noFilters(p.dir)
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
    const r = await b.exec(['sh', '-c', ENVS, 'sh', ...names], { stdin, ms: 60_000, signal })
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
  const list = [...all],
    root = realpathSync(dir)
  const src = frames(await b.out(['sh', '-c', READ, 'sh'], new Blob([list.map((x) => `./${x}\0`).join('')]), signal))
  const half = await mkdtemp(join(tmp, 'take-'))
  let left = MAX_TAKE
  try {
    for (const [i, path] of list.entries()) {
      const [kind, size] = await src.head()
      if (kind === '-') {
        refused.push(`${path}: ${size ? `larger than ${MAX_FILE >> 20} MB` : 'a link, or not to be read'}`)
        continue
      }
      if ((left -= size) < 0) throw new Error('the files are larger than 2 GB in all')
      const file = join(half, String(i)),
        w = await open(file, 'wx', 0o600)
      try {
        for await (const x of src.body(size)) await w.writeFile(x)
      } finally {
        await w.close()
      }
      await put(file, root, path, kind === 'x').then(
        () => taken.push(path),
        (e: unknown) => refused.push(said(e)),
      )
      await rm(file, { force: true })
    }
  } catch (e) {
    refused.push(signal.aborted ? 'the other files did not come in time' : said(e))
  } finally {
    await src.close()
    await rm(half, { recursive: true, force: true })
  }
  return { taken, refused }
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
