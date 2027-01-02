// Git as hostd runs it: the process and its limits, worktrees, checkpoints, diffs and signing.
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { copyFile, mkdtemp, rm, stat, utimes } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

import { Duration } from '../lib/time.ts'
import type { DiffCommit, DiffStat, GitSigning } from '../protocol.ts'
export { originKey } from '../protocol.ts'
import { limits } from './limits.ts'
import { runFile } from './proc.ts'

// A commit id in hex (sha-1 or sha-256).
export const GIT_SHA = /^[0-9a-f]{40,64}$/
// The env of every git call over the network: the host's env layer, and nothing that waits for a human: no credential
// prompt, ssh in batch mode.
export const netEnv = (env: Record<string, string> = {}) => ({
  ...env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: 'echo',
  GIT_SSH_COMMAND: env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes',
})
// A git call's cap: short (30 s) for most quick calls, call (60 s) for the longer ones, long (10 min) for a clone, a
// worktree add or a restore's fetch. Each site keeps the cap it had.
export const gitLimits = { shortMs: 30_000, callMs: 1 * Duration.Minute, longMs: 10 * Duration.Minute }
export async function git(
  dir: string,
  args: string[],
  env: Record<string, string> = {},
  timeoutMs?: number,
): Promise<string> {
  const { code, stdout, stderr } = await runFile(['git', ...args], { cwd: dir, env, timeoutMs })
  // stderr raw: a trim before redaction could cut a secret's edge off its match; callers trim once redacted.
  if (code !== 0)
    throw new Error(`git ${args[0]}: ${stderr.trim() ? stderr : code === null ? 'killed' : `exit ${code}`}`)
  return stdout
}

export const tryGit = (dir: string, args: string[], env: Record<string, string> = {}, timeoutMs?: number) =>
  git(dir, args, env, timeoutMs).then(
    (s) => s.trim(),
    () => null,
  )

// git in dir where the exit code and stderr matter; tryGit where only stdout does.
export const gitRun = (dir: string, args: string[], env: Record<string, string>) =>
  runFile(['git', ...args], { cwd: dir, env, timeoutMs: gitLimits.callMs })

// NUL-separated git output, untrimmed (a name may end in a space); null outside git or without a HEAD. -z goes right
// after the command: after a -- it is a pathspec.
export const gitNames = (dir: string, [cmd, ...args]: [string, ...string[]]) =>
  git(dir, [cmd, '-z', ...args])
    .then((o) => o.split('\0').filter(Boolean))
    .catch(() => null)

// git.signing: read from the home dir (system and global config). env: tests point GIT_CONFIG_GLOBAL elsewhere.
export async function gitSigning(env: Record<string, string> = {}): Promise<GitSigning> {
  const get = (...k: string[]) =>
    git(homedir(), ['config', ...k], env).then(
      (s) => s.trim() || null,
      () => null,
    )
  return {
    on: (await get('--type=bool', '--get', 'commit.gpgsign')) === 'true',
    format: (await get('--get', 'gpg.format')) ?? 'openpgp',
    key: await get('--get', 'user.signingkey'),
  }
}

// dir's own git dir (HEAD, index, FETCH_HEAD, a merge's files) and the common one (config, info, worktrees), read from
// its .git as git does: these paths are asked all the time, and a spawn costs ~10 ms. null: dir is no checkout's top.
export function gitDirs(dir: string): { own: string; common: string } | null {
  try {
    const dot = resolve(dir, '.git')
    const link = statSync(dot).isDirectory() ? dot : /^gitdir: (.+)$/m.exec(readFileSync(dot, 'utf8'))?.[1]
    if (!link) return null
    const own = resolve(dir, link) // a relative link is the dir's
    if (!existsSync(join(own, 'HEAD'))) return null
    const up = join(own, 'commondir')
    return { own, common: existsSync(up) ? resolve(own, readFileSync(up, 'utf8').trim()) : own }
  } catch {
    return null
  }
}
export const toplevel = (dir: string) => tryGit(dir, ['rev-parse', '--show-toplevel'])

