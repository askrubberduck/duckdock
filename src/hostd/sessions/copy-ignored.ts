// Copying ignored files into a fresh worktree (project settings' `files`).
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'

import { runFile } from '../../node/proc.ts'
import { inside } from '../path.ts'

const MAX_COPY_FILES = 1000
const MAX_COPY_BYTES = 100 << 20

// Copies gitignored files matching globs from the project into a fresh worktree. Tracked files,
// symlinks, non-regular files, anything resolving outside either root, files already present and
// anything past the caps are skipped (counted in skipped), and so are own(real) files (duckdock's own, in a repo holding them).
export async function copyIgnored(src: string, dst: string, globs: string[], own = (_real: string) => false) {
  const root = realpathSync(src)
  const droot = realpathSync(dst)
  const found = new Set<string>()
  for (const g of globs) {
    if (isAbsolute(g) || g.split('/').includes('..')) continue
    for await (const f of new Bun.Glob(g).scan({ cwd: root, dot: true, onlyFiles: true, followSymlinks: false })) {
      if (f !== '.git' && !f.startsWith('.git/')) found.add(f)
    }
  }
  const copied: string[] = []
  let skipped = 0
  if (!found.size) return { copied, skipped }
  // Without --no-index, tracked files never count as ignored.
  const out = (
    await runFile(['git', 'check-ignore', '-z', '--stdin'], { cwd: root, stdin: [...found].join('\0') + '\0' })
  ).stdout // exit 1 = none ignored
  let bytes = 0
  // One fd for check and copy: the path can't be swapped for a link or FIFO in between.
  const copyOne = (from: string, to: string) => {
    const fd = openSync(from, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const st = fstatSync(fd)
      const real = realpathSync(from)
      const rst = statSync(real) // a parent swapped for a link resolves elsewhere
      if (!st.isFile() || !inside(root, real) || own(real) || rst.dev !== st.dev || rst.ino !== st.ino) return false
      if (copied.length >= MAX_COPY_FILES || bytes + st.size > MAX_COPY_BYTES) return false
      let d = dirname(to)
      while (!existsSync(d)) d = dirname(d)
      if (!inside(droot, realpathSync(d))) return false // a tracked symlinked dir in the worktree
      mkdirSync(dirname(to), { recursive: true })
      const out = openSync(
        to,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        st.mode & 0o777,
      )
      try {
        writeFileSync(out, readFileSync(fd))
      } finally {
        closeSync(out)
      }
      bytes += st.size
      return true
    } finally {
      closeSync(fd)
    }
  }
  for (const rel of out.split('\0').filter(Boolean)) {
    let ok = false
    try {
      ok = copyOne(join(root, rel), join(droot, rel))
    } catch {} // exists, vanished, unreadable
    if (ok) copied.push(rel)
    else skipped++
  }
  return { copied, skipped }
}
