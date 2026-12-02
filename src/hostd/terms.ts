// host.terms, term.kill: the terminals of the host's workspaces. duckdock's own tmux server (src/tmux.ts) is their
// record: a session is named after its workspace and number, so the list outlives hostd and every client.
import { HostError, type Params, type WorkspaceId, type WorkspaceTerm } from '../protocol.ts'
import { SHELL, termName, termOf, tmuxKill, tmuxList } from '../tmux.ts'
import { runFile } from './proc.ts'

const run = (argv: string[]) => runFile(argv, { timeoutMs: 5000 })
// No tmux on the host (127), no server of ours, or no such session: nothing there. Any other failure is one: a list
// read as empty would close every client's tabs.
const none = (r: { code: number | null; stderr: string }) =>
  r.code === 127
  || /no server running|error connecting to .*\(No such file|error connecting to .*\(Connection refused|can't find session/.test(
    r.stderr,
  )
const failed = (r: { code: number | null; stderr: string }) =>
  new Error(`tmux: ${r.stderr.trim() || `exit ${r.code ?? 'timeout'}`}`)

// The shells with a program of theirs in front (their terminal's foreground group is another's), a script too.
async function inFront(pids: string[]): Promise<Set<string>> {
  if (!pids.length) return new Set()
  const r = await run(['ps', '-o', 'pid=,pgid=,tpgid=', '-p', pids.join(',')])
  return new Set(
    r.stdout.split('\n').flatMap((l) => {
      const [pid = '', pgid, tpgid] = l.trim().split(/\s+/)
      return pgid !== tpgid ? [pid] : []
    }),
  )
}

export async function workspaceTerms(workspaces: ReadonlySet<WorkspaceId>): Promise<WorkspaceTerm[]> {
  const r = await run(tmuxList)
  if (r.code !== 0) {
    if (none(r)) return []
    throw failed(r)
  }
  const rows = r.stdout.split('\n').flatMap((l) => {
    const [, session = '', pid = '', dead, name = ''] = /^(\S+) (\d+) (\d) (.*)$/.exec(l) ?? []
    const x = termOf(session)
    return x && dead === '0' && workspaces.has(x.workspace) ? [{ ...x, name, pid }] : []
  })
  const front = await inFront(rows.map((x) => x.pid))
  return rows.map(({ pid, ...x }) => ({ ...x, busy: !SHELL.test(x.name) || front.has(pid) })).sort((a, b) => a.n - b.n)
}

// force: the human said to end what runs in it.
export async function termKill(p: Params<'term.kill'>) {
  const x = p.force ? undefined : (await workspaceTerms(new Set([p.workspace]))).find((y) => y.n === p.n)
  if (x?.busy) throw new HostError('busy', `${x.name} runs in the terminal`)
  const r = await run(tmuxKill(termName(p.workspace, p.n)))
  if (r.code !== 0 && !none(r)) throw failed(r)
  return {}
}
