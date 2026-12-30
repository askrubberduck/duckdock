// hostd's RPC params of the hub domain (schema/params/params.ts PARAMS).
import { z } from 'zod'

import { blockError } from '../../lib/sshconfig.ts'
import { type Method, TRACKER_OPS, type TrackerOp } from '../../protocol.ts'
import { bool, isStr, MCP_NAME, mcpName, oneOf, rule, str, syncedTrackers, typed } from '../settings.ts'
import { P, chars, epoch, handle, hubKey, hubName, rid, ticketKey, token, trackerArgs } from './base.ts'

// An agent's text the human reads on an approval card: no control character to hide or fake a line.
const plain = typed(
  (e) => z.string(e),
  'a string without control characters',
  (v) => !/\p{Cc}/u.test(v),
)

export const HUB_PARAMS = {
  // The hub's members: an ssh_config Host block each (lib/sshconfig.ts blockError), and the known_hosts lines of its host
  // keys; none: no hub. epoch: the move's (client/hub.ts moveHub), its joins' and leaves'.
  'hub.set': P({
    epoch,
    self: str.optional(), // the hub's own alias on the client: its kits' hosts name it so
    members: z
      .array(
        z.object({
          block: rule<string>('a Host block', (b) => isStr(b) && !blockError(b)),
          known: rule<string>('known_hosts lines', (k) => isStr(k) && !!k.trim() && !/[^\P{Cc}\n]/u.test(k)),
        }),
        { error: 'a list of members' },
      )
      .max(64),
  }),
  'hub.drop': P({ host: hubName }),
  // key: the hub's public key (hub.set's)
  'hub.join': P({ hub: hubName, epoch, key: hubKey }),
  'hub.leave': P({ hub: hubName, epoch, key: hubKey, removed: z.literal(true).optional() }),
  // The hub's answer to a member's hub.ask: granted, or refused with error (kind hub, claimed or a handle's refused;
  // host: the holder). handle: a handle ask's, the one the chat holds now.
  'hub.answer': P({
    id: chars(1, 200),
    epoch,
    error: chars(1, 2000).optional(),
    kind: z.enum(['hub', 'claimed', 'refused']).optional(),
    host: hubName.optional(),
    handle: handle.optional(),
  }),
  'hub.enqueue': P({ origin: chars(1, 500), key: ticketKey, host: hubName.optional() }),
  'hub.move': P({ origin: chars(1, 500), key: ticketKey, to: hubName }),
  'hub.resolve': P({ origin: chars(1, 500), key: ticketKey, host: hubName }),
  // Project MCP servers relayed to this host's chats (hostd/mcp/relay.ts): offered by a connection (a hub's), called by
  // `duckdock mcp --relay`, answered by the offerer.
  'mcp.offer': P({
    servers: z.array(z.object({ name: mcpName, repos: z.array(str) }), { error: 'a list of servers' }).max(64),
  }),
  'mcp.found': P({}),
  // The MCP server's relay tools (mcp/mcp.ts): what this host runs, and a server put into its own layer (hostd checks it
  // against mcpServer, and asks the human).
  'mcp.agent_list': P(token),
  'mcp.agent_put': P({
    ...token,
    name: typed(
      (e) => z.string(e),
      MCP_NAME,
      (v) => mcpName.safeParse(v).success,
    ).describe('The server name. Another name is another server: one per account.'),
    command: plain.describe('The command that starts the stdio server; not with remove').optional(),
    args: z.array(plain, { error: 'a list of strings' }).describe('Its arguments').optional(),
    env: z
      .record(plain, plain, { error: 'an object of strings' })
      .describe(
        'Its environment. A secret goes by reference only: GITHUB_TOKEN = "${secret:GITHUB_TOKEN}", never its value.',
      )
      .optional(),
    repos: z
      .array(plain, { error: 'a list of strings' })
      .describe('The git origins whose chats get it; ["*"], the default: every repository')
      .optional(),
    remove: bool.describe('Remove the server of this name from this host').optional(),
  }),
  'mcp.relay': P({
    token: str,
    server: mcpName,
    method: oneOf(['tools/list', 'tools/call']),
    // its mcp.ask notification must fit hostd's output cap (limits.outBytes), else the call is lost unsent
    params: rule<unknown>('JSON of up to 4 MB', (v) => (JSON.stringify(v) ?? '').length <= 4 << 20),
  }),
  // kind unknown: the call was sent to the server and not answered (hostd/mcp/run.ts)
  'mcp.answer': P({
    id: str,
    result: z.unknown().optional(),
    error: str.optional(),
    kind: oneOf(['unknown']).optional(),
  }),
  'tracker.offer': P({ on: bool }),
  'tracker.sync': P({ trackers: syncedTrackers.nullable() }),
  'tracker.answer': P({ id: str, result: z.unknown().optional(), error: str.optional(), pass: bool.optional() }),
  'tracker.call': P({
    ...token,
    ...rid, // create's and comment's: the agent's id for the write, the same on its retry (hostd/trackers/trackers.ts)
    op: rule<TrackerOp>(TRACKER_OPS.join(', '), (v) => TRACKER_OPS.includes(v as TrackerOp)),
    args: trackerArgs.optional(),
  }),
} satisfies Partial<Record<Method, z.ZodType>>
