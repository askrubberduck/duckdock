// The programs that a repository's own files make git run on the host: its config, a submodule's, and a rebase or a
// cherry-pick that stopped. An agent in
// a sandbox writes those files with its file tools, so git_run (hostd/server/git-run.ts) asks the human about them.
// The human's own config, global and system, is theirs. Reads alone, with no state.
import { existsSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { runFile } from '../node/proc.ts'

// By git-config(1), lowercase but for a middle part. Not here: what git_run's own environment replaces (hooksPath,
// fsmonitor, the editors, the pager, askpass, ext::, the rebase's format).
const PROGRAMS = [
  /^core\.(sshcommand|gitproxy|alternaterefscommand)$/,
  /^gc\.recentobjectshook$/,
  /^credential\.(.*\.)?helper$/s,
  /^gpg\.(.*\.)?(program|defaultkeycommand)$/s,
  /^filter\..*\.(clean|smudge|process)$/s,
  /^diff\.(external|.*\.(textconv|command))$/s,
  /^(merge\..*\.driver|interactive\.difffilter|hook\..*\.command|trailer\..*\.(command|cmd))$/s,
  /^remote\..*\.(uploadpack|receivepack)$/s,
  /^lfs\.(customtransfer\..*\.path|extension\..*\.(clean|smudge)|.*sshcommand)$/is, // Git LFS ignores the case
  /^include(if\..*)?\.path$/s, // another file, which may come to name one
]
const runs = (key: string, value: string) =>
  PROGRAMS.some((x) => x.test(key)) || (/^submodule\..*\.update$/s.test(key) && value.startsWith('!'))
// The commands that go on with what stopped, and the options that run nothing of it.
const RESUMES = ['rebase', 'cherry-pick', 'revert']
const ENDS = ['--abort', '--quit', '--show-current-patch']

// Each as "key=value", or as a line of the rebase; a submodule's after its folder. Throws when git cannot read one.
export async function programsOf(dir: string, env: Record<string, string | undefined>, argv: readonly string[]) {
  const run = (cwd: string, args: string[]) => runFile(['git', ...args], { cwd, env, timeoutMs: 30_000 })
  const git = async (cwd: string, ...args: string[]) => {
    const r = await run(cwd, args)
    if (r.code !== 0) throw new Error(`git ${args[0]}: ${r.stderr.trim() || `exit ${r.code}`}`)
    return r.stdout.split('\0')
  }
  const [program, command = ''] = argv
  const top = await run(dir, ['rev-parse', '--absolute-git-dir'])
  if (program !== 'git' && top.code !== 0) return [] // gh in a folder without git
  const found: string[] = [],
    seen = new Set<string>() // a link may lead back
  // git status goes into each submodule, and git there reads that one's config
  const read = async (at: string) => {
    const real = realpathSync(join(dir, at))
    if (seen.has(real)) return
    seen.add(real)
    const all = await git(join(dir, at), 'config', '--list', '--show-scope', '-z') // scope, "key\nvalue", scope, …
    all.forEach((scope, i) => {
      if (i % 2 || (scope !== 'local' && scope !== 'worktree')) return
      const [key = '', ...value] = all[i + 1]!.split('\n')
      if (value.join('') && runs(key, value.join('\n'))) found.push(`${at && `${at}: `}${key}=${value.join('\n')}`)
    })
    for (const x of await git(join(dir, at), 'ls-files', '-s', '-z')) {
      const sub = x.startsWith('160000 ') && join(at, x.slice(x.indexOf('\t') + 1))
      if (sub && existsSync(join(dir, sub, '.git'))) await read(sub)
    }
  }
  await read('')
  const own = top.stdout.replace(/\n$/, '')
  const text = (x: string) => readFile(join(own, x), 'utf8').catch(() => '')
  // changes set aside, which git puts back at the end of a merge or a rebase, and reads the new submodules then
  for (const x of ['MERGE_AUTOSTASH', 'rebase-merge/autostash', 'rebase-apply/autostash'])
    if (existsSync(join(own, x))) found.push(`${x}: ${(await text(x)).trim()}`)
  if (program === 'git' && RESUMES.includes(command) && !argv.some((x) => ENDS.includes(x))) {
    if (command === 'rebase')
      found.push(...(await text('rebase-merge/git-rebase-todo')).split('\n').filter((l) => /^\s*(exec|x)\s/.test(l)))
    // a merge strategy with a folder in its name is a file of the repository
    const opts = join(own, 'sequencer/opts')
    const kept = existsSync(opts) ? await git(dir, 'config', '-f', opts, '--list', '-z') : []
    const strategies = kept.filter((x) => x.startsWith('options.strategy\n')).map((x) => x.slice(x.indexOf('\n') + 1))
    for (const x of [...strategies, (await text('rebase-merge/strategy')).trim()])
      if (x.includes('/')) found.push(`strategy=${x}`)
  }
  return [...new Set(found)]
}