// The refs below are read from git's files: hostd asks for them on each status, turn and factory step, and a spawn for
// each was a third of its git calls. git itself answers for a reftable repo and for a dir that is no checkout's top.
const text = (f: string) => {
  try {
    return readFileSync(f, 'utf8')
  } catch {
    return null // missing, or the dir of refs under it
  }
}
const files = (dir: string) => {
  const d = gitDirs(dir)
  return d && !existsSync(join(d.common, 'reftable')) ? d : null
}
// HEAD is a checkout's own; refs/heads, refs/remotes and refs/tags are the repo's.
const refText = (d: { own: string; common: string }, ref: string) =>
  text(join(ref === 'HEAD' ? d.own : d.common, ref))?.trimEnd() ?? null

// The full ref that ref (HEAD, refs/remotes/<o>/HEAD) points to; null: detached, or no such ref.
export async function symRef(dir: string, ref: string): Promise<string | null> {
  const d = files(dir)
  if (!d) return tryGit(dir, ['symbolic-ref', '-q', ref])
  return /^ref: (.+)$/.exec(refText(d, ref) ?? '')?.[1] ?? null
}

// What ref (HEAD or a full ref) points at; null: no such ref. A loose file wins over packed-refs, as in git: a pack
// writes the packed copy before it deletes the file.
export async function refSha(dir: string, ref: string): Promise<string | null> {
  const d = files(dir)
  if (!d || ref.includes('..')) return tryGit(dir, ['rev-parse', '-q', '--verify', ref])
  const t = refText(d, ref)
  const to = /^ref: (.+)$/.exec(t ?? '')?.[1]
  if (to) return refSha(dir, to)
  if (t && GIT_SHA.test(t)) return t
  return (
    new RegExp(`^([0-9a-f]+) ${RegExp.escape(ref)}$`, 'm').exec(text(join(d.common, 'packed-refs')) ?? '')?.[1] ?? null
  )
}
export const head = (dir: string) => refSha(dir, 'HEAD')
export const hasRef = async (dir: string, ref: string) => (await refSha(dir, ref)) !== null

// Names from params or from GitHub are a trust boundary: no option-looking or non-branch names reach git.
export async function checkBranch(repo: string, b: unknown) {
  if (typeof b !== 'string' || b.startsWith('-') || (await tryGit(repo, ['check-ref-format', '--branch', b])) !== b) {
    throw new Error(`invalid branch name ${JSON.stringify(b)}`)
  }
  return b
}

// One at a time per repo: an add and a list read every other worktree's admin dir, and die on one that a concurrent add
// has made but not yet filled ("failed to read .git/worktrees/<x>/commondir").
const reading = new Map<string, Promise<unknown>>()
function oneAtATime<T>(repo: string, f: () => Promise<T>) {
  const run = (reading.get(repo) ?? Promise.resolve()).catch(() => {}).then(f)
  reading.set(repo, run)
  void run.finally(() => reading.get(repo) === run && reading.delete(repo)).catch(() => {})
  return run
}
// A repo's directory name, as its worktree dirs start: the leading dots gone.
export const repoDir = (path: string) => basename(path).replace(/^\.+/, '')
// Returns whether the branch was created (true) or an existing one adopted (false). A new branch starts at
// startRef, tracking it unless track is false, else at HEAD.
export const worktreeAdd = (repo: string, dir: string, branch: string, startRef?: string, track = true) =>
  oneAtATime(repo, async () => {
    const exists = await hasRef(repo, `refs/heads/${branch}`)
    // Capped: a hook or a filter (LFS) that hangs would hold every later add in this repo.
    await git(
      repo,
      exists
        ? ['worktree', 'add', dir, branch]
        : startRef
          ? ['worktree', 'add', track ? '--track' : '--no-track', '-b', branch, dir, startRef]
          : ['worktree', 'add', '-b', branch, dir],
      {},
      gitLimits.longMs,
    )
    return !exists
  })
