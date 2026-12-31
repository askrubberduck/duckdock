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
// git's options with a program in their value, a file to write anywhere, or a way into a submodule, whose config names programs of
// its own. It takes any start of a long name.
const RUNS = [
  ...['--exec', '--upload-pack', '--receive-pack', '--output', '--open-files-in-pager'],
  ...['--recurse-submodules', '--submodule', '--no-quiet', '--autostash', '--unsafe-paths'],
]
const runs = (w: string) => {
  if (/^--(recurse-submodules|submodule)=(no|check|log|short)$/.test(w)) return false
  const name = w.split('=')[0]!
  return name.length > 2 && RUNS.some((x) => x.startsWith(name))
}
// A merge strategy with a folder in its name is a file of the repository, which git runs.
const strategy = ([command = '', ...args]: string[]) =>
  args.find((w, i) => {
    const [name = '', value = args[i + 1]] = w.split(/=(.*)/s)
    if (name.length > 3 && '--strategy'.startsWith(name)) return value?.includes('/')
    const short = ['rebase', 'pull'].includes(command) && /^-[^-XSC]*?s(.*)$/s.exec(w)
    return short && (short[1] || args[i + 1])?.includes('/')
  })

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
  const bad =
    program === 'git'
    && (args.find(runs) ?? strategy(args) ?? (args[0] === 'rebase' && args.find((w) => /^-[a-z]*x/.test(w))))
  if (bad) return `it takes no ${bad}, which runs a program, goes into a submodule or writes a file here`
  // it goes into the submodules of the commit that it gets, which programsOf does not see yet
  if (/^(pr|mr) (checkout|co)$/.test(args.slice(0, 2).join(' ')))
    return `it runs no ${program} ${args[0]} ${args[1]}: use git fetch, then git checkout`
  if (args[0] === 'stash' && args[1] === 'branch')
    return 'it runs no git stash branch: use git checkout -b, then git stash pop'
  if (args[0] === 'issue' && args[1] === 'develop' && args.some((w) => /^(-\w*c|--checkout)/.test(w)))
    return 'it takes no --checkout: use git fetch, then git checkout'
  if (program === 'git' && ['checkout', 'switch'].includes(args[0]!)) argv.splice(2, 0, '-q')
  // so does a fetch
  if (program === 'git' && ['fetch', 'pull'].includes(args[0]!)) argv.splice(2, 0, '--no-recurse-submodules')
  return { argv, reads }
}
// gh api and glab api reach every action by its address, which no command rule names. Whether argv may change something
// there: each option but those that only read counts, for a field alone makes it a POST.
const API_READS =
  /^(-[iqtHp]|--(help|jq|paginate|include|slurp|template|header|cache|hostname|preview|silent|verbose|output)(=.*)?)$/i
export function apiWrites([program, sub, ...args]: readonly string[]) {
  if (program === 'git' || sub !== 'api') return false
  const isGet = (i: number) =>
    /^(-X|--method)(=?GET|\0GET)$/i.test(/^(-X|--method)$/.test(args[i]!) ? `${args[i]}\0${args[i + 1]}` : args[i]!)
  // Only right after api: farther on it may be another option's value.
  const get = args.length > 0 && isGet(0)
  return args.some((w, i) => {
    if (/^(-X|--method)/.test(w)) return !isGet(i)
    if (get && /^(-[fF]|--(raw-)?field(=.*)?$)/.test(w)) return false // the fields of its address
    return (w.startsWith('-') && !API_READS.test(w)) || /method-override/i.test(w)
  })
}
// Whether a call of git_run, as the agent makes it, changes nothing.
export function gitReads(input: unknown) {
  const line = gitLine(commandOf(input) ?? '')
  return typeof line !== 'string' && line.reads
}
