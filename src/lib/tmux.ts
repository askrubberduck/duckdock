// duckdock's terminals (dock, native agent, TUI shell) live in its own tmux server on the host, apart from the human's:
// its options over theirs (no status bar inside the app's tab), its sessions out of their `tmux ls`. Options go in the
// command itself, after the server reads the human's ~/.tmux.conf, so the host needs no file of ours.
import type { SessionId, WorkspaceId } from '../protocol.ts'
import { asSessionId, asWorkspaceId } from '../protocol/ids.ts'

const TMUX = ['tmux', '-L', 'duckdock']
// What tmux says when a terminal is not there: no such session, or no server of ours (none started, or it ended with its
// last session). The one rule: hostd's list and kill, serve's clients and tmuxHas below all read it. Anything else it
// says is a failure, and tells nothing of the terminal. Each: its parts in order, a path between them.
export const GONE = [
  ["can't find session"],
  ['no sessions'],
  ['no server running'],
  ['server exited unexpectedly'], // it ended as this call came
  ['error connecting to ', '(No such file or directory)'],
  ['error connecting to ', '(Connection refused)'],
]
export const termGone = (said: string) =>
  GONE.some(([a, b = '']) => said.includes(b, said.indexOf(a!)) && said.includes(a!))
const NO_TMUX = 127 // the shell's: no such command
// A host without tmux has no terminals; a start there fails and says so.
export const noTerms = (code: number | null, said: string) => code === NO_TMUX || termGone(said)
// Exit 0: it runs. 1: gone, or its program ended and tmux keeps it for the exit code. 2: tmux could not say.
const ALIVE = `o=$(${TMUX.join(' ')} list-panes -t "=$1:" -F "#{pane_dead}" 2>&1)
r=$?
[ $r = ${NO_TMUX} ] && exit 1
[ $r = 0 ] && case "$o" in *0*) exit 0;; *) exit 1;; esac
case "$o" in ${GONE.map((x) => `*${x.map((y) => `"${y}"*`).join('')}`).join('|')}) exit 1;; esac
exit 2`
const OPTS = [
  ['set', '-g', 'status', 'off'],
  ['set', '-s', 'escape-time', '0'],
  ['set', '-g', 'history-limit', '50000'],
  // A terminal whose program ended stays for a moment: its clients, told once a second, learn the exit code.
  ['set', '-g', 'remain-on-exit', 'on'],
  ['set-hook', '-g', 'pane-died', 'run-shell -b "sleep 3; tmux -S #{socket_path} kill-pane -t #{hook_pane}"'],
]

// A plain attach's size again, after a control client's own (lib/term-control.ts).
const LATEST = [';', 'set', '-w', 'window-size', 'latest']
// One whose programs all ended but that stays (remain-on-exit) gives its name up: `new -A` would attach to it. Not killed:
// its other clients learn the exit code yet, and the server, if it was its last, would number its panes anew, so that
// pane-died's kill would hit a new one.
const ENDED = (name: string) => [
  'if-shell',
  '-t',
  `=${name}:`,
  '-F',
  // its name: for a session that is not there tmux reads another client's
  `#{&&:#{==:#{session_name},${name}},#{?#{W:#{P:#{?pane_dead,,1}}},,#{pane_dead}}}`,
  `rename-session -t =${name} "ended-#{pane_id}"`,
]
// Attaches to session `name`, else starts it in dir running cmd (the login shell without one). No dir: in that of the
// process that runs it, ssh's home.
export const tmuxNew = (name: string, dir?: string, cmd: string[] = []) => [
  ...TMUX,
  'start',
  ...OPTS.flatMap((o) => [';', ...o]),
  ';',
  ...ENDED(name),
  ';',
  'new',
  '-A',
  '-s',
  name,
  ...(dir === undefined ? [] : ['-c', dir]),
  ...cmd,
  ...LATEST,
]
// A terminal's id for as long as it runs: tmux numbers sessions anew with each server, and the start tells those apart.
const ID = '#{session_id}-#{session_created}'
export const termId = (v: string) => v.trim().slice(1) // without the session id's $
// Starts it with no client on it and prints its id; it fails if one has the name.
export const tmuxOpen = (name: string, dir?: string, cmd?: string[]) =>
  tmuxNew(name, dir, cmd).flatMap((x) => (x === '-A' ? ['-d', '-P', '-F', ID] : [x]))
