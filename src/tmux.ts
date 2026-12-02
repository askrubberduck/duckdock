// duckdock's terminals (dock, native agent, TUI shell) live in its own tmux server on the host, apart from the human's:
// its options over theirs (no status bar inside the app's tab), its sessions out of their `tmux ls`. Options go in the
// command itself, after the server reads the human's ~/.tmux.conf, so the host needs no file of ours.
import { asWorkspaceId } from './ids.ts'
import type { WorkspaceId } from './protocol.ts'

const TMUX = ['tmux', '-L', 'duckdock']
const OPTS = [
  ['set', '-g', 'status', 'off'],
  ['set', '-s', 'escape-time', '0'],
  ['set', '-g', 'history-limit', '50000'],
]

// Attaches to session `name`, else starts it in dir running cmd (the login shell without one).
export const tmuxNew = (name: string, dir: string, cmd: string[] = []) => [
  ...TMUX,
  'start',
  ...OPTS.flatMap((o) => [';', ...o]),
  ';',
  'new',
  '-A',
  '-s',
  name,
  '-c',
  dir,
  ...cmd,
]
// `=`: tmux takes a name's prefix too, and dd-w-1's is dd-w-10's.
// What a duckdock tmux argv does (the mocks fake it): new, has-session or kill-session; undefined for any other argv.
export const tmuxVerb = (argv: string[]) =>
  argv[0] === TMUX[0] && argv[2] === TMUX[2] ? (argv[3] === 'start' ? 'new' : argv[3]) : undefined
const NAME_AT = tmuxNew('\0', '').indexOf('\0')
// A tmuxNew terminal's way back after serve's socket dropped: attach to its session. It fails (exit 1) once the session
// ended meanwhile; new -A would start its command again (a native agent that hostd took back).
export const tmuxAttach = (argv: string[]) =>
  tmuxVerb(argv) === 'new' ? [...TMUX, 'attach', '-t', `=${argv[NAME_AT]!}`] : undefined
export const tmuxHas = (name: string) => [...TMUX, 'has-session', '-t', `=${name}`]
export const tmuxKill = (name: string) => [...TMUX, 'kill-session', '-t', `=${name}`]
// Its sessions, a line each: the name, a space (tmux prints a tab as _), the command that runs in it.
export const tmuxList = [...TMUX, 'list-sessions', '-F', '#{session_name} #{pane_current_command}']
// A workspace's terminal n: its session's name, and back (a chat's native one, dd-<session>-native, is none).
export const termName = (workspace: WorkspaceId, n: number) => `dd-${workspace}-${n}`
export const termOf = (name: string) => {
  const m = /^dd-(.+)-(\d+)$/.exec(name)
  return m ? { workspace: asWorkspaceId(m[1]!), n: Number(m[2]) } : undefined
}
// A shell at its prompt: nothing to lose as the terminal ends.
export const SHELL = /^-?(sh|bash|zsh|fish|dash|ksh|csh|tcsh|nu|elvish|xonsh)$/
