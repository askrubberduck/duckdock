// The line that an agent without a shell of its own gives git_run (hostd/server/git-run.ts): one git, gh or glab command,
// run on the chat's host with no shell. It takes the commands that a change goes to a PR with, and none that can start
// another program there.
import { commandOf } from '../lib/rules.ts'
import { commands } from '../lib/shell-words.ts'

// By the first words after the program. reads: a chat that only reads has these alone, and none asks the human.
const TAKES: Record<string, { reads: string[]; writes: string[] }> = {
  git: {
    reads:
      'status diff log show blame shortlog describe rev-parse rev-list merge-base cat-file ls-files ls-tree ls-remote'.split(
        ' ',
      ),
    writes:
      'add am apply branch checkout cherry-pick clean commit fetch merge mv pull push rebase reflog remote reset restore revert rm stash switch tag'.split(
        ' ',
      ),
  },
  gh: {
    reads: [
      ...['pr view', 'pr list', 'pr diff', 'pr checks', 'pr status', 'issue view', 'issue list', 'issue status'],
      ...['run view', 'run list', 'run watch', 'workflow view', 'workflow list', 'release view', 'release list'],
      ...['repo view', 'label list', 'search'],
    ],
    writes: ['pr', 'issue', 'run', 'workflow', 'release', 'label', 'api'],
  },
  glab: {
    reads: [
      ...['mr view', 'mr list', 'mr diff', 'issue view', 'issue list', 'ci get', 'ci list', 'ci status', 'ci trace'],
      ...['release view', 'release list', 'repo view', 'label list'],
    ],
    writes: ['mr', 'issue', 'ci', 'release', 'label', 'api'],
  },
}
// git's options with a program in their value, or a file to write. It takes any start of a long name.
const RUNS = ['--exec', '--upload-pack', '--receive-pack', '--output', '--open-files-in-pager']
const runs = (w: string) => {
  const name = w.split('=')[0]!
  return name.length > 2 && RUNS.some((x) => x.startsWith(name))
}

type GitLine = { argv: string[]; reads: boolean }
// What the line runs, or why it does not.
export function gitLine(command: string): GitLine | string {
  const c = commands(command)
  if (!c) return 'a quote is not closed'
  if (c.unsafe || c.parts.length !== 1)
    return "one command a call, with no shell: no &&, |, $( ), heredoc or file redirection. Put a text of many lines or with { } $ ` in '…', and each ' of it as '\\''"
  const argv = c.parts[0]!,
    [program = '', ...args] = argv
  const takes = Object.hasOwn(TAKES, program) ? TAKES[program] : undefined
  if (!takes) return `it runs git, gh and glab alone, not ${program}: use box_run`
  const starts = (x: string) => x.split(' ').every((w, i) => args[i] === w)
  const reads = takes.reads.some(starts)
  if (!reads && !takes.writes.some(starts))
    return `it does not run ${program} ${args[0] ?? ''}. The subcommand goes first, before any option. It runs: ${[...new Set([...takes.reads, ...takes.writes].map((x) => x.split(' ')[0]))].join(', ')}`
  // A rule reads the words in their order: "gh pr -R x merge" would pass one for "gh pr merge".
  if (program !== 'git' && !['api', 'search'].includes(args[0]!) && args[1]?.startsWith('-'))
    return `the action goes right after ${program} ${args[0]}, before any option`
  const bad = program === 'git' && (args.find(runs) ?? (args[0] === 'rebase' && args.find((w) => /^-[a-z]*x/.test(w))))
  if (bad) return `it takes no ${bad}, which runs a program or writes a file here`
  return { argv, reads }
}
// Whether a call of git_run, as the agent makes it, changes nothing.
export function gitReads(input: unknown) {
  const line = gitLine(commandOf(input) ?? '')
  return typeof line !== 'string' && line.reads
}
