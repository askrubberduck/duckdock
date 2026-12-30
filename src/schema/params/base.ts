// The shared parts of hostd's RPC params (schema/params/params.ts): branded ids, field rules, the params' building blocks.
import { z } from 'zod'

import { KIT_AGENTS } from '../../agents.ts'
import { HANDLE } from '../../lib/ducks.ts'
import {
  AGENTS,
  type AgentId,
  type AgentKind,
  isAgentId,
  BOARD_CHAT_KINDS,
  CHANNEL_NAME,
  FACTORY_NOTES,
  type ForgeKind,
  HUB_KEY,
  IMAGE_MIMES,
  type ImageMime,
  MAX_ASK,
  MAX_ASK_OPTIONS,
  MAX_FACTORY_RESULT,
  MAX_FILE_NAME,
  MAX_MESSAGE,
  MAX_WAIT_SEC,
  PERMISSIONS,
  type TrackerOp,
  fileNameOk,
} from '../../protocol.ts'
import { KIT_NAME, isVaultFile } from '../kit.ts'
import {
  bool,
  env,
  groupId,
  isStr,
  quoted,
  rule,
  tracker,
  sharedEnvSchema,
  str,
  typed,
  upTo,
  whole,
} from '../settings.ts'

export const KEY = /^[A-Za-z][A-Za-z0-9]*-\d+$/ // a ticket's key: a one-letter team's X-1 too
export const RELAY_TAGS = 50 // a relayed post's ticket tags (board.relay)
export const MAX_SEND = 1 << 20 // characters of one session.send text
// Ids hostd mints (src/protocol/ids.ts) and clients send back, a brand apiece so one kind never stands in for another. brand()
// is type-only (zod returns the schema itself): the parse and its output are str's.
export const sessionId = str.brand<'SessionId'>(),
  workspaceId = str.brand<'WorkspaceId'>(),
  projectId = str.brand<'ProjectId'>()
export const channelId = str.brand<'ChannelId'>()
export type ChannelId = z.infer<typeof channelId>
export type SessionId = z.infer<typeof sessionId>
export type WorkspaceId = z.infer<typeof workspaceId>
export type ProjectId = z.infer<typeof projectId>

export const P = <S extends z.ZodRawShape>(s: S) => z.object(s, { error: 'params must be an object' })
export const filled = typed(
  (e) => z.string(e),
  'a non-empty string',
  (v) => !!v.trim(),
)
export const chars = (lo: number, hi: number, what = `${lo} to ${hi} characters`) =>
  typed(
    (e) => z.string(e),
    what,
    (v) => (!lo || !!v.trim()) && v.length <= hi,
  )
export const int = rule<number>('an integer', (v) => whole(v))
export const posInt = typed(z.int, 'a positive integer', (v) => v >= 1)
// A git object's full name (sha1 or sha256), never option-like or a ref
export const gitObject = rule<string>(
  'a git object id in hex',
  (v) => isStr(v) && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(v),
)
export const sha256Hex = rule<string>('a sha256 in hex', (v) => isStr(v) && /^[0-9a-f]{64}$/.test(v))
export const nonNeg = rule<number>('a non-negative integer', (v) => Number.isSafeInteger(v) && (v as number) >= 0)
export const noOther = z.undefined({ error: 'absent: n, of a workspace or the host, or a session' }).optional() // term.attach
export const epoch = nonNeg // a hub move's epoch (protocol.ts HubEpoch)
export const num = typed(z.number, 'a number')
export const overZero = typed(
  (e) => z.number(e),
  'a number over 0',
  (v) => v > 0,
)
export const agent = z.enum(AGENTS, { error: `one of ${AGENTS.join(', ')}` })
// agent.usage says it as it always did; so do agent.models and agent.commands (listedChatAgent).
export const listedAgent = z.enum(AGENTS, { error: (i) => `: unknown agent ${String(i.input)}` })
// A chat's agent: agent, or one over ACP. session.create and session.configure check that the host
// has it (agentOn); a listing of one it lacks answers with an error.
export const chatAgent = z.custom<AgentId>(isAgentId, { error: `one of ${AGENTS.join(', ')}` })
export const listedChatAgent = z.custom<AgentId>(isAgentId, { error: (i) => `: unknown agent ${String(i.input)}` })
export const permission = z.enum(PERMISSIONS, { error: quoted(PERMISSIONS) }) // an enum: an agent's tool shows it
export const ticketKey = typed(
  (e) => z.string(e),
  'a ticket key, like ENG-123',
  (v) => KEY.test(v),
)
export const workspaceTicket = z.object({ tracker, key: ticketKey.transform((k) => k.toUpperCase()) })
export type WorkspaceTicket = z.infer<typeof workspaceTicket>
export const name100 = rule<string>('1 to 100 characters', isStr) // the handler's cleanName trims and counts
export const ask = chars(1, MAX_ASK)
export const result = chars(1, MAX_FACTORY_RESULT)
export const orNull = (what: string, ok: (v: unknown) => boolean) =>
  rule<string | null>(`${what} or null`, (v) => v === null || ok(v))
