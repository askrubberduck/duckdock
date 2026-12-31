// host.terms, term.open, term.kill, term.rename, term.move: the terminals of the host, its workspaces and its chats. duckdock's own
// tmux server (src/lib/tmux.ts) is their record: a session is named after its workspace (none: the host's own) and number,
// or its chat, so the list outlives hostd and every client.
import { homedir } from 'node:os'
import { basename } from 'node:path'

import { quote } from '../lib/shell-words.ts'
import { Duration } from '../lib/time.ts'
import {
  labelOf,
  nativeName,
  nativeOf,
  noTerms,
  SHELL,
  termId,
  termName,
  termOf,
  tmuxAgent,
  tmuxAttach,
  tmuxControl,
  tmuxKill,
  tmuxLabel,
  tmuxList,
  tmuxNew,
  tmuxOpen,
  tmuxPipe,
  tmuxRename,
  tmuxStatus,
  tmuxText,
  tmuxType,
  tmuxWait,
} from '../lib/tmux.ts'
import { self } from '../node/bridge.ts'
import { limits } from '../node/limits.ts'
import { killGroup, pipeWrite, runFile } from '../node/proc.ts'
import {
  cleanName,
  HostError,
  type HostTerm,
  type Params,
  type Result,
  type SessionId,
  outlives,
  type ProgramSaid,
  readSaid,
  saidText,
  type WorkspaceId,
} from '../protocol.ts'
import { asSessionId } from '../protocol/ids.ts'
import { boxTermOf } from './box-terms.ts'
import type { End } from './splice.ts'
import { agentSaid, termAgents } from './term-agents.ts'

const run = (argv: string[]) => runFile(argv, { timeoutMs: 5000 })
// Any other failure of tmux is one: a list read as empty would close every client's tabs.
const failed = (r: { code: number | null; stderr: string }) =>
  new Error(`tmux: ${r.stderr.trim() || `exit ${r.code ?? 'timeout'}`}`)

// Each terminal's foreground group, by its own process (its shell): own: that group is its process's, so a shell is at
// its prompt; else a program of the shell's is in front, a script too. group: the process's own.
async function inFront(pids: string[]): Promise<Map<string, { own: boolean; leader: string; group: string }>> {
  if (!pids.length) return new Map()
  const r = await run(['ps', '-o', 'pid=,pgid=,tpgid=', '-p', pids.join(',')])
  return new Map(
    r.stdout.split('\n').flatMap((l) => {
      const [pid = '', group = '', leader = ''] = l.trim().split(/\s+/)
      return pid ? [[pid, { own: group === leader, leader, group }] as const] : []
    }),
  )
}

// Processes' commands by pid. One that is gone (a pipeline's first) has none.
async function argsOf(pids: string[]): Promise<Map<string, string>> {
  if (!pids.length) return new Map()
  const r = await run(['ps', '-ww', '-o', 'pid=,args=', '-p', pids.join(',')])
  return new Map(
    r.stdout.split('\n').flatMap((l) => {
      const [, pid, args] = /^\s*(\d+) (.*)$/.exec(l) ?? []
      return pid && args ? [[pid, args] as const] : []
    }),
  )
}

const WORD = /^(?!-)[\w.:-]+$/
// A path, its last part shown, unless it has a ':' (a URL), a leading '//' or a first part with a dot inside (a host
// name): the last part of those may be a token. Any other path's shows, localhost/TOKEN's too.
const PATH = /^(?!-|\/\/|.*\/-|[^/]+\.[^/]+\/)[\w./-]+$/
const NAME_MAX = 24
// What a terminal is called by its program's `ps` args. An argument may be a secret: only the first shows, as one plain
// word. After a flag none does: it may be the flag's value. Split on one space: an empty argument is the first.
function shownName(args: string, name: string) {
  const [path = '', arg = ''] = args.split(' ')
  const program = basename(path)
  if (!WORD.test(program)) return name.slice(0, NAME_MAX)
  const word = WORD.test(arg) ? arg : PATH.test(arg) ? basename(arg) : ''
  return `${program} ${word}`.slice(0, NAME_MAX).trimEnd()
}

