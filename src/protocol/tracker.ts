// Tickets trackers, the agents' duckdock MCP tools and what they ask of a tracker. Free of zod and node imports: the app bundles it.
import type { HostSettings } from '../schema/settings.ts'
import type { Created, TicketList, TicketView, Tracker } from '../trackers/shared.ts'
import { planOf } from './session.ts'

// A tracker's key or token on a host, as a secret (sync mode): a bare kind's; an id's own is trackers/config.ts trackerSecret.
export const TRACKER_SECRETS = {
  linear: 'DUCKDOCK_LINEAR_KEY',
  jira: 'DUCKDOCK_JIRA_TOKEN',
  github: 'DUCKDOCK_GITHUB_TOKEN',
  gitlab: 'DUCKDOCK_GITLAB_TOKEN',
} as const
// The methods an issue request takes (issues.api).
export const ISSUE_METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] as const
export type { IssueTracker } from '../trackers/shared.ts'
// A name that no shared secret has (vault.set, vault.secrets, kit-sync): duckdock's own, the trackers' among them.
export const reservedSecret = (name: string) => name.startsWith('DUCKDOCK_')
// What an agent's duckdock MCP server (`duckdock mcp`) asks of a tracker: read a ticket, search mine, comment, move to
// started or done, create tickets, link them, edit one's title and description; release: the factory line's own (no tool), a ticket's release version.
// key: absent, the linked workspace ticket. origin: the project's (set by hostd).
export const TRACKER_OPS = ['get', 'search', 'comment', 'move', 'create', 'link', 'edit', 'release'] as const
export type TrackerOp = (typeof TRACKER_OPS)[number]
export const TRACKER_WRITES: readonly TrackerOp[] = ['comment', 'move', 'create', 'link', 'edit', 'release']
// A ticket's title and description (markdown) as read for a ticket_edit's question (approval_request.before), and the
// tracker it was read from (absent: a factory write's, read at its proposal).
export interface TicketBefore {
  key: string
  title: string
  body: string
  tracker?: Tracker
}
// A duckdock MCP tool's own name (ticket_edit) as each agent names it: claude mcp__duckdock__x, codex duckdock.x,
// opencode duckdock_x; undefined: no duckdock tool.
// What an agent in a sandbox has for a shell. hostd bounds them for a chat that only reads (hostd/sessions/box.ts,
// hostd/server/git-run.ts).
export const BOX_TOOLS = ['box_run', 'git_run'] as const
export const bareToolName = (name: string) => /^(?:mcp__duckdock__|duckdock[._])(\w+)$/.exec(name)?.[1]
export const canAutoAnswerApproval = (ask: { tool: string; input: unknown; human?: true; hidden?: number }) =>
  !ask.human && planOf(ask) === undefined && bareToolName(ask.tool) !== 'ticket_edit'
// A ticket_create's result, a line a ticket made (mcp/mcp.ts writes it, the clients read its key back).
export const createdLine = (x: { ref: string; key: string; url: string }) => `${x.ref}: ${x.key} ${x.url}`
// A factory_propose's result (mcp/mcp.ts writes it, the clients read its key back).
export const proposedText = (key: string) => `Proposed as ${key}; a human decides on it. Carry on with your own task.`
export const proposedKey = (text: string) => /^Proposed as (\S+); /.exec(text)?.[1]
// A builder's ticket write that waits at the factory gate (mcp/mcp.ts writes it): nothing is written yet, so the clients do
// not show it as done.
export const gatedText = (key: string, why: string) =>
  `Proposed in ${key} at the factory gate (${why}): it is written on the human's go; carry on with your task.`
export const isGated = (text: string) => /^Proposed in \S+ at the factory gate /.test(text)
// The verdict on a criterion a builder disputed (factory_dispute), as its chat is told it.
export type Disputed = { criterion: string; verdict: 'keep' | 'drop' }
export const createdKeys = (text: string) =>
  new Map([...text.matchAll(/^(.+?): ([A-Z][A-Z0-9]*-\d+) \S+$/gm)].map((m) => [m[1]!, m[2]!]))