export const nonEmpty200 = (v: unknown) => isStr(v) && !!v && v.length <= 200
// A GitHub login or org: never option-like on gh's command line.
// A forge's owner, whose repositories it lists and makes: a user or an organization; a GitLab group's path (nested by
// "/"); an Azure organization and its project, whose name may hold spaces. Never "..", never a flag.
const slug = /^[A-Za-z0-9][\w.-]*$/
const OWNER: Record<ForgeKind, RegExp> = {
  github: /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/,
  gitlab: /^[A-Za-z0-9][\w.-]*(\/[A-Za-z0-9][\w.-]*)*$/,
  azure: /^[A-Za-z0-9][A-Za-z0-9-]*\/[^\s/\\-][^/\\\p{Cc}]*$/u,
  sourcecraft: slug,
  bitbucket: slug,
}
export const forgeOwner = rule<string>('an owner', (v) => isStr(v) && !!v && v.length <= 255 && !v.includes('..'))
export const ownerOnForge = (kind: ForgeKind, owner: string | undefined) =>
  owner === undefined || OWNER[kind].test(owner)
// What a branch diff was taken against: the base commit and the workspace's HEAD and branch then.
export const diffAt = z.object(
  { base: str, head: str.nullable(), branch: str.nullable() },
  { error: ": the diff's own (workspace.diff) is needed" },
)
export type DiffAt = z.infer<typeof diffAt>
export const channelName = typed(
  (e) => z.string(e),
  'letters, digits and -, 1 to 40, a letter or digit first',
  (v) => CHANNEL_NAME.test(v),
)
const askOption = z.object({ label: chars(1, 80), description: upTo(300).optional() })
export type AskOption = z.infer<typeof askOption>
// A post the hub relays (board.relay, DD-236) as its host wrote it. Its tags: tickets alone (a chat's tag is its host's
// id, read again from the text where it lands). Its options: as feed_post's, already checked there.
export const handle = rule<string>('a chat handle', (v) => isStr(v) && HANDLE.test(v))
// session.start as: an agent's file name, no path (hostd/sessions/peers.ts ownAgent)
export const ownAgentName = typed(
  (e) => z.string(e),
  'a name of 1 to 64 letters, digits, _, . and -, not starting with .',
  (v) => /^[\w-][\w.-]{0,63}$/.test(v),
)
const relayAuthor = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('chat'),
    id: sessionId,
    title: upTo(500),
    handle: handle.optional(),
    line: z.literal(true).optional(),
  }),
  z.object({ kind: z.literal('human') }),
  z.object({ kind: z.literal('factory') }),
])
export type RelayAuthor = z.infer<typeof relayAuthor>
export const relayPost = z.object({
  id: chars(1, 100),
  author: relayAuthor,
  parent: chars(1, 100).nullable(),
  text: upTo(MAX_MESSAGE),
  tags: z.array(z.object({ kind: z.literal('ticket'), ref: ticketKey })).max(RELAY_TAGS),
  depth: nonNeg,
  hidden: bool,
  ts: nonNeg,
  note: z.enum(FACTORY_NOTES).optional(),
  options: z.array(askOption).max(MAX_ASK_OPTIONS).optional(),
})
export type RelayPost = z.infer<typeof relayPost>
export const relayChat = z.object({
  id: sessionId,
  handle: handle.optional(),
  agent: chatAgent,
  title: upTo(500),
  kind: z.enum(BOARD_CHAT_KINDS),
  branch: upTo(300).optional(),
})
export type RelayChat = z.infer<typeof relayChat>
// Its items' own types fail with its message too, at their path.
export const askOptions = typed(
  (e) =>
    z
      .array(
        z.object(
          {
            label: z.string(e).describe('Up to 80 characters'),
            description: z.string(e).describe('Up to 300 characters').optional(),
          },
          e,
        ),
        e,
      )
      .max(MAX_ASK_OPTIONS, e),
  `up to ${MAX_ASK_OPTIONS}, each a label of 1 to 80 characters and a description of up to 300`,
  (v) => v.every((o) => askOption.safeParse(o).success),
)
// An attachment's bytes: data (base64, inline: claude.ai's Remote Control) or token (a blob the client wrote first).
// token: a blob the client wrote first, one for all of a message's attachments; this one is its size bytes from at.
// n: the number of its tag in the text ("[Image #n]", client/chat/tags.ts).
const bytes = {
  data: rule<string>('base64', isStr).optional(),
  token: str.optional(),
  at: nonNeg.optional(),
  size: nonNeg.optional(),
  n: posInt.optional(),
}
const one = { error: 'data, or token with at and size' }
const either = (x: { data?: string; token?: string; at?: number; size?: number }) =>
  x.data !== undefined
    ? x.token === undefined && x.at === undefined && x.size === undefined
    : x.token !== undefined && x.at !== undefined && x.size !== undefined