// Our tmux's sessions whose program runs.
async function running() {
  const r = await run(tmuxList)
  if (r.code !== 0) {
    if (noTerms(r.code, r.stderr)) return []
    throw failed(r)
  }
  return r.stdout.split('\n').flatMap((l) => {
    const [
      ,
      session = '',
      id = '',
      pid = '',
      dead,
      at,
      piped,
      status = '',
      label = '',
      chat = '',
      name = '',
      dir = '',
    ] = /^(\S+) (\S+) (\d+) (\d) (\d+) (\d) (\S*) (\S*) (\S*) (.*?) \/(.*)$/.exec(l) ?? []
    return dead === '0'
      ? [
          {
            ...{ session, id: termId(id), name, pid, status, dir },
            at: Math.floor(Number(at) / 60) * Duration.Minute,
            piped: piped === '1',
            label: labelOf(label),
            agent: chat ? asSessionId(chat) : undefined,
          },
        ]
      : []
  })
}

// Whether a program runs in each terminal: one of its own, or one its shell has in front.
const busyIn = (rows: { id: string; pid: string; name: string }[], front: Awaited<ReturnType<typeof inFront>>) =>
  rows.map((x) => boxTermOf(x.id)?.busy ?? (!SHELL.test(x.name) || front.get(x.pid)?.own === false))

// A terminal's reader (term-status.ts), in place of any it has: an older duckdock's too, on the first list of this one.
const readBy = new Set<string>() // terminals' ids
const readStatus = (session: string) =>
  run(tmuxPipe(session, [...self(), 'hostd', '--osc', session].map(quote).join(' ')))

// A program that ended without a last word leaves its status on the pane: once its shell stays at the prompt (between two
// commands of a loop it is there for a moment), the pane and the reader forget it, or the next program would take it over.
const forget = (session: string, rest: ProgramSaid = {}) =>
  void run(tmuxStatus(session, saidText(rest))).then(() => readStatus(session))
const idle = new Map<string, number>() // since, by terminal's id
function stale(session: string, id: string, rest: ProgramSaid) {
  const since = idle.get(id) ?? Date.now()
  idle.set(id, since)
  if (Date.now() - since < 3000) return
  idle.delete(id)
  forget(session, rest)
}

// The terminals of these workspaces and the host's own.
async function termsOf(
  all: Awaited<ReturnType<typeof running>>,
  workspaces: ReadonlySet<WorkspaceId>,
): Promise<HostTerm[]> {
  const rows = all.flatMap(({ session, ...r }) => {
    const x = termOf(session)
    return x && (x.workspace === undefined || workspaces.has(x.workspace)) ? [{ ...x, session, ...r }] : []
  })
  // A terminal not read yet gets its reader (term-status.ts): its program's status shows from the next list on.
  // ponytail: a status said before the first list is missed; a tmux hook at the session's start if that bites.
  for (const x of rows) if (!x.piped || !readBy.has(x.id)) (readBy.add(x.id), void readStatus(x.session))
  const front = await inFront(rows.map((x) => x.pid))
  const busy = busyIn(rows, front)
  const leaders = rows.map((x, i) => (busy[i] && front.get(x.pid)?.leader) || '')
  const args = await argsOf(leaders.filter((x) => Number(x) > 0))
  return rows
    .map(({ session, workspace, n, id, label, agent, dir, at, status, name }, i) => {
      const own = agentSaid(leaders[i]!),
        { status: said, call } = own ?? readSaid(status),
        box = boxTermOf(id)?.box,
        shown = said && (busy[i] || outlives(said)) ? said : undefined // at the shell's prompt its program ended
      if (own && status) forget(session) // what the pane heard before or beside the agent's own word
      if (said && !shown) stale(session, id, call?.note ? { call } : {})
      else idle.delete(id)
      return {
        ...(workspace !== undefined && { workspace }),
        n,
        id,
        ...(label && { label }),
        ...(agent && { agent }),
        ...(box ? { box } : dir && { dir }),
        name: box ? 'sh' : shownName(args.get(leaders[i]!) ?? '', name),
        busy: busy[i]!,
        at,
        ...(shown && { status: shown }),
        ...(call && (call.note || shown) && { call }),
      }
    })
    .sort((a, b) => a.n - b.n)
}

export async function hostTerms(workspaces: ReadonlySet<WorkspaceId>): Promise<Result<'host.terms'>> {
  const all = await running()
  return {
    terms: await termsOf(all, workspaces),
    sessions: all.flatMap((x) => nativeOf(x.session) ?? []), // a removed chat's too: its agent runs
  }
}

