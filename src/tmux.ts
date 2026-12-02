// duckdock's terminals (dock, native agent, TUI shell) live in its own tmux server on the host, apart from the human's:
// its options over theirs (no status bar inside the app's tab), its sessions out of their `tmux ls`. Options go in the
// command itself, after the server reads the human's ~/.tmux.conf, so the host needs no file of ours.
import { asWorkspaceId } from './ids.ts'
import type { WorkspaceId } from './protocol.ts'

const TMUX = ['tmux', '-L', 'duckdock']
// Exit 0: it runs. 1: gone, or its program ended and tmux keeps it for the exit code. 2: tmux could not say.
const ALIVE = `o=$(${TMUX.join(' ')} list-panes -t "=$1:" -F "#{pane_dead}" 2>&1) && case "$o" in *0*) exit 0;; *) exit 1;; esac
case "$o" in *"find session"*|*"no server"*|*"no sessions"*|*"No such file"*|*refused*|*"not found"*) exit 1;; esac
exit 2`
const OPTS = [
  ['set', '-g', 'status', 'off'],
  ['set', '-s', 'escape-time', '0'],
  ['set', '-g', 'history-limit', '50000'],
  // A terminal whose program ended stays for a moment: its clients, told once a second, learn the exit code.
  ['set', '-g', 'remain-on-exit', 'on'],
  ['set-hook', '-g', 'pane-died', 'run-shell -b "sleep 3; tmux -S #{socket_path} kill-pane -t #{hook_pane}"'],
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
  // a plain attach's size again, after a control client's own (term-control.ts)
  ';',
  'set',
  '-w',
  'window-size',
  'latest',
]
// What a duckdock tmux argv does (the mocks fake it): new, has-session or kill-session; undefined for any other argv.
export const tmuxVerb = (argv: string[]) =>
  argv[2] === ALIVE
    ? 'has-session'
    : argv[0] === TMUX[0] && argv[2] === TMUX[2]
      ? argv[3] === 'start'
        ? 'new'
        : argv[3]
      : undefined
const NAME_AT = tmuxNew('\0', '').indexOf('\0')
// A tmuxNew terminal's way back after serve's socket dropped: attach to its session. It fails (exit 1) once the session
// ended meanwhile; new -A would start its command again (a native agent that hostd took back).
export const tmuxAttach = (argv: string[]) =>
  tmuxVerb(argv) === 'new' ? [...TMUX, 'attach', '-t', `=${argv[NAME_AT]!}`] : undefined
// The same in control mode (term-control.ts), for a tmuxNew or tmuxAttach argv.
export const tmuxControl = (argv: string[]) => [...TMUX, '-u', '-C', ...argv.slice(TMUX.length)]
// The session a tmuxNew or tmuxAttach argv is on.
export const tmuxName = (argv: string[]) =>
  tmuxVerb(argv) === 'attach' ? argv[argv.length - 1]!.slice(1) : argv[NAME_AT]!
export const tmuxHas = (name: string) => ['sh', '-c', ALIVE, 'sh', name]
// `=`: tmux takes a name's prefix too, and dd-w-1's is dd-w-10's.
export const tmuxKill = (name: string) => [...TMUX, 'kill-session', '-t', `=${name}`]
// Its sessions, a line each, by spaces (tmux prints a tab as _): the name, its pid, whether it ended, the command in it.
export const tmuxList = [
  ...TMUX,
  'list-sessions',
  '-F',
  '#{session_name} #{pane_pid} #{pane_dead} #{pane_current_command}',
]
// A workspace's terminal n: its session's name, and back (a chat's native one, dd-<session>-native, is none).
export const termName = (workspace: WorkspaceId, n: number) => `dd-${workspace}-${n}`
export const termOf = (name: string) => {
  const m = /^dd-(.+)-(\d+)$/.exec(name)
  return m ? { workspace: asWorkspaceId(m[1]!), n: Number(m[2]) } : undefined
}
// A shell at its prompt: nothing to lose as the terminal ends.
export const SHELL = /^-?(sh|bash|zsh|fish|dash|ksh|csh|tcsh|nu|elvish|xonsh)$/
