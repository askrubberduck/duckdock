// A host's rows after one change: the one rule hosts/conn.ts, ws.ts and the mock fold hostd's rows by. New lists, the host's
// other fields kept. A new row goes last and a changed one keeps its place: each list keeps creation order (the
// sidebar's).
import type { GoneChats, SessionId } from '../../protocol.ts'
import type { HostState, RowChange } from '../types.ts'

const put = <T extends { id: string }>(xs: T[], x: T) =>
  xs.some((y) => y.id === x.id) ? xs.map((y) => (y.id === x.id ? x : y)) : [...xs, x]

export function applyRow(h: HostState, c: RowChange): HostState {
  if ('session' in c) return { ...h, sessions: put(h.sessions, c.session) }
  if ('removed' in c) {
    const s = h.sessions.find((x) => x.id === c.removed)
    return {
      ...h,
      sessions: h.sessions.filter((x) => x !== s),
      ...(s && { gone: { ...h.gone, [s.id]: { title: s.title, agent: s.agent } } }),
    }
  }
  if ('project' in c) return { ...h, projects: put(h.projects, c.project) }
  if ('projectRemoved' in c) return { ...h, projects: h.projects.filter((x) => x.id !== c.projectRemoved) }
  if ('workspace' in c) return { ...h, workspaces: put(h.workspaces, c.workspace) }
  return { ...h, workspaces: h.workspaces.filter((x) => x.id !== c.workspaceRemoved) }
}

// Chat id of host h by its name and agent: a live chat's, else a removed one's last.
export const chatNamed = (h: Pick<HostState, 'sessions' | 'gone'>, id: string): GoneChats[SessionId] | undefined =>
  h.sessions.find((x) => x.id === id) ?? h.gone?.[id as SessionId]