// told: some terminal's program said something new. One wait on tmux, from the first terminal on (watch) till tmux's
// server ends with the last one. With no tmux to run, nothing is told.
const TOLD_MS = 300 // a program that says a lot is told of at most this often
export function termsWatch(told: () => void, binary: () => string | undefined) {
  const agents = termAgents({
    front: inFront,
    binary,
    told,
  })
  let child: Bun.Subprocess | undefined,
    waits = false,
    over = false
  const wait = async () => {
    while (!over) {
      child = Bun.spawn(tmuxWait(), { env: process.env, stdio: ['ignore', 'ignore', 'ignore'] })
      if ((await child.exited) !== 0 || over) return
      told()
      await Bun.sleep(TOLD_MS)
    }
  }
  return {
    watch: () => {
      void agents.watch()
      void (
        waits
        || over
        || ((waits = true),
        wait()
          .finally(() => ((waits = false), agents.rest()))
          .catch(() => {}))
      )
    },
    stop: () => ((over = true), child?.kill(), agents.stop()),
  }
}

// force: the human said to end what runs in it.
export async function termKill(p: Params<'term.kill'>) {
  const x = p.force
    ? undefined
    : (await termsOf(await running(), new Set(p.workspace && [p.workspace]))).find(
        (y) => y.workspace === p.workspace && y.n === p.n,
      )
  if (x?.busy) throw new HostError('busy', `${x.name} runs in the terminal`)
  const r = await run(tmuxKill(termName(p.workspace, p.n)))
  if (r.code !== 0 && !noTerms(r.code, r.stderr)) throw failed(r)
  return {}
}
export async function termRename(p: Params<'term.rename'>) {
  const r = await run(tmuxLabel(termName(p.workspace, p.n), p.label.trim() && cleanName(p.label, 'label')))
  if (r.code !== 0) throw failed(r)
  return {}
}
// Lets the chat's agent type in it; no session: only the human does.
export async function termGive(p: Params<'term.give'>) {
  const r = await run(tmuxAgent(termName(p.workspace, p.n), p.session))
  if (r.code !== 0) throw failed(r)
  return {}
}
// Whether it was still that chat's to type in.
export async function termType(x: Pick<HostTerm, 'workspace' | 'n'>, chat: SessionId, text: string, keys: string[]) {
  const r = await run(tmuxType(termName(x.workspace, x.n), chat, text, keys))
  if (r.code !== 0) throw failed(r)
  return r.stdout.trim() !== 'taken'
}
// Its screen and the lines above it, as plain text.
export async function termText(x: Pick<HostTerm, 'workspace' | 'n'>, above: number) {
  const r = await run(tmuxText(termName(x.workspace, x.n), above))
  if (r.code !== 0) throw failed(r)
  return r.stdout.trimEnd()
}
// make with the lowest free number of a place: tmux refuses a taken name, so two at once get two.
async function numbered(workspace: WorkspaceId | undefined, make: (name: string) => ReturnType<typeof run>) {
  for (let n = 1; ; n++) {
    const r = await make(termName(workspace, n))
    if (r.code === 0) return { n, out: r.stdout }
    if (!r.stderr.includes('duplicate session')) throw failed(r)
  }
}
export async function termMove(p: Params<'term.move'>): Promise<Result<'term.move'>> {
  if (p.to === p.workspace) throw new Error('the terminal is there already')
  const { n } = await numbered(p.to, (name) => run(tmuxRename(termName(p.workspace, p.n), name)))
  await run(tmuxAgent(termName(p.to, n))) // an agent types in its own workspace alone
  void readStatus(termName(p.to, n)) // its reader writes by the name it was given
  return { n }
}
// dir: the workspace's own, for one of a workspace. cmd: what runs there, no shell.
export async function termOpen(p: Params<'term.open'>, dir?: string, cmd?: string[]): Promise<Result<'term.open'>> {
  const { n, out } = await numbered(p.workspace, (name) =>
    runFile(tmuxOpen(name, p.dir ?? dir, cmd), { cwd: homedir(), env: loginEnv(), timeoutMs: 5000 }),
  )
  const id = termId(out)
  readBy.add(id)
  void readStatus(termName(p.workspace, n))
  return { n, id }
}
// A chat's own TUI: none running is no error.
export async function killNative(id: SessionId) {
  const r = await run(tmuxKill(nativeName(id)))
  if (r.code !== 0 && !noTerms(r.code, r.stderr)) throw failed(r)
}

