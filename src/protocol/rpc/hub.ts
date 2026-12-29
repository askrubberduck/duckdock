// JSON-RPC methods of the hub domain: name -> result (rpc/rpc.ts Methods).
import type { FoundMcp } from '../adapter.ts'
import type { HubClaim } from '../factory/hub.ts'
import type { McpLayer, TrackerReply } from '../tracker.ts'

export interface HubMethods {
  // This host becomes the hub of members (none: not a hub): it keeps a connection to each, as a client does, without
  // a client open. key: its public ssh key, for each member's authorized_keys.
  // A member it drops gets hub.leave, at once or, off line, once it is back (the hub keeps it till then).
  'hub.set': { key: string }
  // The human removes a host from duckdock (then host.forget there): its hub lets go of that member, the others' epoch
  // as it is, and the tickets it held, or was about to, are free at once. Its last member stays in the config, let go
  // all the same: the hub stays one, for its library.
  'hub.drop': {}
  // A member's side of its hub (hostd/hub/member.ts): join, the hub's name and epoch kept in the host settings
  // (HostSettings.hub), at each connection of the hub, taken by hubJoins (else refused with kind hub); the connection
  // that joined is the hub's: its hub.answer, factory.enqueue with hub and factory.release are taken only from it, with
  // its epoch. leave: a new epoch with no hub (hubLeaves; removed: the
  // human removed this host, so its tickets are free: what it had not started is dropped), sent by a hub.set without the member, at once or, off line,
  // once it is back. A member with a hub takes no intake itself: the hub places its tickets (factory.enqueue with hub),
  // and every put of a tracker key asks the hub's claim first (hub.ask); no hub connected, or none answering in
  // HUB_ASK_MS, refuses it with kind hub. key: the hub's public key. A join of another hub or epoch takes the other
  // hubs' lines out of the member's authorized_keys; a leave takes its own hub's alone: the next hub's is there already.
  'hub.join': {}
  'hub.leave': {}
  'hub.answer': {}
  // The hub's placing of factory tickets on its members (hostd/hub/line.ts), in an origin active in its epoch: enqueue, the
  // human's ticket for an origin, on host if given (only its eligibility checked), else where place() finds room; a key
  // another host holds is refused with kind claimed. move, a key held, not started (proposed, deferred, queued), from
  // its member to another: releasing till the source drops it (as moved), then moving till the target's enqueue
  // answers, held there; a started item is refused (kind started), back on its source.
  'hub.enqueue': HubClaim
  'hub.move': HubClaim
  // The human's end of a conflict claim: the key held by host (one of its hosts).
  'hub.resolve': HubClaim
  // Project MCP servers (DockSettings.mcp under HostSettings.mcp, but SettingsView.mcpMissing's) for this host's chats whose repo they list. offer: this connection runs
  // these (a hub, hub.ts): it answers their mcp.ask, the newest offerer of a name first. relay: `duckdock mcp --relay`'s
  // call, token as tracker.call's: this host's own server of that name for the chat's origin, else asked of the newest
  // offerer of one (an error when none, or no answer in 80 s). answer: an mcp.ask's, from the connection it went to.
  'mcp.offer': {}
  // Each agent's own stdio MCP servers on this host (its user config, and its projects' files), for the human to take
  // into the relay (Settings › MCP Relay). A secret-looking env value comes as its ${secret:NAME}.
  'mcp.found': { servers: FoundMcp[] }
  // The MCP server's relay tools (mcp/mcp.ts mcp_relay_list, mcp_relay_put), token as tracker.call's. list: what this host
  // runs for its chats, by layer (host: its own; group: its host group's; kit), each server's missing secrets, and the
  // agents' own servers here (mcp.found); env by name only, a secret arg masked. put: into this host's own layer (settings.setHost's write),
  // once the human allows it (hostd asks, in every permission mode); never a group's. A reviewer's chat is
  // refused, and so is a literal value under a secret-looking env name.
  'mcp.agent_list': {
    servers: {
      name: string
      layer: McpLayer
      command?: string // with args and env: only for a server of the chat's repo; redacted, secret args masked
      args?: string[]
      env?: string[]
      repos: string[]
      missing?: string[]
    }[]
    found: (Omit<FoundMcp, 'env'> & { env?: string[] })[]
  }
  'mcp.agent_put': {}
  'mcp.relay': unknown
  'mcp.answer': {}
  // Agent ticket access, relayed (tracker.ask) to a client that holds the tracker tokens. on: this connection answers
  // tracker.ask from now on (off, or its close: no longer).
  'tracker.offer': {}
  // Replaces the synced trackers (null: none).
  'tracker.sync': {}
  // A tracker.ask's answer, from the connection it went to: result, or error (a message, no token in it).
  // pass: it has no way to the login that the op needs, so it wrote nothing: another connection is asked, and with none
  // left its result or error stands.
  'tracker.answer': {}
  // The MCP server's call. token: its chat's (DUCKDOCK_MCP_TOKEN, valid while that chat's agent runs). Served with
  // the host's synced trackers when set, else asked of the last connection that offered (an error when none did,
  // or no answer in 30 s). comment and move are refused in a project whose file is not trusted. A line chat's write
  // (FactoryWrite): its result when a [[factory.writes]] rule applied it, else { proposed: the batch's key, why }.
  'tracker.call': TrackerReply
}