// The MCP server's tools that only read; the others write (comment, move, create, link, edit) and need the chat's approval.
// feed_post counts as one: the human chose an ungated board (2026-11-15); its post reaches another agent only framed as
// untrusted input. artifact_publish too: it marks a file of the chat's own workspace on its own chat; artifact_threads
// and artifact_reply read and answer its own chat's threads; open_url only puts a card on its own chat. The subchat
// tools (session_start, session_send, session_stop, session_options) count too: the human's bounds (SpawnBounds) gate
// them, in hostd, and mode ask holds each message for the human's Deliver. mcp_relay_list reads the relay's servers, env
// names only. automation_draft leaves a draft that nothing runs till the human turns it on. memory_save, memory_forget and chat_find
// reach the notes and the chats of the chat's own automation alone, which the human gave a memory. The bot_* tools are
// a bot's own hands: hostd holds them to its projects, its dollars and the feed's limits. factory_enqueue, review_request and kit_save are not: the chat's user approves each. mcp_relay_put,
// device_open and device_act are not either: hostd asks the human itself (MCP_HOSTD_ASKS).
export const MCP_READ_TOOLS = [
  'ticket_get',
  'ticket_search',
  'session_list',
  'feed_post',
  'feed_read',
  'channel_create',
  'channel_invite',
  'channel_leave',
  'session_read',
  'session_wait',
  'wake_me',
  'session_start',
  'session_send',
  'session_stop',
  'session_options',
  'review_read',
  'artifact_publish',
  'automation_draft',
  'memory_save',
  'memory_forget',
  'chat_find',
  'bot_answer',
  'bot_build',
  'bot_change',
  'bot_look',
  'bot_retry',
  'bot_say',
  'bot_task',
  'bot_watch',
  'artifact_threads',
  'artifact_reply',
  'open_url',
  'kit_list',
  'kit_read',
  'mcp_relay_list',
  'screen_look',
  'screen_logs',
  'term_list',
  'term_read',
  'term_wait',
] as const
// The writes hostd asks the human itself, in every permission mode (a bypass chat's agent asks nobody, codex none for
// a duckdock tool): the adapters let them through unasked, so the human is asked once.
export const MCP_HOSTD_ASKS = ['mcp_relay_put', 'device_open', 'device_act'] as const
// A device_open's or device_act's ask, hostd's approval_request input (hostd/server/screen.ts): the call, with the device by its
// name. element: what its ref names, as the agent last read it.
export type DeviceAsk = { device: string; description: string; element?: string } & Record<string, unknown>
// The settings layers an MCP server of a host's chats comes from: the host's own, its host group's, a kit's.
export const MCP_LAYERS = ['host', 'group', 'kit'] as const
export type McpLayer = (typeof MCP_LAYERS)[number]
// An mcp_relay_put's ask, hostd's approval_request input (hostd/mcp/agent.ts): the server it puts, or remove; was: the one of
// that name it replaces or shadows, its command line masked.
export type McpRelayAsk = { name: string; was?: { layer: McpLayer; command: string; args?: string[] } } & (
  | NonNullable<HostSettings['mcp']>[string]
  | { remove: true }
)
// What the adapters let through unasked: the reads and the writes hostd asks itself.
export const MCP_UNASKED = [...MCP_READ_TOOLS, ...MCP_HOSTD_ASKS] as const
// A create's answer: the tickets made. unlinked: it did all else, and error names only the links the tracker refused;
// without it an error stopped the create where it stood.
export type CreateReply = { created: Created[]; error?: string; unlinked?: true }
// tracker.call's answer by op (trackers/acts.ts runOp; a line chat's write answers { proposed, why } or its rule's write).
export type TrackerReply =
  | TicketView
  | TicketList
  | CreateReply
  | { proposed: string; why: string }
  | { id: string }
  | { state: string }
  | { version: string }
  | {}
  | null
