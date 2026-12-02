// host.terms, term.kill: the terminals of the host's workspaces. duckdock's own tmux server (src/tmux.ts) is their
// record: a session is named after its workspace and number, so the list outlives hostd and every client.
import type { Params, WorkspaceId, WorkspaceTerm } from '../protocol.ts'
import { SHELL, termName, termOf, tmuxKill, tmuxList } from '../tmux.ts'
import { runFile } from './proc.ts'

const run = (argv: string[]) => runFile(argv, { timeoutMs: 5000 })
// No tmux on the host (127), no server of ours, or no such session: nothing there. Any other failure is one: a list
// read as empty would close every client's tabs.
const none = (r: { code: number | null; stderr: string }) =>
  r.code === 127 || /no server running|error connecting to .*\(No such file|can't find session/.test(r.stderr)
const failed = (r: { code: number | null; stderr: string }) =>
  new Error(`tmux: ${r.stderr.trim() || `exit ${r.code ?? 'timeout'}`}`)

export async function workspaceTerms(workspaces: ReadonlySet<WorkspaceId>): Promise<WorkspaceTerm[]> {
  const r = await run(tmuxList)
  if (r.code !== 0) {
    if (none(r)) return []
    throw failed(r)
  }
  return r.stdout
    .split('\n')
    .flatMap((l) => {
      const at = l.indexOf(' '),
        name = l.slice(at + 1)
      const x = termOf(l.slice(0, at))
      return x && workspaces.has(x.workspace) ? [{ ...x, name, busy: !SHELL.test(name) }] : []
    })
    .sort((a, b) => a.n - b.n)
}

export async function termKill(p: Params<'term.kill'>) {
  const r = await run(tmuxKill(termName(p.workspace, p.n)))
  if (r.code !== 0 && !none(r)) throw failed(r)
  return {}
}
