// duckdock's terminals (dock, native agent, TUI shell) live in its own tmux server on the host, apart from the human's:
// its options over theirs (no status bar inside the app's tab), its sessions out of their `tmux ls`. Options go in the
// command itself, after the server reads the human's ~/.tmux.conf, so the host needs no file of ours.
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
// What a duckdock tmux argv does (the mocks fake it): new, has-session or kill-session; undefined for any other argv.
export const tmuxVerb = (argv: string[]) =>
  argv[0] === TMUX[0] && argv[2] === TMUX[2] ? (argv[3] === 'start' ? 'new' : argv[3]) : undefined
const NAME_AT = tmuxNew('\0', '').indexOf('\0')
// A tmuxNew terminal's way back after serve's socket dropped: attach to its session. It fails (exit 1) once the session
// ended meanwhile; new -A would start its command again (a native agent that hostd took back).
export const tmuxAttach = (argv: string[]) =>
  tmuxVerb(argv) === 'new' ? [...TMUX, 'attach', '-t', argv[NAME_AT]!] : undefined
export const tmuxHas = (name: string) => [...TMUX, 'has-session', '-t', name]
export const tmuxKill = (name: string) => [...TMUX, 'kill-session', '-t', name]
