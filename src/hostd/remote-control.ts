// Remote Control: a Claude chat (AGENT_TRAITS remote) linked to a claude.ai code session, both ways. The agent itself
// keeps the link (Adapter.remoteOn) and reads its own login: hostd sees no token and sends nothing. What hostd holds
// is the switch (sessions.remote: the link's id and page), the agent that runs for it (no idle stop), and a link lost.
// What the human does on claude.ai comes back as the agent's events (sessions/turns.ts said).
import { REMOTE_CLAUDE_ONLY, remoteCheck, traitsOf } from '../agents.ts'
import type { Lifetime } from '../lib/lifetime.ts'
import { limits } from '../node/limits.ts'
import {
  type Adapter,
  HostError,
  isKind,
  type Params,
  type Session,
  type SessionId,
  type WorkspaceId,
} from '../protocol.ts'
import type { Db } from './db.ts'

// What remote needs of the chats (sessions/turns.ts).
interface Chats {
  linkAgent(id: SessionId): Promise<Adapter>
  unread(id: SessionId): boolean
  redactFor<T>(id: SessionId, v: T): T
  note(id: SessionId, message: string): void
  changed(id: SessionId): Session
}
// A chat's link, from its switch-on (no row yet) to its off, which drops the record: an answer that finds another one,
// or none, came too late. a: the agent that holds it; fails: how often in a row it was lost, next: when it is
// tried again.
type Link = { a?: Adapter; fails: number; next: number }

export function createRemote(db: Db, chats: Chats) {
  const links = new Map<SessionId, Link>()
  let down = false // hostd stops: Remote stays on, to link again at the next start

  const unlink = (a?: Adapter) => void a?.remoteOff?.().catch(() => {}) // an agent that stops takes its link with it
  function drop(id: SessionId) {
    unlink(links.get(id)?.a)
    links.delete(id)
  }
  function off(id: SessionId, why?: string) {
    drop(id)
    if (down || !db.has(id)) return
    db.setRemote(id, null)
    if (why) chats.note(id, `Remote Control: ${why}`)
    chats.changed(id)
  }
  function lost(id: SessionId, message: string, final?: boolean) {
    const l = links.get(id)
    if (down || !l) return
    if (final) return off(id, message)
    l.a = undefined
    l.next = Date.now() + Math.min(2 ** l.fails, 60) * limits.remoteTickMs // a claude that dies at its start says so each time
    if (l.fails++) return
    chats.note(
      id,
      `Remote Control: not connected (${message}); duckdock tries again. Turn it off and on to get a new link`,
    )
  }

  async function connect(id: SessionId, l: Link, a: Adapter) {
    if (links.get(id) !== l) return
    if (!a.remoteOn) throw new HostError('refused', REMOTE_CLAUDE_ONLY)
    const row = db.remote(id)
    l.a = a
    const r = await a.remoteOn({ name: chats.redactFor(id, db.get(id)!.title), session: row?.id })
    if (down) return row ? undefined : unlink(a) // a stored link comes back at the next start
    if (links.get(id) !== l || l.a !== a) return links.get(id)?.a === a ? undefined : unlink(a) // off, then on again: a's
    l.fails = l.next = 0
    if (r.id === row?.id && r.url === row.url) return
    db.setRemote(id, r)
    chats.changed(id)
  }
  // The link of a chat with Remote on, on the agent that runs now. One that has not read the chat's history yet gets no
  // message from claude.ai: the next message from duckdock brings it, then the link.
  async function relink(id: SessionId, a: Adapter) {
    if (down || !db.remote(id) || chats.unread(id)) return
    const l = links.get(id) ?? { fails: 0, next: 0 }
    if (l.a === a) return
    links.set(id, l)
    await connect(id, l, a).catch((e: Error) => {
      if (links.get(id) === l && l.a === a) lost(id, e.message, isKind(e, 'refused'))
    })
  }
  // Each chat with Remote on has its agent up, on the settings of now, and linked: after hostd's start, a crash, a
  // changed trust or a network gone. One at a time.
  let sweeping = false
  async function sweep() {
    if (sweeping) return
    sweeping = true
    for (const id of db.remotes()) {
      if (down) break
      const s = db.get(id)
      if (!s) continue
      if (!traitsOf(s.agent).remote) {
        off(id, REMOTE_CLAUDE_ONLY) // the chat went on with another agent
        continue
      }
      if (s.status === 'released' || chats.unread(id)) continue
      const l = links.get(id) ?? { fails: 0, next: 0 }
      if (Date.now() < l.next) continue
      links.set(id, l)
      await chats.linkAgent(id).then(
        (a) => relink(id, a),
        (e: Error) => lost(id, e.message),
      )
    }
    sweeping = false
  }

  return {
    async set(p: Params<'session.remote'>): Promise<Session> {
      const s = chats.changed(p.session),
        id = s.id
      if (!p.on) {
        off(id) // wins over an on under way
        return chats.changed(id)
      }
      remoteCheck(s.agent, p, chats.unread(id))
      if (db.remote(id)) return s
      if (links.has(id)) throw new Error('Remote Control is still being switched on; try again')
      if (s.workspace.archivedAt) throw new Error(`workspace ${s.workspace.name} is archived; restore it first`)
      const l: Link = { fails: 0, next: 0 }
      links.set(id, l)
      await chats
        .linkAgent(id)
        .then((a) => connect(id, l, a))
        .catch((e: Error) => links.get(id) === l && off(id, e.message))
      return chats.changed(id)
    },

    // The chat's agent started, and one whose link ended by itself.
    started: (id: SessionId, a: Adapter) => void relink(id, a),
    lost,
    // The chat was removed.
    drop,
    // Its workspace was archived: its agents stopped, and Remote goes off with them.
    archived(ws: WorkspaceId) {
      for (const id of new Set([...links.keys(), ...db.remotes()])) if (db.get(id)?.workspace.id === ws) off(id)
    },
    // hostd started.
    resume(life: Lifetime) {
      life.add(() => void (down = true))
      void sweep()
      life.every(limits.remoteTickMs, () => void sweep(), { unref: true, name: 'timer remote control' })
    },
  }
}

export type Remote = ReturnType<typeof createRemote>