// "worktree <dir>\nHEAD <sha>\nbranch refs/heads/<b>" per worktree, blank-line separated.
export const worktreeList = (repo: string) => oneAtATime(repo, () => git(repo, ['worktree', 'list', '--porcelain']))

export const worktreeRemove = (repo: string, dir: string) => git(repo, ['worktree', 'remove', '--force', dir])

// A worktree of ref with no branch (the repo's own checkout untouched), outside worktreeAdd's queue; false: git refused.
const worktreeDetach = async (repo: string, dir: string, ref: string, env: Record<string, string> = {}) =>
  (await tryGit(repo, ['worktree', 'add', '-q', '--detach', dir, ref], env, 2 * Duration.Minute)) !== null

// sha checked out on its own, detached, for f: the project's own checkout is never touched. null: not checked out.
export async function detached<T>(
  dir: string,
  sha: string,
  env: Record<string, string>,
  f: (wt: string) => Promise<T>,
) {
  const wt = mkdtempSync(join(tmpdir(), 'duckdock-release-'))
  try {
    return (await worktreeDetach(dir, wt, sha, env)) ? await f(wt) : null
  } finally {
    await tryGit(dir, ['worktree', 'remove', '--force', wt], env, gitLimits.callMs)
  }
}

export async function removeCheckpoints(dir: string, session: string) {
  const refs = await tryGit(dir, ['for-each-ref', '--format=%(refname)', `refs/duckdock-checkpoints/${session}-*`])
  for (const r of refs?.split('\n').filter(Boolean) ?? []) await git(dir, ['update-ref', '-d', r])
}