// A plain file name: hostd writes it under the chat's attachments directory as given.
const fileName = rule<string>(
  `a name of 1 to ${MAX_FILE_NAME} UTF-8 bytes, not . or .., without / \\ or control characters`,
  (v) => isStr(v) && fileNameOk(v),
)
const image = z
  .object({
    mime: rule<ImageMime>(`one of ${IMAGE_MIMES.join(', ')}`, (v) => IMAGE_MIMES.includes(v as ImageMime)),
    name: fileName.optional(), // what the clients show; the agent gets none
    ...bytes,
  })
  .refine(either, one)
export type ImageInput = z.infer<typeof image>
export const images = z.array(image, { error: 'an array' })
const file = z.object({ name: fileName, ...bytes }).refine(either, one)
export type FileInput = z.infer<typeof file>
export const files = z.array(file, { error: 'an array' })
export const agentKit = typed(
  (e) => z.string(e),
  'lower case letters, digits and - (up to 41), starting with a letter or digit',
  (v) => KIT_NAME.test(v),
).describe("The kit's name, as in its kit.toml")
// The host groups a kit or a vault entry goes to ([] none): kit.assign, vault.set.
export const groups = z.array(groupId, { error: 'a list of group ids' }).max(1000)
// group.put's: a value sets a name, null takes it out; the names as the shared env's (sharedEnvSchema)
export const envPatch = z.record(z.string(), str.nullable(), { error: 'a table' }).superRefine((e, ctx) => {
  const r = sharedEnvSchema.safeParse(Object.fromEntries(Object.keys(e).map((k) => [k, ''])))
  if (!r.success) ctx.addIssue({ code: 'custom', message: r.error.issues[0]!.message })
})
// A vault file's path: under the host's home, ~/…, no . or .. segment (hostd checks the rest on the disk).
export const vaultPath = rule<string>(
  'a path under ~/, without . or .. segments',
  (v) => isStr(v) && v.length <= 1024 && isVaultFile(v),
)
// An agent a kit puts files for (AGENT_TRAITS kit).
export const kitAgent = rule<AgentKind>(`one of ${KIT_AGENTS.join(', ')}`, (v) => KIT_AGENTS.includes(v as AgentKind))
export const blob = z.object({ token: str, size: num, sha256: str }) // sha256: hex
export type BlobInfo = z.infer<typeof blob>
export const moved = z.object({ host: str, workspace: workspaceId })
// What workspace.export tells workspace.import besides the bundle. headSha: the branch tip (the checkpoint's
// parent); checkpoint/tree: the saved state. origin: credentials stripped. secretNames: the ${secret:NAME}s the
// source's settings for the project use (names only); empty when they can't be read. movedFrom: the source's own.
// envDropped: chat env names not carried (literal values, maybe keys, stay on the source; ${secret:…} refs go).
// lastSeqs: each chat's lastSeq at export, for workspace.archive's expectSeqs. fork: a copy (workspace.export's
// session), the forked event's source chat, cut, agent and model, and its title there. taskMeta: a task's, whose
// worktrees go beside it (movedTree).
const movedBranch = {
  branch: str,
  baseBranch: str.nullable().optional(),
  headSha: str,
  checkpoint: str,
  tree: str,
  ownsBranch: bool,
  origin: str.nullable(),
}
export const taskMeta = z.object({
  ticket: workspaceTicket.optional(),
  workspace: workspaceId,
  name: str,
  label: str.optional(),
  secretNames: z.array(str),
  envDropped: z.array(str),
  lastSeqs: z.record(z.string(), num),
  movedFrom: moved.optional(),
})
export type TaskMeta = z.infer<typeof taskMeta>
// One worktree of a task that moves. path: its folder in the task's; movedFrom: the worktree's own.
export const movedTree = z.object({
  ...movedBranch,
  workspace: workspaceId,
  path: str,
  bundle: blob,
  movedFrom: moved.optional(),
})
export type MovedTree = z.infer<typeof movedTree>
export const moveMeta = z.object({
  ...taskMeta.shape,
  ...movedBranch,
  fork: z.object({ session: sessionId, at: num, agent: chatAgent, model: str.optional(), title: str }).optional(),
})
export type MoveMeta = z.infer<typeof moveMeta>
export const keys30 = rule<string[]>(
  'up to 30 ticket keys',
  (v) => Array.isArray(v) && v.length <= 30 && v.every((x) => isStr(x) && KEY.test(x)),
)
// tracker.call's args, as an agent's ticket tools give them (mcp/mcp.ts): shape only. Each op's own checks (trackers/acts.ts runOp,
// drafts; hostd/factory/writes.ts checkWrite) run where the op runs, on the client's side of a relay too.
const keys = (what: string, e = { error: what }) => z.array(z.string(e), e).max(30, e)
// create's items, parents first: parent is an earlier item's ref or an existing ticket's key. epic: Jira's epic issue
// type; in Linear any parent is the epic (sub-issues). blockedBy, relates: refs of this call (any position) or keys.
const draft = z.object(
  {
    ref: str.describe("This call's own name for the item, for parent links"),
    title: str,
    body: str.describe('Markdown'),
    epic: bool.optional(),
    parent: str.optional(),
    blockedBy: keys('up to 30 refs or ticket keys')
      .describe('Refs or keys of the tickets that must be done first')
      .optional(),
    relates: keys('up to 30 refs or ticket keys').describe('Refs or keys of related tickets').optional(),
  },
  { error: 'a table' },
)
export type TicketDraft = z.infer<typeof draft>
const tickets = { error: '1 to 30 tickets' }
// mapped: move and comment only through the repo's mapped tracker, else nothing (the factory line's). link: blockedBy and
// relates add native relations to key; unlink drops every blocks/relates link between key and those, either direction.
// comment: the id of a comment to edit (hostd's task-list mirror and the factory's status only; tracker.call never
// passes an agent's on). version: release's (Jira's fixVersion, made if missing; Linear: a label of that name).
// title, body: edit's new title and whole new description, either or both. was: the ticket as its question showed it
// (hostd's, never an agent's): the edit refuses, writing nothing, if the tracker's title or description differ now.
// The op's own bounds (OP_ARGS), here too: hostd refuses an oversized write before relaying it to a client.
const text = chars(1, 30_000),
  title = chars(1, 255),
  body = chars(0, 30_000, 'up to 30000 characters')
