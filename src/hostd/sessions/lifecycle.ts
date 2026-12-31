// A chat's lifecycle: rewound, renamed, released and reclaimed, archived and restored, removed.
import type { flights } from '../../lib/cache.ts'
import { renamed } from '../../lib/ducks.ts'
import { nativeCmd } from '../../native-cmd.ts'
import { removeCheckpoints } from '../../node/git.ts'
import {
  cleanName,
  HostError,
  shelved,
  type AgentEvent,
  type Params,
  type Session,
  type SessionId,
  type SessionStatus,
} from '../../protocol.ts'
import { killNative, openTerms } from '../terms.ts'
import type { createAgent } from './agent.ts'
import type { createHandles } from './handles.ts'
import type { createUsageLimits } from './limits.ts'
import type { Live } from './live.ts'
import type { createMessageQueue } from './queue.ts'
import type { Ctx, Deps } from './sessions.ts'
import type { createShells } from './shell.ts'
import type { createSessionTitles } from './titles.ts'

// What a chat's lifecycle needs of createTurns' own closure: its live chats, the removals under way, and its calls.
type Port = Pick<
  ReturnType<typeof createAgent>,
  'adapterFor' | 'stopAdapter' | 'resetAgent' | 'nameAgent' | 'dropHook' | 'nativeMcp' | 'nativeOf'
>
  & Pick<ReturnType<typeof createHandles>, 'heldIn' | 'fromHub' | 'rehome'>
  & Pick<ReturnType<typeof createSessionTitles>, 'cancelTitle' | 'retitle'>
  & Pick<ReturnType<typeof createShells>, 'stopShells'> & {
    lives: Map<SessionId, Live>
    removingSessions: ReturnType<typeof flights<{}>>
    live: (id: SessionId) => Live
    append: (id: SessionId, e: AgentEvent) => unknown
    liveSession: (id: SessionId) => Session
    notReleased: (s: Session) => void
    notMidTurn: (s: Session) => void
    eventAt: (s: Session, seq: number, max: number) => void
    syncTodos: (id: SessionId) => boolean
    setStatus: (id: SessionId, status: SessionStatus) => void
    cutShort: (s: Session, why: string, quiet?: boolean) => void
    dropFiles: (s: Session) => void
    msgQueue: ReturnType<typeof createMessageQueue>
    limits: ReturnType<typeof createUsageLimits>
    changed: (id: SessionId) => Session
  }