// What a duckdock tmux argv does (the mocks fake it): new, attach or kill-session; undefined for any other argv.
export const tmuxVerb = (argv: string[]) =>
  argv[0] === TMUX[0] && argv[2] === TMUX[2] ? (argv[3] === 'start' ? 'new' : argv[3]) : undefined
const NAME_AT = tmuxNew('\0').indexOf('\0')
// A tmuxNew terminal's way back after serve's socket dropped: attach to its session. It fails (exit 1) once the session
// ended meanwhile; new -A would start its command again (a native agent that hostd took back).
export const tmuxAttach = (argv: string[]) =>
  tmuxVerb(argv) === 'new' ? [...TMUX, 'attach', '-t', `=${argv[NAME_AT]!}`] : undefined
// The same in control mode (lib/term-control.ts), for a tmuxNew or tmuxAttach argv: it leaves whose size it is.
export const tmuxControl = (argv: string[]) => [
  ...TMUX,
  '-u',
  '-C',
  ...argv.slice(TMUX.length, argv.at(-1) === 'latest' ? -LATEST.length : undefined),
]
// The session a tmuxNew or tmuxAttach argv is on.
export const tmuxName = (argv: string[]) =>
  tmuxVerb(argv) === 'attach' ? argv[argv.length - 1]!.slice(1) : argv[NAME_AT]!