export const trackerArgs = z.object(
  {
    tracker: tracker.optional(),
    key: str.describe('Ticket key like ENG-123; default: the workspace ticket').optional(),
    query: chars(0, 1000, 'up to 1000 characters').optional(),
    text: text.optional(),
    state: z.enum(['started', 'done'], { error: 'started or done' }).optional(),
    origin: str.optional(),
    items: z.array(draft, tickets).min(1, tickets).max(30, tickets).optional(),
    mapped: z.literal(true, { error: 'true' }).optional(),
    blockedBy: keys('up to 30 ticket keys').describe('Keys of the tickets that block it').optional(),
    relates: keys('up to 30 ticket keys').describe('Keys of related tickets').optional(),
    unlink: keys('up to 30 ticket keys').describe('Keys to unlink from it').optional(),
    comment: str.optional(),
    version: str.optional(),
    title: title.optional(),
    body: body.describe('The whole new description, markdown').optional(),
    was: z.object({ title: str, body: str }, { error: 'a table' }).optional(),
  },
  { error: 'a table' },
)
export type TrackerArgs = z.infer<typeof trackerArgs>

// Each tracker op's own args (trackers/acts.ts runOp, ticketAct, drafts), parsed where the op runs. Semantic checks (refs
// unique, a parent earlier, a key not its own relation) stay in drafts and runOp.
const T = { error: 'a table' }
// draft, refined: TicketDraft is its shape.
const checkedDraft = draft.superRefine((x, ctx) => {
  const bad = (k: string, message: string) => ctx.addIssue({ code: 'custom', path: [k], message })
  if (!x.ref.trim() || x.ref.length > 100) bad('ref', 'a unique non-empty string')
  if (!x.title.trim() || x.title.length > 255) bad('title', '1 to 255 characters')
  if (x.body.length > 30_000) bad('body', 'up to 30000 characters')
})
export const ticketDrafts = z.array(checkedDraft, tickets).min(1, tickets).max(30, tickets)
const at = { tracker: tracker.optional(), key: ticketKey, origin: str.optional() },
  edit = {
    ...at,
    title: title.optional(),
    body: body.optional(),
    was: z.object({ title: str, body: str }, T).optional(),
  },
  link = { ...at, blockedBy: keys30.optional(), relates: keys30.optional(), unlink: keys30.optional() },
  mapped = trackerArgs.shape.mapped
