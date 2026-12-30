// A host's rows after one change: the one rule hosts/conn.ts, ws.ts and the mock fold hostd's rows by. New lists, the host's
// other fields kept. A new row goes last and a changed one keeps its place: each list keeps creation order (the
// sidebar's).
import type { HostState, RowChange } from '../types.ts'

const put = <T extends { id: string }>(xs: T[], x: T) =>
  xs.some((y) => y.id === x.id) ? xs.map((y) => (y.id === x.id ? x : y)) : [...xs, x]

export function applyRow(h: HostState, c: RowChange): HostState {
  if ('session' in c) return { ...h, sessions: put(h.sessions, c.session) }
  if ('removed' in c) return { ...h, sessions: h.sessions.filter((x) => x.id !== c.removed) }
  if ('project' in c) return { ...h, projects: put(h.projects, c.project) }
  if ('projectRemoved' in c) return { ...h, projects: h.projects.filter((x) => x.id !== c.projectRemoved) }
  if ('workspace' in c) return { ...h, workspaces: put(h.workspaces, c.workspace) }
  return { ...h, workspaces: h.workspaces.filter((x) => x.id !== c.workspaceRemoved) }
}