export function createLifecycle(cx: Deps, mods: () => Ctx, t: Port) {
  const { db, settings, must, redact, broadcast, mcp } = cx
  const { lives, removingSessions, live, append, liveSession, notReleased, notMidTurn, eventAt, syncTodos } = t
  const { setStatus, cutShort, dropFiles, msgQueue, limits, adapterFor, stopAdapter, resetAgent, nameAgent } = t
  const { dropHook, nativeMcp, nativeOf, stopShells, cancelTitle, retitle, heldIn, fromHub, rehome, changed } = t
  // What its agent's own TUI resumes, where and by what
  const nativeAt = (s: Session) => {
    const exe = settings.exe(s.agent)
    return { agentSessionId: s.agentSessionId, dir: s.workspace.dir, ...(exe && { exe }) }
  }
  // The chat and its subchats, theirs too, that may run in their agent's own TUI: a released chat's alone starts.
  const inTui = (s: Session): SessionId[] => [
    ...(s.status === 'released' ? [s.id] : []),
    ...db.subchats(s.id).flatMap(inTui),
  ]
  // Ends them. Such a chat is idle then, so a client that opens it starts no TUI; one whose end failed stays released, so
  // no send starts the agent beside it.
  const endTui = async (s: Session) => {
    const ids = inTui(s)
    if (!ids.length) return
    const failed = await (await openTerms(new Set(ids))).end()
    if (failed)
      return broadcast('notice', {
        workspace: s.workspace.id,
        text: `✕ ${s.title}: the agent's terminal may still run: ${failed}`,
      })
    for (const id of ids) {
      db.setStatus(id, 'idle') // not setStatus: no turn ended
      broadcast('session', must(id))
    }
  }
  const reclaiming = new Set<SessionId>() // native() starts no TUI while its chat is taken back
  const api = {
    // A settled chat's next turn starts an agent with no earlier context, as after the agent's own clear. Its events
    // stay, and the clients fold them (a bot's conversation each day, bots/look.ts). Background work of the agent ends
    // with it: a wait for it could hold the bot's looks for good.
    async fresh(id: SessionId) {
      const s = liveSession(id)
      notMidTurn(s)
      db.setAlarm(s.id, null)
      const stopped = stopAdapter(s.id, 'idle')
      resetAgent(s.id)
      append(s.id, { type: 'cleared' })
      syncTodos(s.id)
      await stopped
      return changed(s.id)
    },
    // session.rewind, see protocol.ts.
    async rewind(p: Params<'session.rewind'>) {
      await lives.get(p.session)?.ending
      const s = liveSession(p.session)
      notReleased(s)
      notMidTurn(s)
      mods().notDelivering(s)
      eventAt(s, p.seq, s.lastSeq - 1)
      msgQueue.clear(s.id, false) // written after the point it rewinds to
      db.setAlarm(s.id, null)
      const stopped = stopAdapter(s.id, 'rewound') // drops the adapter before its first await: a send from here on starts afresh
      resetAgent(s.id)
      limits.clear(s.id, false)
      append(s.id, { type: 'rewound', to: p.seq })
      syncTodos(s.id)
      await stopped
      return changed(s.id)
    },
    // A new title, a new handle (its old one kept as an alias, still tagged), or both.
    async rename(p: Params<'session.rename'>) {
      let s = liveSession(p.session)
      if (p.handle !== undefined && p.handle !== s.handle) {
        const { aliases } = renamed(s, heldIn(s.workspace.projectId, s.id), p.handle) // refused here first
        await fromHub(s.workspace.projectId, { chat: s.id, ws: s.workspace.name, key: p.handle, aliases, fixed: true })
        s = liveSession(p.session) // as it is after the hub's answer
        const r = renamed(s, heldIn(s.workspace.projectId, s.id), p.handle)
        db.setHandle(s.id, r.handle, r.aliases)
      }
      if (p.title !== undefined) {
        const l = live(s.id)
        cancelTitle(s.id)
        retitle(s.id, cleanName(redact(p.title, l.secrets), 'title')) // redacted first: cleanName joins whitespace
        db.setRenamed(s.id, true)
        nameAgent(s.id)
      } else broadcast('session', must(s.id))
      return must(s.id)
    },
    async release(p: Params<'session.release'>) {
      // again after each await: archived meanwhile, it or its workspace, no TUI starts
      const open = () => {
        const s = liveSession(p.session)
        mods().liveWs(s.workspace.id)
        return s
      }
      open()
      await stopAdapter(p.session, 'released')
      const s = open(),
        at = nativeAt(s)
      setStatus(s.id, 'released')
      if (!at.agentSessionId) return at // the client takes it back
      const servers = await nativeMcp(s)
      open()
      return { ...at, cmd: nativeCmd(s.agent, at.agentSessionId, at.exe, servers) }
    },
    // Its agent's own TUI, for term.attach to start: a released chat's alone.
    native(id: SessionId) {
      const s = liveSession(id)
      mods().liveWs(s.workspace.id)
      if (s.status !== 'released' || reclaiming.has(id)) throw new Error(`session ${id} is not released`)
      const { agentSessionId, dir, exe } = nativeAt(s)
      if (!agentSessionId) throw new Error(`session ${id} has no agent session`)
      return { dir, cmd: nativeCmd(s.agent, agentSessionId, exe, nativeOf(s.id)) }
    },

    async reclaim(p: Params<'session.reclaim'>) {
      const s = liveSession(p.session)
      reclaiming.add(s.id)
      let stopped: Promise<unknown>
      try {
        // Released till its own TUI ends: no send starts the agent beside it on one agent session.
        await killNative(s.id)
        stopped = stopAdapter(s.id, 'released')
        setStatus(s.id, 'idle') // before the await: native() starts no agent from here on
      } finally {
        reclaiming.delete(s.id)
      }
      await stopped
      await adapterFor(s)
      return {}
    },

    // Refuses an archive or a remove (to) that the human did not force while the chat runs in its agent's own TUI: hostd
    // cannot see whether that agent works.
    async notInTui(id: SessionId, to: 'archive' | 'remove') {
      const s = must(id),
        ids = inTui(s)
      if (ids.length && (await openTerms(new Set(ids))).why)
        throw new HostError('busy', `chat ${s.title} is open in the agent's terminal; pass force to ${to} anyway`)
    },
    // A chat's subchats go with it, archive and restore too.
    remove(p: Params<'session.remove'>) {
      return removingSessions.run(p.session, async () => {
        const s = must(p.session)
        for (const c of db.subchats(s.id)) await api.remove({ session: c.id })
        cancelTitle(s.id)
        stopShells(s.id)
        msgQueue.clear(s.id, false)
        await endTui(must(s.id))
        await stopAdapter(s.id, 'released') // the chat goes, and its line with it
        for (const w of [s.workspace, ...db.treesOf(s.workspace.id)])
          await removeCheckpoints(w.repoPath, s.id).catch(() => {}) // outside git: nothing to drop
        await stopAdapter(s.id, 'released') // belt: liveSession should have kept any new one from starting
        mcp?.drop(s.id) // a released chat's TUI token (stopAdapter drops only a running agent's)
        db.remove(s.id)
        mods().childNews(s.id) // a wait for it ends
        if (!s.parent && !s.archivedAt) mods().boardChat(s, 'gone') // an archived one said its gone already
        lives.delete(s.id)
        dropFiles(s)
        dropHook(s.id)
        broadcast('removed', { session: s.id })
        return {}
      })
    },
    // Flagged first, so liveSession refuses a send from here on; then its agent and shells stop, a turn cut short.
    // Its row, log, agent session and attachments stay: restore goes on with them.
    async archive(p: Params<'session.archive'>) {
      const s = must(p.session)
      if (removingSessions.has(s.id)) throw new Error(`session ${s.id} is being removed`)
      if (s.archivedAt) throw new Error(`chat ${s.title} is archived already`)
      limits.clear(s.id, false)
      msgQueue.clear(s.id, false)
      cancelTitle(s.id)
      db.setChatArchived(s.id, Date.now())
      mods().childNews(s.id) // a wait for it ends
      if (!s.parent) mods().boardChat(s, 'gone')
      stopShells(s.id)
      await stopAdapter(s.id, 'archived')
      mcp?.drop(s.id) // a released chat's TUI token
      cutShort(must(s.id), 'stopped: chat archived')
      for (const c of db.subchats(s.id)) if (!c.archivedAt) await api.archive({ session: c.id })
      await endTui(must(s.id)) // its subchats' too, those archived before it
      return changed(s.id)
    },
    // Its next send resumes the agent session it had.
    restore(p: Params<'session.restore'>) {
      const s = must(p.session)
      if (!s.archivedAt) throw new Error(`chat ${s.title} is not archived`)
      if (s.workspace.archivedAt) throw new Error(`workspace ${s.workspace.name} is archived; restore it first`)
      if (s.talk && db.list().some((x) => x.talk && x.helper === s.helper && !shelved(x)))
        throw new HostError('refused', 'this helper has a newer conversation')
      db.setChatArchived(s.id, null)
      rehome(s.id)
      // those archived with it, or after: one the human archived before stays, as one in an archived workspace does
      for (const c of db.subchats(s.id))
        if (c.archivedAt && c.archivedAt >= s.archivedAt && !c.workspace.archivedAt) api.restore({ session: c.id })
      return changed(s.id)
    },
  }
  return { api }
}
