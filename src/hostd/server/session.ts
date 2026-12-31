import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { eventBytes, fit, HEAVY } from '../../node/limits.ts'
import { type AgentKind, HostError, type SessionEvent } from '../../protocol.ts'
import type { TicketView } from '../../trackers/tickets.ts'
import type { createAgentCatalog } from '../agents/catalog.ts'
import type { createAlarms } from '../alarms.ts'
import type { createAway } from '../away.ts'
import type { Db } from '../db.ts'
import type { createFactory } from '../factory/factory.ts'
import type { Remote } from '../remote-control.ts'
import type { createReview } from '../review.ts'
import type { Sessions } from '../sessions/sessions.ts'
import type { createTrackers } from '../trackers/trackers.ts'
import type { Sock } from './connections.ts'
import type { Handlers } from './requests.ts'

type SessionDeps = Pick<ReturnType<typeof createAgentCatalog>, 'checkModel' | 'noteCommands' | 'agentModels'> & {
  tmp: string
  db: Db
  sessions: Sessions
  line: ReturnType<typeof createFactory>
  review: ReturnType<typeof createReview>
  remote: Remote
  trackers: ReturnType<typeof createTrackers<Sock>>
  alarms: ReturnType<typeof createAlarms>
  away: ReturnType<typeof createAway>
  signedOut: () => Promise<AgentKind[]>
}

// A chat's methods: the human's from a client, and an agent's own (start, tell, read, review) by its token.
export function sessionHandlers({
  tmp,
  db,
  sessions,
  line,
  review,
  remote,
  trackers,
  alarms,
  away,
  signedOut,
  checkModel,
  noteCommands,
  agentModels,
}: SessionDeps) {
  const handlers = {
    'session.create': (p) => sessions.create(p, checkModel),
    'session.configure': (p) => {
      // else a paired device, which may not change a bot, gives its conversation other rights
      if (db.get(p.session)?.talk)
        throw new HostError('refused', "this chat's model and rights are the helper's: helper.put")
      return sessions.configure(p, checkModel)
    },
    'session.rename': sessions.rename,
    'session.rewind': sessions.rewind,
    'session.fork': (p) => sessions.fork(p, checkModel),
    'session.return': sessions.return,
    'session.import': sessions.import,
    'session.list': () => sessions.list(),
    // never a relay; the human's own send
    'session.send': (p) => (sessions.boardHuman(p.session), away.back(p.session), sessions.send(p, { queue: true })),
    'session.away': away.put,
    'session.queue': sessions.queue,
    'session.image': sessions.image,
    'session.file': sessions.file,
    'session.shell': sessions.shell,
    'session.interrupt': sessions.interrupt,
    'session.resumeLimit': sessions.resumeLimit,
    'session.scheduleLimit': sessions.scheduleLimit,
    'session.approve': sessions.approve,
    'session.answer': (p) => sessions.answer(p),
    'session.deliver': sessions.deliver,
    'session.compact': sessions.compact,
    'session.commands': async (p) => {
      const r = await sessions.commands(p),
        s = db.get(p.session)
      if (s) noteCommands(s.agent, s.workspace.projectId, r.commands)
      return r
    },
    'session.taskOutput': sessions.taskOutput,
    'session.stopTask': sessions.stopTask,
    'session.mcpRestart': sessions.mcpRestart,
    'session.search': sessions.search,
    'session.events': (p, s) => {
      // The newest that fit, as they go out (redacted, fitted): redaction can make stored events larger.
      const evs = sessions.events(p, eventBytes()).map(fit)
      let i = evs.length,
        n = 0
      while (i > 0 && (n += Buffer.byteLength(JSON.stringify(evs[i - 1])) + 1) <= eventBytes()) i--
      const backlog = evs.slice(Math.min(i, Math.max(evs.length - 1, 0)))
      // same tick as the read: no gap, no duplicate; a new subscriber gets the chat's open live blocks whole (liveAgain),
      // not a catch-up read again
      if (p.before === undefined && !s.data.subs.has(p.session))
        (s.data.subs.add(p.session), sessions.liveAgain(p.session))
      return backlog
    },
    'session.dump': (p) => {
      const e = sessions.events({ session: p.session, since: p.seq - 1, before: p.seq + 1 })[0] as
        | Record<string, unknown>
        | undefined
      if (!e) throw new Error(`no event ${p.seq} in session ${p.session}`)
      const path = join(tmp, `event-${p.session}-${p.seq}.txt`)
      const text = (HEAVY[e.type as SessionEvent['type']] ?? [])
        .filter((k) => e[k] != null)
        .map((k) => `── ${k} ──\n${typeof e[k] === 'string' ? e[k] : JSON.stringify(e[k], null, 2)}\n`)
      writeFileSync(path, text.join('\n'), { mode: 0o600 })
      return { path }
    },
    'session.release': sessions.release,
    'session.reclaim': sessions.reclaim,
    'session.remove': async (p) => {
      if (!p.force) await sessions.notInTui(p.session, 'remove')
      return sessions.remove(p)
    },
    async 'session.archive'(p) {
      // before the line's check: an item could take the chat during this await
      if (!p.force && !db.get(p.session)?.archivedAt) await sessions.notInTui(p.session, 'archive')
      const s = db.get(p.session)
      if (s && line.onLine(s.id)) throw new Error(`chat ${s.title} works for a factory item; resolve the item first`)
      await sessions.archive(p) // its subchats too
      for (const c of db.subchats(p.session)) await remote.set({ session: c.id, on: false })
      return remote.set({ session: p.session, on: false }) // Remote Control goes off with the agent
    },
    'session.restore': sessions.restore,
    async 'session.export'(p) {
      await sessions.notInTui(p.session, 'archive')
      sessions.movable(p.session)
      await handlers['session.archive']({ session: p.session, force: true }) // its terminal: asked above
      return sessions.chatExport(p)
    },
    'session.land': sessions.chatLand,
    'session.remote': remote.set,
    'session.peers': sessions.peers,
    'session.start': (p) =>
      sessions.start(
        p,
        (key) => trackers.call({ token: p.token, op: 'get', args: { key } }) as Promise<TicketView | null>,
        signedOut,
        checkModel,
      ),
    'session.tell': sessions.tell,
    'session.close': async (p) => {
      await handlers['session.archive']({ session: sessions.closable(p) })
      return {}
    },
    'session.options': (p) =>
      sessions.options(
        p,
        async (agent, project) => (await agentModels({ agent, project })).models.map((m) => m.id),
        signedOut,
      ),
    'session.read': sessions.read,
    'session.wait': sessions.wait,
    'session.wake': alarms.set,
    'session.subagent': sessions.subagent,
    'session.denied': sessions.denied,
    'session.review': async (p) => {
      const id = sessions.peerCaller(p.token),
        s = db.get(id)!
      const t = (db.events(id, 0) as SessionEvent[]).findLast((e) => e.type === 'turn_start')
      const r = await review.start(
        {
          id: s.workspace.id,
          session: id,
          ...(t?.type === 'turn_start' && { turn: t.turn }),
        },
        'agent',
      )
      return { reviewer: r.id, round: review.get(id)!.rounds.at(-1)!.round }
    },
    'session.review_read': (p) => review.get(sessions.peerCaller(p.token)),
  } satisfies Partial<Handlers>
  return handlers
}