export const tmuxHas = (name: string) => ['sh', '-c', ALIVE, 'sh', name]
// `=`: tmux takes a name's prefix too, and dd-w-1's is dd-w-10's.
export const tmuxKill = (name: string) => [...TMUX, 'kill-session', '-t', `=${name}`]
// Its sessions, a line each, by spaces (tmux prints a tab as _): the name, its id (termId), its pid, whether it ended, its last output (epoch seconds), whether its output is
// piped (tmuxPipe), its program's status (tmuxStatus, '' for none), its label (tmuxLabel, '' for none), the chat that controls it (tmuxAgent, '' for none), the command in it,
// then ' /' and its folder (a command has no '/').
export const tmuxList = [
  ...TMUX,
  '-u', // a folder's name as it is, whatever the locale
  'list-sessions',
  '-F',
  `#{session_name} ${ID} #{pane_pid} #{pane_dead} #{window_activity} #{pane_pipe} #{@dd_status} #{@dd_label} #{@dd_agent} #{pane_current_command} /#{pane_current_path}`,
]
// The human's name for a terminal, kept on its session with no space in it (labelOf reads it); '' unsets it.
export const tmuxLabel = (name: string, v: string) => [
  ...TMUX,
  'set',
  ...(v ? [] : ['-u']),
  '-t',
  `=${name}:`,
  '@dd_label',
  ...(v ? [encodeURIComponent(v)] : []),
]
// before 0.18.0: such a client does not take a terminal back as the human types in it, so tmux does: any keys do but
// the agent's own (@dd_typing) and a report of the mouse or the focus. A tmux that does not name them changes nothing.
const REPORT = '#{m/r:^-(H.* 1b$|l -t [^ ]+ "?[[][IOM<]),#{hook_arguments}}'
const KEEP = `#{||:#{==:#{hook_arguments},},#{||:#{==:#{@dd_agent},},#{||:#{@dd_typing},${REPORT}}}}`
const hook = (name: string) => [
  ...['set-hook', '-t', `=${name}:`, 'after-send-keys'],
  `if-shell -F '${KEEP}' '' 'set -u @dd_agent ; wait-for -S dd-said'`,
]
// The chat whose agent may type in a terminal, kept on its session; none unsets it. The human's typing does too
// (lib/term-control.ts). @dd_agents stays: what an agent began there may outlive its control (hostd/peer.ts).
export const tmuxAgent = (name: string, chat?: SessionId) => {
  const set = ['set', '-t', `=${name}:`]
  return [
    ...TMUX,
    ...(chat
      ? [...set, '@dd_agents', '1', ';', ...set, '@dd_agent', chat, ';', ...hook(name)]
      : [...set, '-u', '@dd_agent']),
  ]
}
// The first process of each terminal's pane, and 1 if an agent ever had the terminal.
export const tmuxPanes = [...TMUX, 'list-panes', '-a', '-F', '#{pane_pid} #{@dd_agents}']
// One argument of a command that tmux parses itself. After a raw newline, in quotes too, it drops the indent and a # line.
export const arg = (s: string) => `'${s.replaceAll("'", `'"'"'`).replaceAll('\n', `'"\\n"'`)}'`
// Types text as it is, then presses the keys by tmux's names, if the terminal is the chat's as tmux gets to it: a human
// who came meanwhile wins, and it prints 'taken'.
export const tmuxType = (name: string, chat: SessionId, text: string, keys: string[]) => {
  const send = `send-keys -t ${arg(`=${name}:`)}`
  const own = `set -t ${arg(`=${name}:`)}`
  const all = [
    `${own} @dd_typing 1`,
    text && `${send} -l -- ${arg(text)}`,
    keys.length && `${send} -- ${keys.map(arg).join(' ')}`,
    `${own} -u @dd_typing`,
  ]
  return [
    ...[...TMUX, 'if-shell', '-F', '-t', `=${name}:`, `#{==:#{@dd_agent},${chat}}`],
    ...[all.filter(Boolean).join(' ; '), 'display-message -p taken'],
  ]
}
// Its screen and the lines above it, as plain text, a wrapped line whole.
export const tmuxText = (name: string, above: number) => [
  ...TMUX,
  '-u',
  'capture-pane',
  '-p',
  '-J',
  '-t',
  `=${name}:`,
  '-S',
  `-${above}`,
]
export const labelOf = (v: string) => decodeURIComponent(v)
// It fails if another has the name.
export const tmuxRename = (name: string, to: string) => [...TMUX, 'rename-session', '-t', `=${name}`, to]
// A terminal's output, as it comes, to cmd (a shell command), which tmux runs on the host.
export const tmuxPipe = (name: string, cmd: string) => [...TMUX, 'pipe-pane', '-O', '-t', `=${name}:`, cmd]
// What a terminal's program says (osc-status.ts saidText), kept on its pane; '' unsets it.
export const tmuxStatus = (name: string, v: string) => [
  ...TMUX,
  'set',
  '-p',
  ...(v ? [] : ['-u']),
  '-t',
  `=${name}:`,
  '@dd_status',
  ...(v ? [v] : []),
]
// Bytes to its program as the terminal's own answer (osc-status.ts PROGRAM_REPLY), not a human's typing.
export const tmuxReply = (name: string, bytes: string) => [
  ...[...TMUX, 'send-keys', '-t', `=${name}:`, '-H'],
  ...[...bytes].map((c) => c.charCodeAt(0).toString(16)),
]
export const tmuxSaid = (name: string) => [...TMUX, 'display-message', '-p', '-t', `=${name}:`, '#{@dd_status}']
// Ends once some terminal's reader says so (tell), at once if one did since the last wait; it fails with tmux's server.
export const tmuxWait = (tell = false) => [...TMUX, 'wait-for', ...(tell ? ['-S'] : []), 'dd-said']
// Terminal n of a workspace, or of the host itself (none): its session's name, and back (a chat's, nativeName's, is none).
export const termName = (workspace: WorkspaceId | undefined, n: number) =>
  workspace === undefined ? `ddhost-${n}` : `dd-${workspace}-${n}`
export const termOf = (name: string): { workspace?: WorkspaceId; n: number } | undefined => {
  const m = /^(?:ddhost|dd-(.+))-(\d+)$/.exec(name)
  return m ? { ...(m[1] && { workspace: asWorkspaceId(m[1]) }), n: Number(m[2]) } : undefined
}
// The terminal of a chat's agent, its own TUI: its session's name, and back.
export const nativeName = (session: SessionId) => `dd-${session}-native`
export const nativeOf = (name: string) => {
  const m = /^dd-(.+)-native$/.exec(name)
  return m ? asSessionId(m[1]!) : undefined
}
// A shell at its prompt: nothing to lose as the terminal ends.
export const SHELL = /^-?(sh|bash|zsh|fish|dash|ksh|csh|tcsh|nu|elvish|xonsh)$/
