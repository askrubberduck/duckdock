// What a command changed in its environment on another host (lend-service.ts), back into the project. The source goes
// first: a file comes back only if nobody changed it here since the command's files went there, else it is a conflict
// and its other version lies aside. The environment's word is not trusted: a path is checked before it is used, and a
// name never reaches the disk before that.
import { createReadStream, lstatSync, readdirSync, readlinkSync, realpathSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, open, readFile, rename, rm, rmdir, symlink, unlink } from 'node:fs/promises'
import { basename, dirname, join, normalize } from 'node:path'

import { git, gitLimits } from './git.ts'
import { treePath } from './path.ts'
import { runFile } from './proc.ts'
import type { SandboxEngine } from './sandbox-docker.ts'
import { type Part, secret, treeOf } from './sandbox-files.ts'

const MAX_LIST = 32 << 20 // bytes of the names
const MAX_FILE = 200 << 20
const MS = 10 * 60_000

export type LendFiles = Pick<SandboxEngine, 'exec'> & {
  // What argv writes, as it comes; a failure or a cut throws.
  out(name: string, argv: string[], stdin: Blob, signal: AbortSignal): Promise<AsyncIterable<Uint8Array>>
}
export type Brought = {
  back: string[]
  conflicts: string[] // the files stay as they are here; what came lies in aside, but a file deleted there
  refused: string[]
  tree: string // what the environment has now that a send need not repeat (sandbox-files.ts send's from)
}

const STAMP = '"$HOME/.duckdock-start"',
  NAMES = '"$HOME/.duckdock-names"'
// The files' names, one a line: a line end in a name is \\1 there.
const names = (at: string, but = '') =>
  `find ${at} ${but} \\( -name .git -o -name node_modules \\) -prune -o \\( -type f -o -type l \\) -print0 | tr '\\n\\0' '\\1\\n' | LC_ALL=C sort`
