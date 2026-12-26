// The files of an environment on another host (lend-engine.ts), by the programs that run in it: what goes there past
// git, what a command changed, and its bytes. What may be written here of it is lend-files.ts'.
import { lstatSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, open, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { git, gitLimits } from './git.ts'
import { runFile } from './proc.ts'
import type { SandboxEngine } from './sandbox-docker.ts'
import type { Part } from './sandbox-files.ts'

const MAX_LIST = 32 << 20 // bytes of the names
const MAX_FILE = 200 << 20
export const FILES_MS = 10 * 60_000

export type LendFiles = Pick<SandboxEngine, 'exec'> & {
  // What argv writes, as it comes; a failure or a cut throws.
  out(name: string, argv: string[], stdin: Blob, signal: AbortSignal): Promise<AsyncIterable<Uint8Array>>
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

export const list = (names: Iterable<string>) => new Blob([[...names].map((x) => `${x}\0`).join('')])

// What changed since mark in the folder at of the environment, and those of was that are gone: its word, unchecked.
export async function changed(
  e: LendFiles,
  name: string,
  at: string,
  o: { was: Iterable<string>; but: string[]; signal: AbortSignal },
) {
  const bits: Uint8Array[] = []
  let size = 0
  for await (const b of await e.out(name, ['sh', '-c', LIST, 'sh', at, ...o.but], list(o.was), o.signal)) {
    o.signal.throwIfAborted()
    if ((size += b.length) > MAX_LIST) throw new Error('the command changed too many files')
    bits.push(b)
  }
  const names = Buffer.concat(bits).toString().split('\0'),
    end = names.indexOf('')
  if (end < 0) throw new Error('the changed files were not read')
  return {
    there: [...new Set(names.slice(0, end).map((x) => x.replace(/^\.\/+/, '').slice(at.length)))],
    gone: names.slice(end + 1),
  }
}
// The files of at, each into one of its own in half. kind: x: it runs; l: a link, whose file holds its target.
export type Got = { path: string; kind: 'f' | 'x' | 'l'; file: string }
export async function fetchFiles(
  e: LendFiles,
  name: string,
  at: string,
  o: { paths: string[]; half: string; signal: AbortSignal },
) {
  const got: Got[] = [],
    large: string[] = [],
    missed: string[] = [] // gone meanwhile, or not to be read
  if (!o.paths.length) return { got, large, missed }
  const src = frames(await e.out(name, ['sh', '-c', READ, 'sh', at], list(o.paths), o.signal))
  try {
    for (const [i, path] of o.paths.entries()) {
      const [kind, size] = await src.head()
      if (kind === '-') {
        ;(size ? large : missed).push(path)
        continue
      }
      const file = join(o.half, String(i)),
        w = await open(file, 'wx', 0o600)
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
  return { got, large, missed }
}
export async function erase(e: LendFiles, name: string, paths: string[], signal: AbortSignal) {
  const stdin = list(paths.map((x) => `./${x}`))
  const r = await e.exec(name, ['sh', '-c', 'xargs -0 rm -rf --'], { stdin, ms: FILES_MS, signal })
  if (r.code !== 0) throw new Error(`the environment's files were not put right: ${r.output}`)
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
