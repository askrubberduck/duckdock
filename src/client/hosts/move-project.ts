// What a sidebar row moves to another host, both frontends' rule, and the move itself: a project's
// goes one workspace or chat at a time.
import { t } from '../../i18n/index.ts'
import type { Project, ProjectId, Session, Workspace } from '../../protocol.ts'
import { parentOf } from '../chat/children.ts'
import type { MoveChatOpts, MoveChatResult, MoveOpts, MoveResult } from '../move.ts'
import { msg, wsLabel } from '../store.ts'
import type { HostState } from '../types.ts'

export type Moving = { k: 'ws'; w: Workspace } | { k: 'chat'; s: Session } | { k: 'project'; p: Project }
// A chat outside the project's folder moves with its workspace, a subchat with its parent; a reviewer stays. A project
// of the chats layout moves whole. null: the row does not move.
export function movingOf({ p, w, s }: { p?: Project; w?: Workspace; s?: Session }): Moving | null {
  if (w?.archivedAt || s?.archivedAt || (s && parentOf(s))) return null
  if (w && w.mode !== 'folder') return { k: 'ws', w }
  if (s) return { k: 'chat', s }
  return !w && p?.layout === 'chats' ? { k: 'project', p } : null
}
export const movingName = (m: Moving) => (m.k === 'ws' ? wsLabel(m.w) : m.k === 'chat' ? m.s.title : m.p.name)

// How this side moves one (ws.ts over serve, move.ts in the TUI's process).
export interface Movers {
  moveWorkspace: (from: string, to: string, o: MoveOpts, log: (s: string) => void) => Promise<MoveResult>
  moveChat: (from: string, to: string, o: MoveChatOpts, log: (s: string) => void) => Promise<MoveChatResult>
}
type Moved = Workspace | Session
// What of host h moved into project on to. landed: one did. o: a lone workspace's. A project's live worktrees and tasks
// go first, then its folder's chats: one that is refused stays (left: why) and the rest go on, so a second run moves
// what stayed. A lone one's refusal is thrown.
export async function moveRow(
  by: Movers,
  h: HostState,
  what: Moving,
  to: string,
  project: ProjectId,
  landed: (from: Moved, there: Moved) => void,
  log: (s: string) => void,
  o: Pick<MoveOpts, 'chats' | 'onDiverged'> = {},
) {
  const one = async (m: Exclude<Moving, { k: 'project' }>) => {
    if (m.k === 'chat') {
      const r = await by.moveChat(h.name, to, { session: m.s.id, project }, log)
      landed(m.s, r.session)
      return r
    }
    const task = m.w.mode === 'task' && { task: true as const }
    const r = await by.moveWorkspace(h.name, to, { workspace: m.w.id, project, ...task, ...o }, log)
    if (!('diverged' in r)) landed(m.w, r.workspace)
    return r
  }
  if (what.k !== 'project') return one(what)
  const left: string[] = [],
    missingSecrets = new Set<string>(),
    envDropped = new Set<string>()
  const wss = h.workspaces.filter((w) => w.projectId === what.p.id && !w.parent),
    chats = h.sessions.filter((s) => wss.some((w) => w.id === s.workspace.id && w.mode === 'folder'))
  for (const m of [...wss.map((w) => movingOf({ w })), ...chats.map((s) => movingOf({ s }))]) {
    if (!m || m.k === 'project') continue
    try {
      const r = await one(m)
      if ('diverged' in r) throw new Error(t('move.diverged', { branch: r.diverged, host: to }))
      r.missingSecrets.forEach((x) => missingSecrets.add(x))
      r.envDropped.forEach((x) => envDropped.add(x))
    } catch (e) {
      const why = msg(e),
        name = movingName(m)
      left.push(why.includes(name) ? why : `${name}: ${why}`)
    }
  }
  return { left, missingSecrets: [...missingSecrets], envDropped: [...envDropped] }
}