// What an archive or a remove would end: the chats' own TUIs and the workspace's terminals. It never throws: a host
// whose tmux fails must still archive and remove.
// why: what of it runs (a shell at its prompt does not), or null. A list that failed is one: only force goes on.
// end: ends what runs by then, and waits till the programs are gone: one that still runs writes its files into a dir
// removed after. One that outlives limits.termEndMs is killed; a job that its shell put in the background is not waited
// for. Its result: why a terminal may still run, or null.
export async function openTerms(chats: ReadonlySet<SessionId>, workspace?: WorkspaceId) {
  const list = async () => {
    const all = await running()
    return {
      natives: all.filter((x) => chats.has(nativeOf(x.session)!)),
      shells: workspace === undefined ? [] : all.filter((x) => termOf(x.session)?.workspace === workspace),
    }
  }
  const said = (e: unknown) => (e instanceof Error ? e.message : String(e))
  const read = async () => {
    const { natives, shells } = await list()
    const busy = busyIn(shells, await inFront(shells.map((x) => x.pid))).filter(Boolean).length
    const why = [
      natives.length && `${natives.length} chat(s) open in the agent's terminal`,
      busy && `${busy} terminal(s) running a program`,
    ].filter(Boolean)
    return why.length ? why.join(', ') : null
  }
  return {
    why: await read().catch((e: unknown) => `terminals not read (${said(e)})`),
    async end(): Promise<string | null> {
      try {
        const { natives, shells } = await list()
        const mine = [...natives, ...shells]
        if (!mine.length) return null
        const front = await inFront(mine.map((x) => x.pid))
        // the terminal's own group and the one its shell has in front: the shell may go first
        const groups = new Set(mine.flatMap((x) => [x.pid, front.get(x.pid)?.leader]).map(Number))
        let failure: string | null = null
        for (const x of mine) {
          const r = await run(tmuxKill(x.session))
          if (r.code === 0 || noTerms(r.code, r.stderr)) continue
          failure = failed(r).message
          // it was not told to end: not waited for, nor killed
          for (const g of [x.pid, front.get(x.pid)?.leader]) groups.delete(Number(g))
        }
        const left = () => [...groups].filter((g) => g > 1 && alive(g))
        for (const until = Date.now() + limits.termEndMs; Date.now() < until && left().length;) await Bun.sleep(50)
        for (const g of left()) killGroup(g, 'SIGKILL')
        return failure
      } catch (e) {
        return said(e)
      }
    },
  }
}
// Whether a process of the group runs.
const alive = (group: number) => {
  try {
    return process.kill(-group, 0)
  } catch {
    return false
  }
}

// The first terminal's start makes tmux's server, with its environment for all later ones: the login's, not hostd's own.
const KEEP = /^(HOME|USER|LOGNAME|SHELL|PATH|LANG|LC_\w+|TMPDIR|TMUX_TMPDIR|XDG_\w+|SSH_AUTH_SOCK)$/
const loginEnv = () => ({
  ...Object.fromEntries(Object.entries(process.env).map(([k, v]) => [k, KEEP.test(k) ? v : undefined])),
  TERM: 'xterm-256color',
})
// start: its folder and command (else a shell), for one it starts. Attached alone it needs none: its terminal outlives
// the folder. No folder: the home.
export function termProcess(p: Params<'term.attach'>, start: { dir?: string; cmd?: string[] } = {}) {
  const argv = tmuxNew(
    p.session !== undefined ? nativeName(p.session) : termName(p.workspace, p.n),
    start.dir,
    start.cmd,
  )
  return Bun.spawn(tmuxControl(p.open ? argv : tmuxAttach(argv)!), {
    cwd: homedir(),
    env: loginEnv(),
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  })
}
// That process as a raw stream's end: it goes as the client does, and what is typed never waits for it.
export const termEnd = (t: ReturnType<typeof termProcess>): End => ({
  read: termOutput(t),
  write: (b) => void pipeWrite(t, b),
  end: () => {},
  kill: () => t.kill(),
})
async function* termOutput(t: ReturnType<typeof termProcess>) {
  const err = new Response(t.stderr).text()
  yield* t.stdout
  // why it died: a line of no block, which lib/term-control.ts keeps
  const why = (await Promise.race([err, Bun.sleep(500).then(() => '')])).trim()
  if (why) yield new TextEncoder().encode(`\n${why.split('\n').at(-1)}\n`)
}