export const OP_ARGS = {
  get: z.object({ ...at, mapped }, T),
  search: z.object({ origin: str.optional(), query: str.optional(), mapped }, T),
  comment: z.object({ ...at, text, comment: str.optional(), mapped }, T),
  move: z.object({ ...at, state: trackerArgs.shape.state.unwrap(), mapped }, T),
  create: z.object({ origin: str.optional(), mapped }, T), // items: drafts' own parse
  release: z.object(
    {
      ...at,
      version: rule<string>('a release name like v1.2.3', (v) => isStr(v) && /^[\w.+-]{1,100}$/.test(v)),
      mapped,
    },
    T,
  ),
  edit: z.object({ ...edit, mapped }, T),
  link: z.object({ ...link, mapped }, T),
} satisfies Record<TrackerOp, z.ZodType>
// The app's ticket acts (serve's wire, trackers/acts.ts ticketAct). create's title, body and parent: drafts'.
export const ticketActs = z.discriminatedUnion(
  'op',
  [
    z.object({ op: z.literal('ticket.statuses'), ...at }, T),
    z.object({ op: z.literal('ticket.comment'), ...at, text }, T),
    z.object({ op: z.literal('ticket.move'), ...at, status: rule<string>('a status id', nonEmpty200) }, T),
    z.object(
      {
        op: z.literal('ticket.create'),
        origin: str.optional(),
        title: str,
        body: str.optional(),
        parent: str.optional(),
      },
      T,
    ),
    z.object({ op: z.literal('ticket.edit'), ...edit }, T),
    z.object({ op: z.literal('ticket.link'), ...link }, T),
  ],
  { error: (i) => `: unknown ticket act ${String((i.input as { op?: unknown } | undefined)?.op)}` },
)
export type TicketAct = z.infer<typeof ticketActs>
// A uuid that the client mints, so that a repeated put makes no second one.
export const helperId = rule<string>('a helper id', (v) => isStr(v) && /^[0-9a-f-]{36}$/.test(v)).brand<'HelperId'>()
export type HelperId = z.infer<typeof helperId>
export const id = { id: projectId },
  ws = { id: workspaceId },
  session = { session: sessionId },
  project = { project: projectId },
  hubKey = rule<string>("a hub's public key", (k) => isStr(k) && HUB_KEY.test(k)),
  hubName = chars(1, 200), // a hub's name, a member's (its ssh alias)
  item = { project: projectId, key: str },
  token = { token: str },
  workspace = { workspace: workspaceId }
export const refresh = { refresh: bool.optional() }

// session.create's (and a moved chat's) own layer; other params pass.
export const sessionOpts = z.object({
  env: env.optional(),
  model: str.optional(),
  effort: str.optional(),
  fast: bool.optional(),
  plan: bool.optional(),
  options: z.record(z.string(), str, { error: 'a table of strings' }).optional(),
})

// A ONCE method's (protocol.ts): the client's uuid for the call, the same when it sends it again.
export const rid = { rid: chars(1, 100).optional() }
// A command's: box_run's.
export const timeoutSec = typed(z.int, `an integer of 1 to ${MAX_WAIT_SEC}`, (v) => v >= 1 && v <= MAX_WAIT_SEC)
  .describe(`Seconds until it is stopped, at most ${MAX_WAIT_SEC}; 120 if unset`)
  .optional()
// An agent's word on what a call does, beside its ask.
export const description = chars(1, 200).describe('What you do and why, in a few words. The human reads it.')
