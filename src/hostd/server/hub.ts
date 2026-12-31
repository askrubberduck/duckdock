import type { createBoxes } from '../box/box.ts'
import { hubGiver } from '../box/pool.ts'
import type { Db } from '../db.ts'
import type { createFactory } from '../factory/factory.ts'
import type { createFolderLink } from '../folders/link.ts'
import type { createHub } from '../hub/hub.ts'
import type { createHubMember } from '../hub/member.ts'
import type { createMcpAgent } from '../mcp/agent.ts'
import { mcpFound } from '../mcp/found.ts'
import type { createMcpRelay } from '../mcp/relay.ts'
import type { Sessions } from '../sessions/sessions.ts'
import type { Broadcast, Settings } from '../settings/settings.ts'
import type { createTrackers } from '../trackers/trackers.ts'
import type { Sock } from './connections.ts'
import type { Handlers } from './requests.ts'

type HubDeps = {
  db: Db
  settings: Settings
  hub: ReturnType<typeof createHub>
  member: ReturnType<typeof createHubMember<Sock>>
  line: ReturnType<typeof createFactory>
  boxes: Pick<ReturnType<typeof createBoxes<Sock>>, 'pool' | 'settingsChanged'>
  relay: ReturnType<typeof createMcpRelay<Sock>>
  mcpAgent: ReturnType<typeof createMcpAgent>
  trackers: ReturnType<typeof createTrackers<Sock>>
  folders: ReturnType<typeof createFolderLink<Sock>>
  broadcast: Broadcast
  hubKeys: (drop: (key: string) => boolean) => void
}

// The hub and its members, and the MCP servers and trackers that clients offer to this host's agents.
export function hubHandlers({
  db,
  settings,
  hub,
  member,
  line,
  boxes,
  relay,
  mcpAgent,
  trackers,
  folders,
  broadcast,
  hubKeys,
}: HubDeps) {
  return {
    'mcp.offer': relay.offer,
    'mcp.found': async () => ({ servers: await mcpFound(settings, db) }),
    'mcp.agent_list': mcpAgent.list,
    'mcp.agent_put': mcpAgent.put,
    'mcp.relay': relay.relay,
    'mcp.answer': relay.answer,
    'hub.set': async (p) => {
      const first = !hub.members().length // a hub already: the lines here may be the next hub's
      const r = await hub.set(p)
      if (first && p.members.length) {
        // it joins nobody: no other hub logs in here, nor is it the hub of this one, off line as it may be
        hubKeys(() => true)
        const h = db.settings('host').hub
        if (h?.name && p.epoch > h.epoch) member.leave({ hub: h.name, epoch: p.epoch, key: '' })
      }
      if (p.members.length) folders.leaveHub()
      else folders.dropJoined()
      broadcast('hub', { members: hub.members().map((m) => m.name) })
      return r
    },
    'hub.drop': async (p) => {
      const r = await hub.drop(p)
      broadcast('hub', { members: hub.members().map((m) => m.name) })
      return r
    },
    'hub.join': (p, s) => {
      const r = member.join(p, s)
      folders.leaveHub()
      return r
    },
    'hub.leave': (p) => {
      // removed from duckdock: its keys are the other members' now
      const was = member.hubbed()
      const r = member.leave(p)
      if (p.removed && !member.hubbed()) boxes.pool.forget()
      else boxes.pool.forget(hubGiver(p.hub))
      if (p.removed && was && !member.hubbed()) line.letGo(p.hub)
      return r
    },
    'hub.answer': member.answer,
    'hub.enqueue': hub.enqueue,
    'hub.move': hub.move,
    'hub.resolve': hub.resolve,
    'tracker.offer': trackers.offer,
    'tracker.sync': (p) => {
      settings.syncTrackers(p)
      void hub.trackersChanged()?.catch((e: Error) => console.error(`duckdock hostd: hub: ${e.message}`))
      return {}
    },
    'tracker.answer': trackers.answer,
    'tracker.call': trackers.call,
  } satisfies Partial<Handlers>
}

type BoardDeps = { sessions: Sessions; member: ReturnType<typeof createHubMember<Sock>> }

// The feed and its channels (sessions/board.ts); a hub's relay is checked as its member's.
export function boardHandlers({ sessions, member }: BoardDeps) {
  return {
    'board.relay': (p, s) => (member.check(p, s), sessions.boardRelay(p)),
    'board.post': sessions.boardPost,
    'board.say': sessions.boardSay,
    'channel.create': sessions.channelCreate,
    'channel.invite': sessions.channelInvite,
    'channel.leave': sessions.channelLeave,
    'channel.list': sessions.channelList,
    'channel.join': sessions.channelJoin,
    'channel.close': sessions.channelClose,
    'board.read': sessions.boardRead,
    'board.list': sessions.boardList,
    'board.remote': sessions.boardRemoteChats,
    'board.hide': sessions.boardHide,
    'board.mute': sessions.boardMute,
    'board.off': sessions.boardOff,
    'board.workspaceOff': sessions.boardWorkspaceOff,
    'board.seen': sessions.boardSeen,
  } satisfies Partial<Handlers>
}
