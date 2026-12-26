// The files of a workspace's sandbox (sessions-sandbox.ts): what goes in (the workspace as git sees it, never a login, a
// key or .git) and what comes out (take). They go in as the difference of two git trees: the one it has and a snapshot of
// now.
import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { git, gitLimits, snapshot, tryGit } from './git.ts'
import { runFile } from './proc.ts'
import { type SandboxEngine, sha } from './sandbox-docker.ts'

const SEND_MS = 10 * 60_000
const MAX_TAKE = 5 << 20 // bytes of one file taken out

// Files that hold a secret by their name. One that HEAD has goes in as HEAD has it: the repository shows that already.
const SECRET =
  /^(\.env(\..*)?|.*\.env|\.envrc|\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials.*\.json|.*\.tfvars|.*\.tfstate.*|.*\.(pem|key|p8|p12|pfx|jks|keystore)|id_(rsa|ed25519).*)$/i
export const secret = (path: string) =>
  SECRET.test(basename(path)) || /(^|\/)(\.(aws|ssh)\/|\.docker\/config\.json$|\.kube\/config$)/i.test(path)
// What the project's setup installs from: another one of them runs setup again.
const LOCKS =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock|Pipfile\.lock|requirements[^/]*\.txt|Gemfile\.lock|composer\.lock|mix\.lock|gradle\.lockfile|packages\.lock\.json|pubspec\.lock|Package\.resolved)$/

// A repository of the workspace: its folder in the sandbox ('' the workspace's own), and its files now.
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

// A repository's files in the sandbox go from one tree to another; from null: it has none.
export async function send(
  e: Pick<SandboxEngine, 'exec'>,
  name: string,
  p: Part,
  from: string | null,
  tmp: string,
  signal: AbortSignal,
) {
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
    const r = await e.exec(name, argv, { stdin, ms: SEND_MS, signal })
    if (r.code !== 0) throw new Error(`the workspace's files did not get into the sandbox (${what}): ${r.output}`)
  }
  if (from !== null)
    await into('rm', ['sh', '-c', 'xargs -0 rm -rf --'], new Blob([all.map((x) => `${p.at}${x}\0`).join('')]))
  if (!put.length) return
  const t = await mkdtemp(join(tmp, 'sandbox-'))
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
    // Each top name, not ".": the sandbox's user may not change its own root folder.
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
// A file that the command made, into the workspace. The sandbox's word is not trusted: its bytes alone are used.
export async function take(e: SandboxEngine, name: string, dir: string, path: string) {
  const root = realpathSync(dir),
    to = join(root, path)
  const lst = (f: string) => {
    try {
      return lstatSync(f)
    } catch {
      return null
    }
  }
  const was = lst(to)
  if (was && !was.isFile()) throw new Error(`${path} is a link or a folder here`)
  // No link on the way: it may lead out of the workspace, or into .git.
  for (let up = dirname(to); up !== root; up = dirname(up))
    if (lst(up)?.isDirectory() === false) throw new Error(`${path} is behind a link or a file here`)
  const script =
    '[ ! -L "$1" ] && [ -f "$1" ] || { echo "no such file"; exit 1; }; [ "$(wc -c <"$1")" -le "$2" ] || { echo "too large"; exit 1; }; echo ok; base64 "$1"'
  const r = await e.exec(name, ['sh', '-c', script, 'sh', path, String(MAX_TAKE)], { ms: 60_000, keep: MAX_TAKE * 2 })
  if (r.code !== 0 || !r.output.startsWith('ok\n')) throw new Error(`${path}: ${r.output.trim() || 'not read'}`)
  await mkdir(dirname(to), { recursive: true })
  const half = `${to}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(half, Buffer.from(r.output.slice(3), 'base64'), {
      flag: 'wx',
      mode: (was?.mode ?? 0o644) & 0o777,
    })
    await rename(half, to)
  } finally {
    await rm(half, { force: true })
  }
}
