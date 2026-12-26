// What a command changed in its environment on another host (lend-scan.ts), back into the project. The source goes
// first: a file comes back only if nobody changed it here since the command's files went there, else it is a conflict
// and its other version lies aside. The environment's word is not trusted: a path is checked before it is used, and a
// name never reaches the disk before that.
import { createReadStream, lstatSync, readdirSync, readlinkSync, realpathSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, open, readFile, rename, rm, rmdir, symlink, unlink } from 'node:fs/promises'
import { basename, dirname, join, normalize } from 'node:path'

import { git, gitLimits } from './git.ts'
import { changed, erase, fetchFiles, FILES_MS, type Got, type LendFiles, list } from './lend-scan.ts'
import { treePath } from './path.ts'
import { runFile } from './proc.ts'
import { type Part, secret, treeOf } from './sandbox-files.ts'

type Brought = {
  back: string[]
  conflicts: string[] // the files stay as they are here; what came lies in aside, but a file deleted there
  refused: string[]
  tree: string // what the environment has now that a send need not repeat (sandbox-files.ts send's from)
}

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
  const now = await changed(e, name, p.at, { was: was.keys(), but: o.but, signal: o.signal }),
    { look } = looker(realpathSync(p.dir))
  const fine = (x: string) => treePath(x) && !x.includes('\ufffd'),
    isAlso = (x: string) => !was.has(x) && o.also.some((a) => x === a || x.startsWith(`${a}/`))
  // git refuses to look behind a link or a file: such a path is a conflict anyway
  const ask = now.there.filter((x) => fine(x) && !was.has(x) && !isAlso(x) && look(x).kind !== 'other')
  const ign = ask.length
    ? await runFile(['git', 'check-ignore', '-z', '--stdin'], { cwd: p.dir, stdin: list(ask), timeoutMs: FILES_MS })
    : null
  if (ign && ign.code !== 0 && ign.code !== 1) throw new Error(`git check-ignore: ${ign.stderr}`)
  const ignored = new Set(ign?.stdout.split('\0'))
  return {
    put: now.there.filter((x) => fine(x) && !ignored.has(x)),
    odd: now.there.filter((x) => !fine(x)),
    gone: now.gone.filter((x) => was.has(x)),
    isAlso,
  }
}

// The folders in the way of what came that hold more than what is going (a file that git ignores): each stays whole.
// Whether a path is one of them or in one.
function blocked(root: string, dirs: string[], going: Set<string>) {
  const goes = (dir: string): boolean => {
    const l = readdirSync(join(root, dir), { withFileTypes: true })
    const one = (x: string, isDir: boolean) => (isDir ? goes(x) : going.has(x))
    return l.length > 0 && l.every((d) => one(`${dir}/${form(d.name)}`, d.isDirectory()))
  }
  const kept = new Set([...new Set(dirs)].filter((x) => !goes(x)))
  const stays = (path: string): boolean => kept.has(form(path)) || (path.includes('/') && stays(dirname(path)))
  return stays
}
// At one moment, under a name of tag's until then. link: as a link to it, else the file as it came (a link's target as
// text).
async function write(g: Got, to: string, tag: string, link: string | null) {
  await mkdir(dirname(to), { recursive: true })
  const next = join(dirname(to), `.${tag}-${basename(g.file)}.tmp`)
  if (link !== null) await symlink(link, next)
  else {
    await copyFile(g.file, next)
    const f = await open(next)
    await f.chmod(g.kind === 'x' ? 0o755 : 0o644).finally(() => f.close())
  }
  await rename(next, to)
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
    const { got, large, missed } = await fetchFiles(e, name, p.at, { paths: put, half, signal: o.signal })
    out.refused.push(...large)
    // a file that did not come may be one that a deleted name moved to
    const part = large.length + missed.length > 0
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
    const stays = blocked(
      root,
      got.flatMap(({ path }) => (look(path).kind === 'other' && stands(path)) || []),
      new Set(part ? [] : gone.filter((x) => free(x, look(x))).map(form)),
    )
    // First what is gone: a name may have moved to one that differs in case, or to that of its folder.
    for (const path of gone) {
      const h = look(path)
      if (h.kind === 'none') continue
      if (part || !free(path, h) || stays(path)) out.conflicts.push(path)
      else {
        await unlink(join(root, path))
        await unlinked(path)
        out.back.push(path)
      }
    }
    for (const g of got) {
      const h = look(g.path)
      if (await same(h, g)) continue // touched, or the same change on both sides
      const link = g.kind === 'l' ? await linkOf(g.file) : null
      if (link !== null && !staysIn(g.path, link)) {
        out.refused.push(g.path)
        continue
      }
      const ok = free(g.path, h)
      await write(g, join(ok ? root : o.aside, g.path), basename(half), ok ? link : null)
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
  if (bad.length)
    await erase(
      e,
      name,
      bad.map((x) => p.at + x),
      o.signal,
    )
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