// Before the command. A changed file is told by the time of its last change (ctime), which no program sets back, and a
// moved one, whose time stays, by its new name. BusyBox's find reads no ctime: its stat does, in whole seconds.
export async function mark(e: LendFiles, name: string, signal: AbortSignal) {
  const cmd = `${names('.')} >${NAMES}
if find / -maxdepth 0 -cnewer / >/dev/null 2>&1; then sleep 0.05; else sleep 1.1; fi; touch ${STAMP}; sleep 0.05`
  const r = await e.exec(name, ['sh', '-c', cmd], { ms: 60_000, signal })
  if (r.code !== 0) throw new Error(`the environment did not get ready: ${r.output}`)
}
// The .env files, which git does not send: from the disk, never through git's objects. They go anew each time (on false:
// none), and what the last time brought goes away first: so before send, which may bring one that is git's by now. The folders that git ignores whole are not searched.
const ENVS = `list="$HOME/.duckdock-env"; [ ! -f "$list" ] || xargs -0 rm -f -- <"$list"; rm -f "$list"
[ $# = 0 ] || { printf '%s\\0' "$@" >"$list" && tar -xf -; }`
export async function sendEnv(
  e: LendFiles,
  name: string,
  parts: Part[],
  o: { on: boolean; tmp: string; signal: AbortSignal },
) {
  const half = await mkdtemp(join(o.tmp, 'env-'))
  try {
    const names: string[] = []
    for (const p of o.on ? parts : []) {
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
    const r = await e.exec(name, ['sh', '-c', ENVS, 'sh', ...names], { stdin, ms: 60_000, signal: o.signal })
    if (r.code !== 0) throw new Error(`the .env files did not get into the environment: ${r.output}`)
  } finally {
    await rm(half, { recursive: true, force: true })
  }
}
// The names in the folder $1 ('' or with its slash): changed since mark, but the folders that $2… name; an empty one;
// then those of stdin that are gone.
const LIST = `exec 2>/dev/null; at=$1; shift; mkdir -p "./$at" || exit
for d; do set -- "$@" -path "./$at$d" -prune -o; shift; done
${names('"./$at"', '"$@"')} | LC_ALL=C comm -13 ${NAMES} - | tr '\\n\\1' '\\0\\n'
set -- "$@" \\( -name .git -o -name node_modules \\) -prune -o \\( -type f -o -type l \\)
if find / -maxdepth 0 -cnewer / >/dev/null 2>&1; then find "./$at" "$@" -cnewer ${STAMP} -print0
else s=$(stat -c %Z ${STAMP}); find "./$at" "$@" -exec stat -c '%Z %n' {} + | while IFS= read -r l; do [ "\${l%% *}" -lt "$s" ] || printf '%s\\0' "\${l#* }"; done; fi
printf '\\0'
cd "./$at" && xargs -0 sh -c 'for f; do [ -f "$f" ] || [ -L "$f" ] || printf "%s\\0" "$f"; done' sh`
// Each name of stdin: its kind and size on a line, then its bytes. x: a file that runs; l: a link; -: gone, too large.
const READ = `exec 2>/dev/null; cd "./$1" && xargs -0 sh -c 'for f; do
if [ -L "$f" ]; then printf "l %s\\n" $(readlink "$f" | wc -c); readlink "$f"
elif [ -f "$f" ] && [ -r "$f" ]; then n=$(wc -c <"$f"); k=f; [ ! -x "$f" ] || k=x
if [ "$n" -le ${MAX_FILE} ]; then printf "%s %s\\n" $k $n; head -c $n "$f"; else printf -- "- 1\\n"; fi
else printf -- "- 0\\n"; fi; done' sh`

const list = (names: Iterable<string>) => new Blob([[...names].map((x) => `${x}\0`).join('')])
async function entries(dir: string, tree: string) {
  const all = await git(dir, ['ls-tree', '-r', '-z', tree], {}, gitLimits.callMs)
  return new Map(
    all
      .split('\0')
      .filter((l) => l && !l.startsWith('160000'))
      .map((l) => [l.slice(l.indexOf('\t') + 1), l.slice(0, l.indexOf('\t'))]),
  )
}
// What a path is here, by its exact name: a Mac's disk finds README for readme. The names of each folder are read once:
// wrote and unlinked tell of a change.
type Here = { kind: 'none' | 'other' } | { kind: 'file' | 'link'; at: number; x: boolean }
const form = (x: string) => (process.platform === 'darwin' ? x.normalize('NFC') : x) // git's there
function looker(root: string) {
  const dirs = new Map<string, { names: Set<string>; lower: Set<string> }>()
  const inside = (dir: string) => {
    const had = dirs.get(dir)
    if (had) return had
    const names = readdirSync(dir).map(form)
    const now = { names: new Set(names), lower: new Set(names.map((x) => x.toLowerCase())) }
    dirs.set(dir, now)
    return now
  }
  const st = (f: string) => lstatSync(f, { throwIfNoEntry: false })
  return {
    look(path: string): Here {
      let at = root
      const parts = path.split('/')
      for (const [i, part] of parts.entries()) {
        const { names, lower } = inside(at)
        const known = names.has(form(part))
        at = join(at, part)
        if (!known) return { kind: lower.has(form(part).toLowerCase()) || st(at) ? 'other' : 'none' }
        const x = st(at)
        if (!x) return { kind: 'none' }
        if (i < parts.length - 1) {
          if (!x.isDirectory()) return { kind: 'other' }
        } else if (x.isFile() || x.isSymbolicLink())
          return { kind: x.isFile() ? 'file' : 'link', at: Math.max(x.ctimeMs, x.mtimeMs), x: !!(x.mode & 0o100) }
      }
      return { kind: 'other' }
    },
    // The folder that stands where path is to go, by its own name.
    stands(path: string) {
      let at = ''
      const parts = path.split('/')
      for (const [i, part] of parts.entries()) {
        const { names } = inside(join(root, at)),
          low = form(part).toLowerCase()
        const real = names.has(form(part)) ? form(part) : [...names].find((x) => x.toLowerCase() === low)
        if (!real || !st(join(root, at, real))?.isDirectory()) return null
        at = at ? `${at}/${real}` : real
        if (real !== form(part) || i === parts.length - 1) return at
      }
      return null
    },
    wrote(path: string) {
      for (let p = path; p !== '.'; p = dirname(p)) {
        const d = dirs.get(join(root, dirname(p)))
        d?.names.add(form(basename(p)))
        d?.lower.add(form(basename(p)).toLowerCase())
      }
    },
    // The folders that it leaves empty go too, as git's do.
    async unlinked(path: string) {
      const gone = (x: string) => {
        const d = dirs.get(join(root, dirname(x)))
        d?.names.delete(form(basename(x)))
        d?.lower.delete(form(basename(x)).toLowerCase())
      }
      gone(path)
      for (let p = dirname(path); p !== '.'; p = dirname(p)) {
        const went = await rmdir(join(root, p)).then(
          () => true,
          () => false,
        )
        if (!went) return
        dirs.delete(join(root, p))
        gone(p)
      }
    },
  }
}
// Whether a link at path stays in the workspace, whatever other links there are: up first, then down by names alone.
function staysIn(path: string, link: string) {
  const down = link.split('/').filter((x) => x && x !== '.')
  while (down[0] === '..') down.shift()
  if (link.startsWith('/') || down.includes('..')) return false
  const to = normalize(join(dirname(path), link)).replace(/\/$/, '')
  return to === '.' || treePath(to)
}

// Without what git ignores here, but also's. odd: a path that no write takes.
type ScanOf = { also: string[]; but: string[]; signal: AbortSignal }
async function scan(e: LendFiles, name: string, p: Part, was: Map<string, string>, o: ScanOf) {
  const bits: Uint8Array[] = []
  let size = 0
  for await (const b of await e.out(name, ['sh', '-c', LIST, 'sh', p.at, ...o.but], list(was.keys()), o.signal)) {
    o.signal.throwIfAborted()
    if ((size += b.length) > MAX_LIST) throw new Error('the command changed too many files')
    bits.push(b)
  }
  const names = Buffer.concat(bits).toString().split('\0'),
    end = names.indexOf(''),
    { look } = looker(realpathSync(p.dir))
  if (end < 0) throw new Error('the changed files were not read')
  const all = [...new Set(names.slice(0, end).map((x) => x.replace(/^\.\/+/, '').slice(p.at.length)))],
    fine = (x: string) => treePath(x) && !x.includes('\ufffd'),
    isAlso = (x: string) => !was.has(x) && o.also.some((a) => x === a || x.startsWith(`${a}/`))
  // git refuses to look behind a link or a file: such a path is a conflict anyway
  const ask = all.filter((x) => fine(x) && !was.has(x) && !isAlso(x) && look(x).kind !== 'other')
  const ign = ask.length
    ? await runFile(['git', 'check-ignore', '-z', '--stdin'], { cwd: p.dir, stdin: list(ask), timeoutMs: MS })
    : null
  if (ign && ign.code !== 0 && ign.code !== 1) throw new Error(`git check-ignore: ${ign.stderr}`)
  const ignored = new Set(ign?.stdout.split('\0'))
  return {
    put: all.filter((x) => fine(x) && !ignored.has(x)),
    odd: all.filter((x) => !fine(x)),
    gone: names.slice(end + 1).filter((x) => was.has(x)),
    isAlso,
  }
}

// p: the part as it went there. also: paths that come though git ignores them; there the last one wins, for they are
// made, not written. but: folders of p that are parts of their own. aside: a folder for the conflicts, new for each call:
// no link is made in it.
export async function bring(
  e: LendFiles,
  name: string,
  p: Part,
  o: { also: string[]; but: string[]; aside: string; tmp: string; signal: AbortSignal },
): Promise<Brought> {
  const root = realpathSync(p.dir),
    was = await entries(p.dir, p.tree)
  const { put, odd, gone, isAlso } = await scan(e, name, p, was, o)
  const out: Brought = { back: [], conflicts: [], refused: odd, tree: p.tree }
  if (!put.length && !gone.length) return out

  const half = await mkdtemp(join(o.tmp, 'back-'))
  try {
    type Got = { path: string; kind: 'f' | 'x' | 'l'; file: string }
    const got: Got[] = []
    let missed = false // a file that did not come: it may be one that a deleted name moved to
    if (put.length) {
      const src = frames(await e.out(name, ['sh', '-c', READ, 'sh', p.at], list(put), o.signal))
      try {
        for (const [i, path] of put.entries()) {
          const [kind, size] = await src.head()
          const file = join(half, String(i))
          if (kind === '-') {
            missed = true
            if (size) out.refused.push(path) // too large
            continue
          }
          const w = await open(file, 'wx', 0o600)
          try {
            for await (const b of src.body(size)) await w.writeFile(b)
          } finally {
            await w.close()
          }
          got.push({ path, kind, file })
        }
      } finally {
        await src.close()
      }
    }
    o.signal.throwIfAborted()
    // What changed here meanwhile: git's word, and for the moment after it the file's own time.
    const t0 = Date.now(),
      now = await treeOf(p.dir, o.tmp),
      is = now ? await entries(p.dir, now.tree) : null
    const { look, stands, wrote, unlinked } = looker(root)
    const free = (path: string, h: Here) =>
      h.kind !== 'other'
      && (isAlso(path)
        || (!!is
          && !now!.held.includes(path) // it went there as HEAD has it, not as it is here
          && was.get(path) === is.get(path)
          && was.has(path) === (h.kind !== 'none')
          && !('at' in h && h.at >= t0)))
    const same = async (h: Here, g: Got) => {
      const to = join(root, g.path)
      if (h.kind === 'link') return g.kind === 'l' && readlinkSync(to) === (await linkOf(g.file))
      return h.kind === 'file' && g.kind !== 'l' && h.x === (g.kind === 'x') && (await sameFile(to, g.file))
    }
    // A folder in the way of what came, which holds more than what is gone (a file that git ignores): it stays whole.
    const going = new Set(missed ? [] : gone.filter((x) => free(x, look(x))).map(form)),
      kept = new Set<string>()
    const goes = (dir: string): boolean => {
      const l = readdirSync(join(root, dir), { withFileTypes: true })
      const one = (x: string, isDir: boolean) => (isDir ? goes(x) : going.has(x))
      return l.length > 0 && l.every((d) => one(`${dir}/${form(d.name)}`, d.isDirectory()))
    }
    for (const { path } of got) {
      const dir = look(path).kind === 'other' && stands(path)
      if (dir && !kept.has(dir) && !goes(dir)) kept.add(dir)
    }
    const stays = (path: string): boolean => kept.has(form(path)) || (path.includes('/') && stays(dirname(path)))
    // First what is gone: a name may have moved to one that differs in case, or to that of its folder.
    for (const path of gone) {
      const h = look(path)
      if (h.kind === 'none') continue
      if (missed || !free(path, h) || stays(path)) out.conflicts.push(path)
      else {
        await unlink(join(root, path))
        await unlinked(path)
        out.back.push(path)
      }
    }
    for (const g of got) {
      const h = look(g.path)
      if (await same(h, g)) continue // touched, or the same change on both sides
      const link = g.kind === 'l' ? await linkOf(g.file) : ''
      if (g.kind === 'l' && !staysIn(g.path, link)) {
        out.refused.push(g.path)
        continue
      }
      const ok = free(g.path, h),
        to = join(ok ? root : o.aside, g.path)
      await mkdir(dirname(to), { recursive: true })
      const next = join(dirname(to), `.${basename(half)}-${basename(g.file)}.tmp`)
      if (g.kind === 'l' && ok) await symlink(link, next)
      else {
        await copyFile(g.file, next) // a link's: its target as text
        const f = await open(next)
        await f.chmod(g.kind === 'x' ? 0o755 : 0o644).finally(() => f.close())
      }
      await rename(next, to)
      if (ok) wrote(g.path)
      ;(ok ? out.back : out.conflicts).push(g.path)
    }
    const theirs = (l: string[]) => l.filter((x) => !isAlso(x))
    out.tree = await settle(e, name, p, was, {
      back: theirs(out.back),
      wrong: theirs([...out.conflicts, ...out.refused]),
      tmp: half,
      signal: o.signal,
    })
    return out
  } finally {
    await rm(half, { recursive: true, force: true })
  }
}
// The tree that the environment has once the wrong paths are gone from it: the next send brings those that are here. A
// file that git must not hold (secret) is wrong too.
type Settle = { back: string[]; wrong: string[]; tmp: string; signal: AbortSignal }
async function settle(e: LendFiles, name: string, p: Part, was: Map<string, string>, o: Settle) {
  const bad = [...o.wrong, ...o.back.filter(secret)].filter((x) => treePath(x) && !x.includes('\ufffd')).sort()
  if (bad.length) {
    const stdin = list(bad.map((x) => `./${p.at}${x}`))
    const r = await e.exec(name, ['sh', '-c', 'xargs -0 rm -rf --'], { stdin, ms: MS, signal: o.signal })
    if (r.code !== 0) throw new Error(`the environment's files were not put right: ${r.output}`)
  }
  const env = { GIT_INDEX_FILE: join(o.tmp, 'index'), GIT_LITERAL_PATHSPECS: '1' }
  await git(p.dir, ['read-tree', p.tree], env, gitLimits.callMs)
  const badly = new Set(bad),
    { look } = looker(realpathSync(p.dir)),
    under = (x: string): boolean => badly.has(x) || (x.includes('/') && under(dirname(x)))
  const here = o.back.filter((x) => !badly.has(x) && 'at' in look(x)),
    drop = [...o.back, ...[...was.keys()].filter(under)],
    none = '0'.repeat(p.tree.length)
  const run = async (args: string[], stdin: Blob | string) => {
    const r = await runFile(['git', ...args], { cwd: p.dir, env, stdin, timeoutMs: gitLimits.longMs })
    if (r.code !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`)
    return r.stdout.trim()
  }
  await run(['update-index', '-z', '--index-info'], list(drop.map((x) => `0 ${none}\t${x}`)))
  if (here.length) await run(['add', '-A', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], list(here))
  return run(['write-tree'], '')
}
// After a command whose files do not come back (it was cut, or stopped): the tree without what it changed.
export async function forget(
  e: LendFiles,
  name: string,
  p: Part,
  o: { but: string[]; tmp: string; signal: AbortSignal },
) {
  const was = await entries(p.dir, p.tree),
    all = await scan(e, name, p, was, { ...o, also: [] })
  const half = await mkdtemp(join(o.tmp, 'back-'))
  try {
    return await settle(e, name, p, was, { back: [], wrong: [...all.put, ...all.gone], tmp: half, signal: o.signal })
  } finally {
    await rm(half, { recursive: true, force: true })
  }
}

const linkOf = async (file: string) => (await readFile(file, 'utf8')).replace(/\n$/, '')
async function sameFile(a: string, b: string) {
  if (lstatSync(a).size !== lstatSync(b).size) return false
  const sum = async (f: string) => {
    const h = new Bun.CryptoHasher('sha256')
    for await (const x of createReadStream(f)) h.update(x as Buffer)
    return h.digest('hex')
  }
  return (await sum(a)) === (await sum(b))
}
// READ's stream.
function frames(s: AsyncIterable<Uint8Array>) {
  const it = s[Symbol.asyncIterator]()
  let left: Uint8Array = new Uint8Array(0)
  const more = async () => {
    const b = await it.next()
    if (b.done) throw new Error('the changed files did not come whole')
    left = left.length ? Buffer.concat([left, b.value]) : b.value
  }
  return {
    close: async () => void (await it.return?.()),
    async head(): Promise<['f' | 'x' | 'l' | '-', number]> {
      while (!left.includes(10)) {
        if (left.length > 40) throw new Error('the changed files came broken')
        await more()
      }
      const i = left.indexOf(10),
        m = /^([fxl-]) +(\d+)$/.exec(Buffer.from(left.subarray(0, i)).toString())
      if (!m || Number(m[2]) > MAX_FILE) throw new Error('the changed files came broken')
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
