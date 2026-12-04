import { HANDLE_HELD_MS, handleFor, heldHandles, renamed } from '../ducks.ts'
import { isKind, type ProjectId, type SessionId } from '../protocol.ts'
import type { HandleAsk } from './hub-member.ts'
import type { Ctx, Deps } from './sessions.ts'

// The chats' handles (ducks.ts): one for a chat coming to a project, a restored chat's, and the origin's hub's.
export function createHandles(cx: Deps, mods: () => Ctx) {
  const { db, must, broadcast } = cx
  const chatsIn = (project: ProjectId) => db.list().filter((x) => x.workspace.projectId === project)
  // What a project's chats but one hold (ducks.ts heldHandles): their handles and aliases, their ids (a handle never
  // shadows an id), and the names the board's posts of the last week carry (a removed chat's too).
  const heldIn = (project: ProjectId, but?: SessionId) => {
    const now = Date.now(),
      cs = chatsIn(project).filter((x) => x.id !== but),
      held = heldHandles(cs, now)
    for (const c of cs) held.add(c.id)
    for (const h of mods().boardHandles(project, now - HANDLE_HELD_MS, but)) held.add(h)
    return held
  }
  // A handle for a chat coming to a project: want (a moved chat's) if free, else its workspace's breed or the next.
  const handleIn = (project: ProjectId, ws: string, want?: string) => {
    const held = heldIn(project)
    return want && !held.has(want) ? want : handleFor(ws, held)
  }
  // A chat back from its archive whose handle another took meanwhile: a new one, less the aliases others hold now.
  function rehome(id: SessionId) {
    const s = must(id)
    const held = heldIn(s.workspace.projectId, id)
    if (s.handle && held.has(s.handle)) {
      db.setHandle(
        id,
        handleFor(s.workspace.name, held),
        (s.aliases ?? []).filter((a) => !held.has(a)),
      )
      broadcast('session', must(id))
    }
    void syncHandle(id) // live again on the hub too
  }
  // The handles of a project's origin, one set across its hosts (DD-237): the hub's answer to a chat's ask (server.ts
  // handlesVia). null: no origin, no hub, or none answering (the local one stands till the next join). A rename's
  // (fixed) refusal is thrown.
  let viaHub: (q: HandleAsk) => Promise<string> | null = () => null
  async function fromHub(project: ProjectId, q: Omit<HandleAsk, 'origin'>) {
    const origin = mods().boardOrigin(project),
      r = origin && viaHub({ ...q, origin })
    if (!r) return null
    return r.catch((e: unknown) => {
      if (q.fixed && isKind(e, 'refused')) throw e
      return null
    })
  }
  // A chat's handle and aliases to its origin's hub (a join, a restore, a move): one the hub gives another is renamed
  // here, its old one kept as an alias (the hub learns it at the next sync).
  async function syncHandle(id: SessionId) {
    const s = db.get(id)
    if (!s?.handle) return
    const gone = s.archivedAt ?? s.workspace.archivedAt
    const got = await fromHub(s.workspace.projectId, {
      chat: id,
      ws: s.workspace.name,
      key: s.handle,
      aliases: s.aliases ?? [],
      ...(gone !== undefined && { gone }),
    })
    const now = db.get(id)
    if (!got || !now || got === now.handle || heldIn(now.workspace.projectId, id).has(got)) return
    const r = renamed(now, new Set(), got)
    db.setHandle(id, r.handle, r.aliases)
    broadcast('session', must(id))
  }

  const api = {
    // Where a chat's handle is asked (server.ts: the hub in process, else this host's hub, else none).
    handlesVia(f: typeof viaHub) {
      viaHub = f
    },
    // A join of this host's hub taken: each chat whose handle is still held goes to it again, a clash renamed here.
    handlesAgain() {
      const now = Date.now()
      for (const s of db.list()) if (heldHandles([s], now).size) void syncHandle(s.id)
    },
  }
  return { api, heldIn, handleIn, rehome, fromHub, syncHandle }
}