// The merge, rebase, cherry-pick or revert under way, by the file git keeps while it is.
const OPS = [
  ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'],
  ['MERGE_HEAD', 'merge'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
] as const
const opIn = (gitDir: string) => OPS.find(([f]) => existsSync(join(gitDir, f)))?.[1] ?? null
const midOp = (gitDir: string) => !!opIn(gitDir)
export const gitOp = async (dir: string) => {
  const gitDir = gitDirs(dir)?.own ?? (await tryGit(dir, ['rev-parse', '--absolute-git-dir']))
  return gitDir ? opIn(gitDir) : null
}
export const gitBusy = async (dir: string) => !!(await gitOp(dir))

// Tree of the current state (tracked + untracked, honoring .gitignore) built in a temp index, so
// HEAD, the real index and files stay untouched. null outside git or while a merge/rebase runs.
// tmpRoot is hostd's <home>/tmp, wiped at start: a killed hostd can't run the finally.
// but: a file that it names is in the tree as HEAD has it, or not at all; held: those that differ from here.
export async function snapshot(
  dir: string,
  tmpRoot: string,
  timeoutMs?: number,
  but?: (path: string) => boolean,
): Promise<{ tree: string; head: string | null; held: string[] } | null> {
  // Every git here is a process spawn (~10 ms on macOS): HEAD is read alongside the add.
  const gitDir = gitDirs(dir)?.own ?? (await tryGit(dir, ['rev-parse', '--absolute-git-dir']))
  if (!gitDir || midOp(gitDir)) return null
  const tmp = await mkdtemp(join(tmpRoot, 'index-'))
  try {
    const env = { GIT_INDEX_FILE: join(tmp, 'index') }
    const indexPath = join(gitDir, 'index')
    if (existsSync(indexPath)) {
      // Seed: fast stat cache. With the index's own time: git reads again a file as young as its index, and a later
      // time hides an edit of the same size in the second of the checkout.
      const { mtimeMs } = await stat(indexPath)
      await copyFile(indexPath, env.GIT_INDEX_FILE)
      await utimes(env.GIT_INDEX_FILE, Math.floor(mtimeMs / 1000), Math.floor(mtimeMs / 1000))
    }
    const held: string[] = []
    const add = async () => {
      await git(dir, ['add', '-A', '--', '.'], env, timeoutMs)
      if (but) {
        const raw = await git(dir, ['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '-z'], env, timeoutMs)
        const f = raw.split('\0')
        let back = '' // mode 000000 takes the path out
        for (let i = 0; i + 1 < f.length; i += 2) {
          const [mode, now, sha] = f[i]!.slice(1).split(' '),
            path = f[i + 1]!
          if (now === '000000' || !but(path)) continue
          back += `${mode} ${sha}\t${path}\0`
          held.push(path)
        }
        const put = ['git', 'update-index', '-z', '--index-info']
        const r = back ? await runFile(put, { cwd: dir, env, stdin: back, timeoutMs }) : null
        if (r && r.code !== 0) throw new Error(`git update-index: ${r.stderr}`)
      }
      return git(dir, ['write-tree'], env, timeoutMs)
    }
    const [tree, h] = await Promise.all([add(), head(dir)])
    return { tree: tree.trim(), head: h, held }
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

const ident = {
  GIT_AUTHOR_NAME: 'duckdock',
  GIT_AUTHOR_EMAIL: 'duckdock@noreply',
  GIT_COMMITTER_NAME: 'duckdock',
  GIT_COMMITTER_EMAIL: 'duckdock@noreply',
}

// Saves refs/duckdock-checkpoints/<name>; returns the commit, or null when skipped. snap: one taken already.
export async function checkpoint(
  dir: string,
  name: string,
  tmpRoot: string,
  snap?: Awaited<ReturnType<typeof snapshot>>,
): Promise<string | null> {
  snap ??= await snapshot(dir, tmpRoot)
  if (!snap) return null
  const parent = snap.head ? ['-p', snap.head] : []
  const commit = (await git(dir, ['commit-tree', snap.tree, ...parent, '-m', `checkpoint:${name}`], ident)).trim()
  await git(dir, ['update-ref', `refs/duckdock-checkpoints/${name}`, commit])
  return commit
}

const empty = { patch: '', stat: [] as DiffStat[] }

// at: the repository's folder in its task ("api/"), which then leads each path; "" for a workspace of its own.
export async function diffRange(dir: string, from: string, to: string, at = '') {
  // One run: the numstat, an empty field, then the patch (-z leaves the patch as it is). Beside it, the two trees
  // (protocol.ts DiffSides): workspace.blob reads the lines around a change from them.
  const [out, trees] = await Promise.all([
    git(dir, [
      'diff',
      '-M',
      '--no-ext-diff',
      '--numstat',
      '-z',
      '--patch',
      ...(at ? [`--src-prefix=a/${at}`, `--dst-prefix=b/${at}`] : []),
      from,
      to,
    ]),
    tryGit(dir, ['rev-parse', `${from}^{tree}`, `${to}^{tree}`]),
  ])
  const [tf, tt] = trees?.split('\n') ?? []
  // -z: "added\tremoved\tpath\0", or for a rename "added\tremoved\t\0old\0new\0"; stat names the new path. No path is
  // empty, so the first "\0\0" ends the numstat.
  const cut = out.indexOf('\0\0'),
    numstat = cut < 0 ? out : out.slice(0, cut + 1),
    patch = cut < 0 ? '' : out.slice(cut + 2)
  const f = numstat.split('\0')
  const stat: DiffStat[] = []
  for (let i = 0; i < f.length - 1; i++) {
    const [added, removed, ...rest] = f[i]!.split('\t'),
      path = rest.join('\t')
    const n = { added: Number(added) || 0, removed: Number(removed) || 0 }
    if (path) stat.push({ path: at + path, ...n })
    else stat.push({ path: at + f[(i += 2)]!, from: at + f[i - 1]!, ...n })
  }
  // A file too large, or past the total: its header only. Part i is stat[i] (client/changes.ts changedFiles).
  // ponytail: files keep git's order, so the ones past the total are whichever come last.
  let total = 0
  const parts = patch
    .split(/^(?=diff --git )/m)
    .filter((p) => p.startsWith('diff --git '))
    .map((p, i) => {
      if (p.length <= limits.diffFileBytes && (total += p.length) <= limits.diffBytes) return p
      const hunk = p.search(/^@@/m)
      if (hunk < 0) return p // no hunks (binary, a pure rename): its header is all it has
      if (stat[i]) stat[i]!.cut = true
      return p.slice(0, hunk)
    })
  return { patch: parts.join(''), stat, ...(tf && tt && { sides: { from: tf, to: tt } }) }
}

// base vs current state, including untracked files.
export async function diffWorking(dir: string, base: string | null, tmpRoot: string, at?: string) {
  if (!base) return empty
  const snap = await snapshot(dir, tmpRoot)
  return snap ? diffRange(dir, base, snap.tree, at) : empty
}

// diffWorking's files, without the patch (a live count reads them after each edit): numstat, no rename detection;
// null where it has none to take (mid merge/rebase). The snapshot gives up after 10 s.
export async function statWorking(dir: string, base: string, tmpRoot: string): Promise<DiffStat[] | null> {
  const snap = await snapshot(dir, tmpRoot, 10_000)
  if (!snap) return null
  return (await git(dir, ['diff', '--no-ext-diff', '--numstat', '-z', base, snap.tree]))
    .split('\0')
    .filter(Boolean)
    .map((l) => {
      const [a, r, ...p] = l.split('\t')
      return { path: p.join('\t'), added: Number(a) || 0, removed: Number(r) || 0 } // binary: "-"
    })
}

// diffWorking's line totals, without the patch; null where it has none to take (mid merge/rebase).
export async function diffSize(dir: string, base: string, tmpRoot: string) {
  const snap = await snapshot(dir, tmpRoot)
  if (!snap) return null
  let added = 0,
    removed = 0
  for (const l of (await git(dir, ['diff', '-M', '--no-ext-diff', '--numstat', base, snap.tree])).split('\n')) {
    const [a, r] = l.split('\t')
    added += Number(a) || 0 // binary: "-"
    removed += Number(r) || 0
  }
  return { added, removed }
}

// One commit against its parent (a root commit: against the empty tree).
// ponytail: the empty tree's sha1; a sha256 repo's root commit fails, git hash-object -t tree if one shows up.
export async function diffCommit(dir: string, sha: string) {
  return diffRange(
    dir,
    (await tryGit(dir, ['rev-parse', '-q', '--verify', `${sha}^`])) ?? '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    sha,
  )
}

// Commits of HEAD, newest first: since base (exclusive), else the last n. at: the commit time; wrote: the author's, which a
// rebase keeps.
export async function logOf(dir: string, base: string | null, n: number) {
  const out = await tryGit(dir, [
    'log',
    '-z',
    '--format=%H%x1f%ct%x1f%at%x1f%s',
    '-n',
    String(n),
    base ? `${base}..HEAD` : 'HEAD',
  ])
  return (out?.split('\0').filter(Boolean) ?? []).map((l) => {
    const [sha, at, wrote, ...subject] = l.split('\x1f')
    return { sha: sha!, at: Number(at) * 1000, wrote: Number(wrote) * 1000, subject: subject.join(' ') }
  })
}
export const commitsOf = async (dir: string, base: string | null, n: number): Promise<DiffCommit[]> =>
  (await logOf(dir, base, n)).map(({ wrote: _, ...c }) => c)

// HEAD's commits on no branch of the remote; null: nothing was ever fetched from it.
export async function unpushed(dir: string, remote: string) {
  if (!(await tryGit(dir, ['for-each-ref', '--count=1', '--format=%(refname)', `refs/remotes/${remote}`]))) return null
  const out = await tryGit(dir, ['rev-list', '-n', '50', 'HEAD', '--not', `--remotes=${remote}`])
  return new Set(out?.split('\n').filter(Boolean))
}

// The commits made in this worktree since then (unix seconds), each with its time, newest first, as HEAD's reflog
// names them: "<action>: <subject>". Its other entries came from elsewhere (a checkout, a fast-forward, a rebase's start, reset and
// finish).
// shortcut: they last as long as the reflog (90 days, the worktree's life); store them at a turn's end if old turns matter.
async function madeSince(dir: string, then: number) {
  const log = await tryGit(dir, ['log', '-g', '--date=unix', '--format=%H %gd %gs', 'HEAD'])
  return new Map(
    (log ?? '').split('\n').flatMap((l) => {
      const [, sha, at, act = '', rest = ''] = /^(\w+) HEAD@\{(\d+)\} (.*?)(?:: (.*))?$/.exec(l) ?? []
      const made =
        (/^(commit|cherry-pick|revert|am)( \([a-z-]+\))?$/.test(act) && rest !== 'fast-forward')
        || /\((?!start|reset|finish|abort)[a-z-]+\)$/.test(act)
        || rest.startsWith('Merge made by')
      return sha && made && Number(at) >= then ? [[sha, Number(at)] as const] : []
    }),
  )
}

// Tree from with what changed from commit was to commit c; null: a conflict.
const mergeTree = (dir: string, was: string, from: string, c: string) =>
  tryGit(dir, ['merge-tree', '--write-tree', `--merge-base=${was}`, from, c])

// Tree from with a line of commits on top of was; one that conflicts stays out. Halves, so a long line takes few merges.
async function replay(dir: string, from: string, was: string, line: string[]): Promise<string> {
  const tree = await mergeTree(dir, was, from, line.at(-1)!)
  if (tree || line.length === 1) return tree ?? from
  const half = line.length >> 1
  const first = await replay(dir, from, was, line.slice(0, half))
  return replay(dir, first, line[half - 1]!, line.slice(half))
}

// Whether commit c, on parent, is what a forge made of one of these commits: its branch squashed (their merge has c's
// tree) or the commit itself rebased. A commit that has c already is no source of it.
async function landedAs(dir: string, c: string, parent: string, mine: string[]) {
  if (!mine.length) return false
  const [tree, after] = await Promise.all([
    tryGit(dir, ['rev-parse', `${c}^{tree}`]),
    tryGit(dir, ['rev-list', '--ancestry-path', ...mine, `^${c}`]),
  ])
  const has = new Set(after?.split('\n'))
  const pairs = mine.filter((m) => !has.has(m)).map((m) => `${parent} ${m}\n${m}^ -- ${parent} ${m}\n`)
  const { stdout } = await runFile(['git', 'merge-tree', '--write-tree', '--stdin'], {
    cwd: dir,
    stdin: pairs.join(''),
    timeoutMs: gitLimits.shortMs,
  })
  return !!tree && stdout.includes(`1\0${tree}\0`) // "1": a merge with no conflict
}

// The files that each commit of a git log range changes.
async function filesOf(dir: string, range: string[]) {
  const log = await tryGit(dir, [
    'log',
    '-c',
    '--no-show-signature',
    '--no-renames',
    '--name-only',
    '--format=%x01%H',
    ...range,
  ])
  return new Map(
    (log ?? '')
      .split('\x01')
      .slice(1)
      .map((x) => {
        const [c, ...files] = x.split('\n').filter(Boolean)
        return [c!, files] as const
      }),
  )
}

// Checkpoint a (a ref) with what the base brought in until HEAD was hy (a rebase or merge onto a moved base): a diff from
// it counts the turn's own edits only. A checkpoint's parent is HEAD when it was taken. base: the base branch's refs
// here, asked only once HEAD moved; none, a base that did not move, or a conflict: a itself. A commit that the turn made
// stays its own once the base has it (DD-253), squashed too (DD-254).
// ponytail: a conflict counts the base's commits too (on top of the turn's landed ones: that commit alone); resolve it by
// hand only if it shows up.
export async function pastBase(dir: string, a: string, hy: string | null, base: () => Promise<string[]>) {
  const [then, hx] = (await tryGit(dir, ['show', '-s', '--format=%ct %P', a]))?.split(' ') ?? []
  const refs = hx && hy && hx !== hy ? await base() : []
  const at = refs.length ? await tryGit(dir, ['merge-base', hy!, ...refs]) : null
  // parents come first
  const log =
    at && (await tryGit(dir, ['rev-list', '--topo-order', '--reverse', '--timestamp', '--parents', at, `^${hx}`]))
  if (!log) return a
  const made = await madeSince(dir, Number(then))
  const own = new Set(made.keys())
  // shortcut: the 20 newest commits; compare patch ids if turns make more after the landed one
  const mine = [...own].slice(0, 20)
  // only a commit whose files the turn's branch all changed can be that branch: the merges that tell cost more.
  // shortcut: a file that the base renamed meanwhile fails this; map the base's renames if it shows up
  const [theirs, ours] = mine.length
    ? await Promise.all([filesOf(dir, [at, `^${hx}`]), filesOf(dir, [...mine, hx!, `^${at}`])])
    : []
  const branch = new Set([...(ours?.values() ?? [])].flat())
  const maybe = (c: string) => {
    const files = theirs?.get(c)
    return !!files?.length && files.every((f) => branch.has(f))
  }
  const over = new Set<string>() // the turn's commits here and what is on top of them
  const tips = new Set<string>() // the newest of the others: several, where a merge that joined them is over
  const later: { was: string; line: string[] }[] = [] // the others' on top of the turn's
  for (const l of log.split('\n').filter(Boolean)) {
    const [time, c, ...parents] = l.split(' ')
    const [was, second] = parents
    if (
      was
      && !second
      && !own.has(c!)
      && Number(time) >= Number(then)
      && maybe(c!)
      && (await landedAs(
        dir,
        c!,
        was,
        mine.filter((m) => made.get(m)! <= Number(time)), // a later one is a copy of c, not its source
      ))
    )
      own.add(c!)
    if (own.has(c!)) over.add(c!)
    else if (parents.some((x) => over.has(x))) {
      over.add(c!)
      if (was && !second) {
        const run = later.at(-1)
        if (run?.line.at(-1) === was) run.line.push(c!)
        else later.push({ was, line: [c!] })
      }
    } else {
      for (const x of parents) tips.delete(x)
      tips.add(c!)
    }
  }
  let from = a
  const done = [hx!] // what from has already: a commit that two tips share comes in once
  for (const tip of tips) {
    const was = await tryGit(dir, ['merge-base', tip, ...done])
    const tree = was && (await mergeTree(dir, was, from, tip))
    if (!tree) return a
    from = tree
    done.push(tip)
  }
  for (const { was, line } of later) from = await replay(dir, from, was, line)
  return from
}

// Checkpoint from to checkpoint to, less what the base brought in between (pastBase).
export async function diffRefs(
  dir: string,
  from: string,
  to: string,
  base = async (): Promise<string[]> => [],
  at?: string,
) {
  const a = `refs/duckdock-checkpoints/${from}`,
    b = `refs/duckdock-checkpoints/${to}`
  const sha = (r: string) => tryGit(dir, ['rev-parse', '-q', '--verify', r])
  const [x, y] = await Promise.all([sha(a), sha(b)])
  if (!x || !y) return empty
  return diffRange(dir, await pastBase(dir, a, await sha(`${b}^`), base), b, at)
}

const isUrl = (u: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(u)
// origin as others may see it: an http(s) URL's user and password (a token) dropped, any other URL's password.
export function cleanOrigin(url: string): string | null {
  if (!isUrl(url)) return url
  try {
    const x = new URL(url)
    if (x.protocol === 'http:' || x.protocol === 'https:') x.username = ''
    x.password = ''
    return x.href
  } catch {
    return null
  }
}
