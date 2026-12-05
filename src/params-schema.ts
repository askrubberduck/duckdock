// hostd's RPC params, one schema per method, checked once at dispatch (hostd/server.ts handle). Objects are not
// strict: other keys pass. Semantic checks (the session exists, the verdict fits the matter) stay in the handlers.
import { z } from 'zod'

import { KIT_AGENTS } from './agents.ts'
import { SETUP_ITEMS, type SetupId } from './client/setup-kit.ts'
import { blockError } from './client/sshconfig.ts'
import { HANDLE } from './ducks.ts'
import { INSTALLABLE } from './install-cmd.ts'
import { isVaultFile, KIT_NAME, kitManifest, kitName, marketSource, SECRET_NAME } from './kit-schema.ts'
import {
  AGENTS,
  ARCHIVE_CLEAN_MAX,
  BOARD_CHAT_KINDS,
  FACTORY_NOTES,
  MAX_MESSAGE,
  MAX_WAIT_SEC,
  dirName,
  FACTORY_KINDS,
  HUB_KEY,
  fileNameOk,
  IMAGE_MIMES,
  KIT_LOG,
  MAX_ASK,
  MAX_ASK_OPTIONS,
  CHANNEL_NAME,
  MAX_FACTORY_RESULT,
  MAX_FILE_NAME,
  PERMISSIONS,
  TRACKER_OPS,
  type AgentKind,
  type ImageMime,
  type Method,
  type TrackerOp,
  TRUST_MODES,
  reservedSecret,
  TABLE_KEY,
} from './protocol.ts'
import {
  archivePath,
  bool,
  dockSettings,
  env,
  groupId,
  intRange,
  isNum,
  isStr,
  oneOf,
  rule,
  str,
  mcpName,
  mcpServer,
  sharedEnvSchema,
  syncedTrackers,
  typed,
  httpsUrl,
  upTo,
  whole,
} from './settings-schema.ts'

export const KEY = /^[A-Za-z][A-Za-z0-9]*-\d+$/ // a ticket's key: a one-letter team's X-1 too
export const RELAY_TAGS = 50 // a relayed post's ticket tags (board.relay)
export const MAX_SEND = 1 << 20 // characters of one session.send text
// Ids hostd mints (src/ids.ts) and clients send back, a brand apiece so one kind never stands in for another. brand()
// is type-only (zod returns the schema itself): the parse and its output are str's.
export const sessionId = str.brand<'SessionId'>(),
  workspaceId = str.brand<'WorkspaceId'>(),
  projectId = str.brand<'ProjectId'>()
const channelId = str.brand<'ChannelId'>()
export type ChannelId = z.infer<typeof channelId>
export type SessionId = z.infer<typeof sessionId>
export type WorkspaceId = z.infer<typeof workspaceId>
export type ProjectId = z.infer<typeof projectId>

const P = <S extends z.ZodRawShape>(s: S) => z.object(s, { error: 'params must be an object' })
const filled = typed(
  (e) => z.string(e),
  'a non-empty string',
  (v) => !!v.trim(),
)
const chars = (lo: number, hi: number, what = `${lo} to ${hi} characters`) =>
  typed(
    (e) => z.string(e),
    what,
    (v) => (!lo || !!v.trim()) && v.length <= hi,
  )
const int = rule<number>('an integer', (v) => whole(v))
const posInt = typed(z.int, 'a positive integer', (v) => v >= 1)
// A git object's full name (sha1 or sha256), never option-like or a ref
const gitObject = rule<string>('a git object id in hex', (v) => isStr(v) && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(v))
const sha256Hex = rule<string>('a sha256 in hex', (v) => isStr(v) && /^[0-9a-f]{64}$/.test(v))
const nonNeg = rule<number>('a non-negative integer', (v) => Number.isSafeInteger(v) && (v as number) >= 0)
const noOther = z.undefined({ error: 'absent: a workspace and n, or a session' }).optional() // term.attach
const epoch = nonNeg // a hub move's epoch (protocol.ts HubEpoch)
const num = typed(z.number, 'a number')
const overZero = rule<number>('a number over 0', (v) => isNum(v) && v > 0)
const agent = z.enum(AGENTS, { error: `one of ${AGENTS.join(', ')}` })
// agent.models, agent.commands, agent.usage say it as they always did.
const listedAgent = z.enum(AGENTS, { error: (i) => `: unknown agent ${String(i.input)}` })
const permission = oneOf(PERMISSIONS)
const ticketKey = typed(
  (e) => z.string(e),
  'a ticket key, like ENG-123',
  (v) => KEY.test(v),
)
const name100 = rule<string>('1 to 100 characters', isStr) // the handler's cleanName trims and counts
const ask = chars(1, MAX_ASK)
const result = chars(1, MAX_FACTORY_RESULT)
const orNull = (what: string, ok: (v: unknown) => boolean) =>
  rule<string | null>(`${what} or null`, (v) => v === null || ok(v))
const nonEmpty200 = (v: unknown) => isStr(v) && !!v && v.length <= 200
// A GitHub login or org: never option-like on gh's command line.
const ghOwner = rule<string>('a GitHub owner', (v) => isStr(v) && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(v))
// What a branch diff was taken against: the base commit and the workspace's HEAD and branch then.
const diffAt = z.object(
  { base: str, head: str.nullable(), branch: str.nullable() },
  { error: ": the diff's own (workspace.diff) is needed" },
)
export type DiffAt = z.infer<typeof diffAt>
const channelName = typed(
  (e) => z.string(e),
  'letters, digits and -, 1 to 40, a letter or digit first',
  (v) => CHANNEL_NAME.test(v),
)
const askOption = z.object({ label: chars(1, 80), description: upTo(300).optional() })
export type AskOption = z.infer<typeof askOption>
// A post the hub relays (board.relay, DD-236) as its host wrote it. Its tags: tickets alone (a chat's tag is its host's
// id, read again from the text where it lands). Its options: as feed_post's, already checked there.
const handle = rule<string>('a chat handle', (v) => isStr(v) && HANDLE.test(v))
// session.start as: an agent's file name, no path (sessions-peers.ts ownAgent)
const ownAgentName = typed(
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
const relayPost = z.object({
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
const relayChat = z.object({
  id: sessionId,
  handle: handle.optional(),
  agent,
  title: upTo(500),
  kind: z.enum(BOARD_CHAT_KINDS),
  branch: upTo(300).optional(),
})
export type RelayChat = z.infer<typeof relayChat>
// Its items' own types fail with its message too, at their path.
const askOptions = typed(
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
// n: the number of its tag in the text ("[Image #n]", client/tags.ts).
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
const images = z.array(image, { error: 'an array' })
const file = z.object({ name: fileName, ...bytes }).refine(either, one)
export type FileInput = z.infer<typeof file>
const files = z.array(file, { error: 'an array' })
const agentKit = typed(
  (e) => z.string(e),
  'lower case letters, digits and - (up to 41), starting with a letter or digit',
  (v) => KIT_NAME.test(v),
).describe("The kit's name, as in its kit.toml")
const hex64 = rule<string>('a sha256 in hex', (v) => isStr(v) && /^[0-9a-f]{64}$/.test(v))
// The host groups a kit or a vault entry goes to ([] none): kit.assign, vault.set.
const groups = z.array(groupId, { error: 'a list of group ids' }).max(1000)
// kit.list's, vault.list's: a client that reads groups. One before 0.10.0 sends none and is refused: its kit-sync
// reads no hosts there, and would drop every kit and the shared secrets. Shim: before 0.10.0.
const readsGroups = z.literal(true, { error: 'true: update this duckdock, kits go to host groups now' })
// group.put's: a value sets a name, null takes it out; the names as the shared env's (sharedEnvSchema)
const envPatch = z.record(z.string(), str.nullable(), { error: 'a table' }).superRefine((e, ctx) => {
  const r = sharedEnvSchema.safeParse(Object.fromEntries(Object.keys(e).map((k) => [k, ''])))
  if (!r.success) ctx.addIssue({ code: 'custom', message: r.error.issues[0]!.message })
})
// A vault file's path: under the host's home, ~/…, no . or .. segment (hostd checks the rest on the disk).
const vaultPath = rule<string>(
  'a path under ~/, without . or .. segments',
  (v) => isStr(v) && v.length <= 1024 && isVaultFile(v),
)
// An agent a kit puts files for (AGENT_TRAITS kit).
const kitAgent = rule<AgentKind>(`one of ${KIT_AGENTS.join(', ')}`, (v) => KIT_AGENTS.includes(v as AgentKind))
const blob = z.object({ token: str, size: num, sha256: str }) // sha256: hex
export type BlobInfo = z.infer<typeof blob>
const moved = z.object({ host: str, workspace: workspaceId })
// What workspace.export tells workspace.import besides the bundle. headSha: the branch tip (the checkpoint's
// parent); checkpoint/tree: the saved state. origin: credentials stripped. secretNames: the ${secret:NAME}s the
// source's settings for the project use (names only); empty when they can't be read. movedFrom: the source's own.
// envDropped: chat env names not carried (literal values, maybe keys, stay on the source; ${secret:…} refs go).
// lastSeqs: each chat's lastSeq at export, for workspace.archive's expectSeqs. fork: a copy (workspace.export's
// session), the forked event's source chat, cut, agent and model, and its title there.
const moveMeta = z.object({
  workspace: workspaceId,
  name: str,
  label: str.optional(),
  branch: str,
  baseBranch: str.nullable().optional(),
  headSha: str,
  checkpoint: str,
  tree: str,
  ownsBranch: bool,
  origin: str.nullable(),
  secretNames: z.array(str),
  envDropped: z.array(str),
  lastSeqs: z.record(z.string(), num),
  movedFrom: moved.optional(),
  fork: z.object({ session: sessionId, at: num, agent, model: str.optional(), title: str }).optional(),
})
export type MoveMeta = z.infer<typeof moveMeta>
const keys30 = rule<string[]>(
  'up to 30 ticket keys',
  (v) => Array.isArray(v) && v.length <= 30 && v.every((x) => isStr(x) && KEY.test(x)),
)
// tracker.call's args, as an agent's ticket tools give them (mcp.ts): shape only. Each op's own checks (tickets.ts runOp,
// drafts; factory.ts checkWrite) run where the op runs, on the client's side of a relay too.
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
export const trackerArgs = z.object(
  {
    key: str.describe("Ticket key like ENG-123; default: the ticket this workspace's branch names").optional(),
    query: str.optional(),
    text: str.optional(),
    state: z.enum(['started', 'done'], { error: 'started or done' }).optional(),
    origin: str.optional(),
    items: z.array(draft, tickets).min(1, tickets).max(30, tickets).optional(),
    mapped: z.literal(true, { error: 'true' }).optional(),
    blockedBy: keys('up to 30 ticket keys').describe('Keys of the tickets that block it').optional(),
    relates: keys('up to 30 ticket keys').describe('Keys of related tickets').optional(),
    unlink: keys('up to 30 ticket keys').describe('Keys to unlink from it').optional(),
    comment: str.optional(),
    version: str.optional(),
    title: str.optional(),
    body: str.describe('The whole new description, markdown').optional(),
    was: z.object({ title: str, body: str }, { error: 'a table' }).optional(),
  },
  { error: 'a table' },
)
export type TrackerArgs = z.infer<typeof trackerArgs>

// Each tracker op's own args (tickets.ts runOp, ticketAct, drafts), parsed where the op runs. Semantic checks (refs
// unique, a parent earlier, a key not its own relation) stay in drafts and runOp.
const T = { error: 'a table' }
const text = chars(1, 30_000),
  title = chars(1, 255),
  body = chars(0, 30_000, 'up to 30000 characters')
// draft, refined: TicketDraft is its shape.
const checkedDraft = draft.superRefine((x, ctx) => {
  const bad = (k: string, message: string) => ctx.addIssue({ code: 'custom', path: [k], message })
  if (!x.ref.trim() || x.ref.length > 100) bad('ref', 'a unique non-empty string')
  if (!x.title.trim() || x.title.length > 255) bad('title', '1 to 255 characters')
  if (x.body.length > 30_000) bad('body', 'up to 30000 characters')
})
export const ticketDrafts = z.array(checkedDraft, tickets).min(1, tickets).max(30, tickets)
const at = { key: ticketKey, origin: str.optional() },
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
// The app's ticket acts (serve's wire, tickets.ts ticketAct). create's title, body and parent: drafts'.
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
const id = { id: projectId },
  ws = { id: workspaceId },
  session = { session: sessionId },
  project = { project: projectId },
  hubKey = rule<string>("a hub's public key", (k) => isStr(k) && HUB_KEY.test(k)),
  hubName = chars(1, 200), // a hub's name, a member's (its ssh alias)
  item = { project: projectId, key: str },
  token = { token: str },
  workspace = { workspace: workspaceId }
const refresh = { refresh: bool.optional() }
const view = P({ workspace: workspaceId.optional(), project: projectId.optional(), key: str.optional(), name: str })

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
const rid = { rid: chars(1, 100).optional() }

export const PARAMS = {
  'host.info': P({}),
  'host.shutdown': P({ force: bool.optional(), hold: bool.optional() }),
  'project.add': P({ path: str }),
  'project.list': P({}),
  'fs.list': P({ path: rule<string>('a non-empty string', (v) => isStr(v) && !!v && v.length <= 4096).optional() }),
  'project.match': P({ origin: str }),
  'project.clone': P({ url: rule<string>('a git URL', (v) => isStr(v) && !!v && !v.startsWith('-')), path: str }),
  'fs.mkdir': P({ path: str }),
  'gh.repos': P({ owner: ghOwner.optional() }),
  'project.create': P({
    name: rule<string>('a folder name', (v) => isStr(v) && dirName(v)),
    parent: str,
    github: z.object({ owner: ghOwner }, { error: 'an object' }).optional(),
  }),
  'project.remove': P({ ...id, force: bool.optional() }),
  'project.branches': P({ ...project, fetch: bool.optional() }),
  'project.setTrust': P({ ...project, mode: oneOf(TRUST_MODES) }),
  // null: origin again. hostd checks the copy has the remote.
  'project.setRemote': P({
    ...project,
    remote: rule<string>('a git remote name', (v) => isStr(v) && /^(?!-)[A-Za-z0-9._-]{1,100}$/.test(v)).nullable(),
  }),
  'project.rename': P({ ...id, name: name100 }),
  'project.order': P({ ids: z.array(projectId, { error: 'an array' }).max(10_000) }),
  'workspace.create': P({
    ...rid,
    ...project,
    mode: oneOf(['worktree', 'folder']),
    name: upTo(100).optional(),
    branch: upTo(100).optional(),
    pr: posInt.optional(),
    label: upTo(100).optional(),
  }),
  'workspace.list': P({ project: projectId.optional() }),
  'workspace.rename': P({ ...ws, label: name100 }),
  'workspace.remove': P({ ...ws, undoImport: bool.optional(), force: bool.optional() }),
  'workspace.archive': P({
    ...ws,
    force: bool.optional(),
    expectTree: str.optional(),
    expectHead: str.optional(),
    expectSeqs: z.record(z.string(), num).optional(),
    movedTo: moved.optional(),
  }),
  'workspace.restore': P(ws),
  'workspace.switch': P({ ...ws, branch: upTo(100).optional(), pr: posInt.optional(), force: bool.optional() }),
  'workspace.diff': P({
    ...ws,
    sessionId: sessionId.optional(),
    turn: int.optional(),
    base: str.optional(),
    commit: str.optional(),
    uncommitted: rule<true>('true', (v) => v === true).optional(),
    pr: posInt.optional(),
  }),
  'workspace.revert': P({ ...ws, path: str, from: str.optional(), base: str.optional(), at: diffAt }),
  'workspace.files': P(ws),
  'workspace.review': P({ ...rid, ...ws, session: sessionId.optional(), turn: int.optional() }),
  'workspace.review_dismiss': P({ ...session, finding: str, reason: str }),
  'workspace.read': P({ ...ws, path: str, as: oneOf(['text', 'bytes']).optional() }),
  'workspace.blob': P({ ...ws, tree: gitObject, path: str }),
  'workspace.artifacts': P(ws),
  'artifact.threads': P({ ...ws, path: str.optional() }),
  'artifact.comment': P({
    ...ws,
    path: str,
    session: sessionId.optional(), // a new thread's chat; a note in thread goes to that thread's
    quote: chars(1, 2000).optional(),
    thread: chars(1, 64).optional(),
    text: chars(1, MAX_ASK),
  }),
  'artifact.resolve': P({ thread: chars(1, 64), open: bool.optional() }),
  'workspace.status': P(ws),
  'workspace.git': P({
    ...rid,
    ...ws,
    op: rule<'fetch' | 'pull' | 'push' | 'abort'>('fetch, pull, push or abort', (v) =>
      ['fetch', 'pull', 'push', 'abort'].includes(v as string),
    ),
    force: bool.optional(), // pull or abort in a busy workspace: its chats keep working
  }),
  'workspace.history': P({ ...ws, agent }),
  'workspace.export': P({
    ...ws,
    chats: bool.optional(),
    full: bool.optional(),
    copy: z.object({ session: sessionId, seq: num }).optional(),
  }),
  'workspace.import': P({
    ...project,
    bundle: blob,
    chats: blob,
    meta: moveMeta,
    fromHost: filled,
    onDiverged: oneOf(['overwrite', 'rename']).optional(),
  }),
  'session.create': sessionOpts
    .extend({
      ...rid,
      workspace: workspaceId,
      agent,
      permission: permission.optional(),
      prompt: str.optional(),
      images: images.optional(),
      files: files.optional(),
      // a plan's hand-off: the chat it comes from, and the plan; title: that chat's, when it is on another host
      from: sessionId.optional(),
      handed: z.object({ plan: chars(1, MAX_SEND), title: chars(1, 100).optional() }).optional(),
    })
    .refine((p) => !p.from === !p.handed, { error: 'from and handed go together' }),
  'session.configure': P({
    ...session,
    agent: agent.optional(), // a fork's, before its first message (Session.agentOpen)
    permission: permission.optional(), // with agent only
    model: orNull('a non-empty string', nonEmpty200).optional(),
    effort: orNull('a non-empty string', nonEmpty200).optional(),
    fast: rule<boolean | null>('true, false or null', (v) => v === null || typeof v === 'boolean').optional(),
    plan: rule<boolean | null>('true, false or null', (v) => v === null || typeof v === 'boolean').optional(),
    readOnly: bool.optional(), // a subchat's (Session.readOnly): its agent restarts with it
    aside: rule<false>('false', (v) => v === false).optional(), // Keep: an aside becomes a plain subchat
    // A bad key is the table's: its path would end in it, empty or 200+ characters.
    options: z
      .record(z.string(), orNull('a non-empty string', nonEmpty200), { error: 'a table of strings or nulls' })
      .refine((o) => Object.keys(o).every(nonEmpty200), { error: 'a table keyed by 1 to 200 characters' })
      .optional(),
  }),
  'session.rename': P({
    ...session,
    title: name100.optional(),
    handle: rule<string>(
      'lower case letters, digits and -, a letter first, 2 to 40',
      (v) => isStr(v) && HANDLE.test(v),
    ).optional(),
  }).refine((p) => p.title !== undefined || p.handle !== undefined, { error: 'title or handle is needed' }),
  'session.rewind': P({ ...session, seq: num }), // the handler's eventAt says which seq
  'session.fork': P({
    ...rid,
    ...session,
    seq: num,
    newWorkspace: bool.optional(),
    sub: bool.optional(),
    ask: chars(1, MAX_SEND).optional(), // a /btw: the subchat's first message, sent in this call (Session.aside)
  }).refine((p) => !p.ask || p.sub, { error: 'ask needs sub' }),
  'session.return': P({ ...rid, ...session, seq: num }),
  'session.import': P({
    ...rid,
    agent,
    agentSessionId: str,
    permission: permission.optional(),
    workspace: workspaceId.optional(),
  }),
  'session.list': P({}),
  'session.send': P({
    ...rid,
    ...session,
    text: str,
    images: images.optional(),
    files: files.optional(),
  }),
  'session.queue': P({ ...rid, ...session, id: str, action: oneOf(['delete', 'edit', 'steer']) }),
  'session.image': P({ ...session, id: str }), // images.read checks the name
  'session.file': P({ ...session, id: str }), // files.read checks the name
  'session.shell': P({
    ...rid,
    ...session,
    command: rule<string>('a non-empty string', (v) => isStr(v) && !!v.trim() && v.length <= 100_000),
  }),
  'session.interrupt': P(session),
  'session.resumeLimit': P({ ...session, ...rid, seq: posInt }),
  'session.scheduleLimit': P({ ...session, seq: posInt, on: bool }),
  'session.approve': P({
    ...session,
    id: str,
    decision: oneOf(['allow', 'deny', 'always', 'never']),
    message: upTo(MAX_SEND).optional(),
    // A plan's hand-off to that chat: the turn stops; the message goes to the agent alone, no user message.
    to: sessionId.optional(),
    // to's host, when it is another one (client/handoff.ts): hostd does not see that chat
    host: filled.optional(),
    // with deny: the turn stops too ("Deny and stop"); never a plan's
    stop: z.literal(true).optional(),
    // a plan comment's (deny, no to): they go into the same turn as the comment
    images: images.optional(),
    files: files.optional(),
  }),
  // The handler checks them against the questions.
  'session.answer': P({
    ...session,
    id: str,
    answers: rule<string[][] | null>(
      'null or one array per question',
      (v) => v === null || (Array.isArray(v) && v.every((a) => Array.isArray(a) && a.every(isStr))),
    ),
  }),
  'session.deliver': P({ ...rid, ...session, id: str.optional(), deliver: bool }),
  'session.compact': P({ ...rid, ...session }),
  'session.commands': P(session),
  'session.events': P({ ...session, since: nonNeg, limit: posInt.optional(), before: posInt.optional() }),
  'session.dump': P({ ...session, seq: posInt }),
  'session.search': P({
    q: chars(1, 500),
    mode: oneOf(['best', 'recent']),
    after: z.object({ ts: nonNeg, session: sessionId, seq: posInt }, { error: 'an object' }).optional(),
  }),
  'session.taskOutput': P({ ...session, task: str }),
  'session.stopTask': P({ ...session, task: str }),
  'session.mcpRestart': P({ ...session, server: str }),
  'session.release': P(session),
  'session.reclaim': P(session),
  'session.remove': P(session),
  'session.archive': P(session),
  'session.restore': P(session),
  'session.remote': P({ ...session, on: bool }),
  'host.status': P(refresh),
  'tool.updates': P(refresh),
  'host.system': P({}),
  'host.procs': P({}),
  'host.ports': P({}),
  'host.terms': P({}),
  'term.attach': z.union(
    [
      P({ ...workspace, n: nonNeg, open: bool, session: noOther }),
      P({ ...session, open: bool, workspace: noOther, n: noOther }),
    ],
    { error: 'params must be a workspace and n, or a session, and open' },
  ),
  'term.kill': P({ ...workspace, n: nonNeg, force: bool.optional() }),
  'host.load': P({ on: bool }),
  'git.signing': P({}),
  'agent.models': P({ agent: listedAgent, project: projectId.optional(), ...refresh }),
  'agent.commands': P({ agent: listedAgent, project: projectId.optional(), ...refresh }),
  'agent.usage': P({ agent: listedAgent, ...refresh }),
  'agent.login': P({ agent: listedAgent, how: oneOf(['browser', 'device']) }),
  'agent.loginCancel': P({ id: chars(1, 100) }),
  'agent.providers': P({ agent: listedAgent, ...refresh }),
  'typesafe.models': P({}),
  'usage.report': P({ from: num, to: num, by: oneOf(['day', 'week']), tz: str }),
  'usage.byBranch': P({ from: num.optional(), to: num.optional() }),
  'pr.list': P({ ...project, ...refresh }),
  'pr.view': P({ ...project, number: posInt, ...refresh }),
  'pr.ready': P({ ...project, number: posInt }),
  'pr.merge': P({ ...project, number: posInt }),
  'pr.checkLog': P({ ...project, url: str, all: bool.optional() }),
  'pr.edit': P({
    ...project,
    number: posInt,
    title: chars(1, 256).optional(),
    body: chars(0, 65_536).optional(),
  }).refine((p) => p.title !== undefined || p.body !== undefined, { error: 'title or body must be given' }),
  'pr.comment': P({ ...project, number: posInt, body: chars(1, 65_536) }),
  'pr.noteEdit': P({ ...project, number: posInt, id: chars(1, 200), body: chars(1, 65_536) }),
  'pr.noteDelete': P({ ...project, number: posInt, id: chars(1, 200) }),
  'pr.reply': P({ ...project, number: posInt, thread: chars(1, 200), body: chars(1, 65_536) }),
  'pr.resolve': P({ ...project, number: posInt, thread: chars(1, 200), resolved: bool }),
  'pr.updateBranch': P({ ...project, number: posInt }),
  'pr.close': P({ ...project, number: posInt }),
  'pr.rerun': P({ ...project, number: posInt, url: str.optional() }),
  'settings.get': P({ project: projectId.optional() }),
  'settings.setHost': P({ patch: z.unknown() }),
  'settings.dock': P({ dock: dockSettings }),
  'settings.labs': P({ board: bool, artifacts: bool, tasks: bool, subagents: bool.optional() }), // subagents: a client before 0.9.1 sends none
  // The host's group's env and MCP servers (protocol/groups.ts HostGroup), from the kits' source (kit-sync).
  'settings.group': P({
    env: sharedEnvSchema.optional(),
    mcp: z.record(mcpName, mcpServer, { error: 'a table' }).optional(),
  }),
  // edit: one factory key's (TABLE_KEY), judged by hostd as it writes (protocol.ts keyMoved); else a merge patch.
  'settings.setLocal': P({
    ...project,
    patch: z.unknown().optional(),
    edit: z.object({ path: z.string().regex(TABLE_KEY), x: z.unknown(), seen: bool }).optional(),
  }).refine((p) => (p.patch === undefined) !== (p.edit === undefined), { error: 'patch or edit must be given' }),
  'settings.trust': P({ ...project, hash: str }),
  'settings.untrust': P(project),
  'settings.useRepo': P({ ...project, on: bool }),
  'settings.approveOrigin': P({ ...project, now: str }), // now: the origin shown (SettingsView.originChanged.now)
  'secret.set': P({ name: str, value: str }), // the name's form: secrets.ts
  'secret.delete': P({ name: str }),
  'secret.list': P({}),
  // The hub's members: an ssh_config Host block each (sshconfig.ts blockError), and the known_hosts lines of its host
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
  'host.forget': P({}),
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
  'board.relay': P({
    hub: hubName,
    epoch,
    origin: chars(1, 500),
    host: hubName,
    post: relayPost,
    chat: relayChat.optional(),
  }),
  'hub.enqueue': P({ origin: chars(1, 500), key: ticketKey, host: hubName.optional() }),
  'hub.move': P({ origin: chars(1, 500), key: ticketKey, to: hubName }),
  'hub.resolve': P({ origin: chars(1, 500), key: ticketKey, host: hubName }),
  'hub.lines': P({}),
  // Project MCP servers relayed to this host's chats (mcp-relay.ts): offered by a connection (a hub's), called by
  // `duckdock mcp --relay`, answered by the offerer.
  'mcp.offer': P({
    servers: z.array(z.object({ name: mcpName, repos: z.array(str) }), { error: 'a list of servers' }).max(64),
  }),
  'mcp.relay': P({ token: str, server: mcpName, method: oneOf(['tools/list', 'tools/call']), params: z.unknown() }),
  // kind unknown: the call was sent to the server and not answered (mcp-run.ts)
  'mcp.answer': P({
    id: str,
    result: z.unknown().optional(),
    error: str.optional(),
    kind: oneOf(['unknown']).optional(),
  }),
  'tracker.offer': P({ on: bool }),
  pong: P({ n: int }),
  'tracker.sync': P({ trackers: syncedTrackers.nullable() }),
  'tracker.answer': P({ id: str, result: z.unknown().optional(), error: str.optional() }),
  'tracker.call': P({
    ...token,
    ...rid, // create's and comment's: the agent's id for the write, the same on its retry (trackers.ts)
    op: rule<TrackerOp>(TRACKER_OPS.join(', '), (v) => TRACKER_OPS.includes(v as TrackerOp)),
    args: trackerArgs.optional(),
  }),
  'session.peers': P(token),
  'board.post': P({
    ...rid,
    ...token,
    text: filled,
    parent: str.optional(),
    options: askOptions
      .describe('Choices for the reply, if it is one of a few; a pick replies with its label')
      .optional(),
    channel: chars(1, 40).describe('A channel of yours, by name: the post reaches its members alone').optional(),
  }),
  'board.say': P({ ...rid, ...project, text: filled, parent: str.optional(), channel: channelId.optional() }),
  'channel.create': P({
    ...rid,
    ...token,
    name: channelName.describe('Letters, digits and -, up to 40: its name for feed_post channel'),
    purpose: chars(0, 300).describe('What the channel is for, one line, up to 300 characters'),
    members: z
      .array(chars(1, 60), { error: 'a list of chat names or ids, or "human"' })
      .max(20)
      .describe('The chats to call in, by @name or id without the @, and "human" to call the human'),
  }),
  'channel.invite': P({
    ...token,
    channel: chars(1, 40).describe("The channel's name"),
    who: chars(1, 60).describe('A chat by name or id, or "human"'),
  }),
  'channel.leave': P({ ...token, channel: chars(1, 40).describe("The channel's name") }),
  'channel.list': P(project),
  'channel.join': P({ ...project, channel: channelId }),
  'channel.close': P({ ...project, channel: channelId }),
  'board.read': P({
    ...token,
    since: typed(z.int, 'a non-negative integer', (v) => v >= 0).optional(),
    ticket: ticketKey.optional(),
    mentions: bool.optional(),
  }),
  'board.list': P({ ...project, before: posInt.optional() }),
  'board.remote': P(project),
  'board.hide': P({ id: str, hidden: bool }),
  'board.mute': P({ ...session, muted: bool }),
  'board.off': P({ ...session, off: bool }),
  'board.workspaceOff': P({ ...ws, off: bool }),
  'board.seen': P(project),
  'session.start': P({
    ...rid,
    ...token,
    ticket: typed(
      (e) => z.string(e),
      'a ticket key, like ENG-123',
      (v) => !!v.trim(),
    )
      .describe('Ticket key like ENG-123: the subchat reads the ticket itself')
      .optional(),
    agent: agent.describe('The agent; or set task').optional(),
    task: str.describe('A task of session_options: duckdock picks the agent and model').optional(),
    model: str.describe("The agent's model id (session_options lists them); its default if unset").optional(),
    effort: str.optional(),
    write: bool
      .describe('It may change files, in a new worktree of its own. Unset: as its task says, else read-only')
      .optional(),
    workspace: z
      .enum(['same', 'new'], { error: 'same or new' })
      .describe('same (default): reads the files in your workspace; new: a fresh worktree')
      .optional(),
    prompt: filled.describe("The subchat's first message: all it needs to know, as it does not see this chat"),
    history: bool.describe("true: its first message holds this chat's history before your prompt").optional(),
    as: ownAgentName
      .describe("The name of one of your own agents (its .md file): the subchat acts by that agent's instructions")
      .optional(),
  }),
  'session.tell': P({ ...rid, ...token, ...session, prompt: filled.describe('The message') }),
  'session.close': P({ ...token, ...session }),
  'session.options': P(token),
  'session.read': P({ ...token, ...session }),
  'session.wait': P({
    ...token,
    ...session,
    timeoutSec: typed(z.int, `an integer of 1 to ${MAX_WAIT_SEC}`, (v) => v >= 1 && v <= MAX_WAIT_SEC)
      .describe(`Seconds to wait, at most ${MAX_WAIT_SEC} (the default)`)
      .optional(),
  }),
  'session.subagent': P({
    ...token,
    tool: str,
    check: oneOf(['model', 'chat', 'unknown', 'none']),
    model: str.optional(),
    type: str.optional(),
    call: str.optional(),
    aliases: z.record(str, str, { error: 'an object of strings' }).optional(),
    // spawn.native duckdock (sessions-peers.ts subagentAsk); a client before 0.9.1 sends none
    open: bool.optional(),
    about: chars(0, 4000).optional(),
    takes: z.array(str, { error: 'a list of model names' }).max(50).optional(),
    efforts: z.array(str, { error: 'a list of efforts' }).max(20).optional(),
  }),
  'session.review': P({ ...rid, ...token }),
  'session.review_read': P(token),
  'artifact.publish': P({
    ...token,
    path: str.describe("The file's path, relative to your workspace's root"),
    title: chars(1, 200).describe('A title for the human; the file name if unset').optional(),
    note: chars(1, 2000).describe('What it is and what to look at, in a sentence or two').optional(),
    url: httpsUrl
      .describe('The original this file is a copy of, such as the Claude Doc you exported it from')
      .optional(),
  }),
  'artifact.threads_of': P({
    ...token,
    path: str.describe("One file's threads, relative to your workspace's root; all open ones if unset").optional(),
  }),
  'artifact.reply': P({
    ...token,
    thread: chars(1, 64).describe("The thread's id, as its message or artifact_threads gives it"),
    text: chars(1, MAX_ASK).describe('Your answer to the human, in a sentence or a few').optional(),
    resolve: bool.describe('Close the thread: its point is done').optional(),
  }),
  'factory.enqueue': P({
    ...project,
    key: ticketKey,
    acceptor: rule<'human'>(
      ` can only be "human" (an item's acceptor is only lowered)`,
      (v) => v === 'human',
    ).optional(),
    agent: agent.optional(),
    model: chars(1, 200).optional(),
    before: ticketKey.nullable().optional(), // its place in its project's queue: before this queued key, null last (factory.rank's)
    hub: hubName.optional(),
    epoch: epoch.optional(),
    ...rid,
  }),
  'factory.ready': P({ ...project, key: ticketKey }),
  'factory.room': P({}),
  'factory.intake': P(project),
  'factory.release': P({ ...project, key: ticketKey, to: upTo(200), hub: hubName, epoch, ...rid }),
  'factory.list': P({ project: projectId.optional() }),
  'factory.counts': P({}),
  'factory.halt': P({ ...project, on: bool }),
  'factory.reviews': P(item),
  'factory.resolve': P({
    ...rid,
    ...item,
    to: oneOf(['queued', 'dropped', 'pr', 'already', 'rework']),
    note: filled.optional(),
  }), // note: rework's, to the builder
  'factory.stop': P({ ...rid, ...item }),
  'factory.escape': P({ ...rid, ...item, reason: filled }),
  'factory.release_signoff': P({
    ...rid,
    ...project,
    sha: rule<string>('7 to 40 hex digits', (v) => isStr(v) && /^[0-9a-f]{7,40}$/i.test(v.trim())),
  }),
  'factory.settle': P({ ...rid, ...item }),
  'factory.metrics': P({ project: projectId.optional(), days: overZero.optional() }),
  'factory.route': P({ project: projectId.optional() }),
  'factory.gate': P({
    ...rid,
    ...item,
    verdict: oneOf(['go', 'clarify', 'defer', 'kill', 'research']),
    note: str.optional(),
    kind: str.optional(),
    class: str.optional(),
    blockedBy: keys30.optional(),
    rows: z.array(int, { error: 'a list of rows' }).optional(),
  }),
  'factory.class': P({ ...item, class: str }),
  'factory.rank': P({ ...item, before: str.nullable() }),
  'factory.accept': P({ ...rid, ...item, verdict: oneOf(['accept', 'reject', 'seen']), note: str.optional() }),
  'factory.verdict': P({
    ...token,
    criteria: z.array(z.object({ id: str, pass: bool, evidence: str.optional() }), { error: 'a list' }),
    notes: str.optional(),
    findings: z
      .array(z.object({ file: str.describe('A repo path'), line: posInt, text: str }), { error: 'a list' })
      .describe("A reviewer's: each defect at its place in the repo")
      .optional(),
  }),
  'factory.propose': P({
    ...token,
    title: typed(
      (e) => z.string(e),
      'one line of 1 to 200 characters',
      (v) => !!v.trim() && !v.includes('\n') && v.length <= 200,
    ).describe('One line'),
    prompt: chars(1, 30_000).describe(
      'The task, as a builder would get it: what and why, then an `## Acceptance criteria` heading with a list of checks',
    ),
    kind: str
      .describe(
        `What its result is: code (the default), a document (${FACTORY_KINDS.filter((k) => k !== 'code').join(', ')}), or a kind of this project's own`,
      )
      .optional(),
  }),
  'factory.submit': P({ ...token, key: ticketKey.describe('Ticket key like ENG-123') }),
  'factory.result': P({ ...token, text: result.describe('The document, markdown') }),
  'factory.ask': P({
    ...token,
    to: typed(
      (e) => z.string(e),
      `a role's name or "human"`,
      (v) => !!v.trim(),
    ).describe('A role\'s name, or "human"; a role the project does not have asks the human'),
    question: ask.describe(`Up to ${MAX_ASK} characters, with what the answer needs`),
    options: askOptions
      .describe('The choices, if the answer is one of a few; a pick answers with its label')
      .optional(),
  }),
  'factory.already': P({
    ...token,
    ref: chars(1, 200).describe('What did it, up to 200 characters: a PR, commit or ticket (#189, say)'),
    evidence: ask.describe(`Up to ${MAX_ASK} characters: what you ran or read that shows each criterion holds already`),
  }),
  'factory.role_answer': P({ ...token, text: result.describe('The answer, markdown') }),
  'factory.answer': P({ ...rid, ...item, text: filled }),
  'factory.dispute_open': P({
    ...token,
    criterion: str.describe('Its id, as the review named it (c2, say)'),
    why: ask.describe(`Up to ${MAX_ASK} characters: why it does not belong to this task`),
  }),
  'factory.dispute': P({ ...rid, ...item, verdict: oneOf(['keep', 'drop']), note: str.optional() }),
  'factory.accept_verdict': P({
    ...token,
    accept: bool.optional(),
    note: chars(0, MAX_ASK, `up to ${MAX_ASK} characters`).describe(`Up to ${MAX_ASK} characters`).optional(),
    revert: bool.describe('Revert the document you accepted (accept is then ignored)').optional(),
  }),
  'factory.decide': P({
    ...rid,
    ...token,
    subject: str.describe("The item's key, as the matter names it (FP-3, say)"),
    verdict: str,
    reason: ask.describe(`Up to ${MAX_ASK} characters`),
    text: str.describe("With answer: the answer to the builder's question").optional(),
  }),
  'factory.confirm': P({ ...rid, ...project, decision: num, ok: bool }),
  'factory.decisions': P({ project: projectId.optional(), query: str.optional(), limit: intRange(1, 1000).optional() }),
  'factory.resume': P(project),
  'factory.providerResume': P({ key: str }),
  'factory.revise': P({
    ...rid,
    ...token,
    decision: num.describe("The decision's # in the journal"),
    verdict: str,
    why: ask.describe(`Up to ${MAX_ASK} characters`),
  }),
  'factory.watch_eval': P(project),
  'factory.decide_eval': P(project),
  'factory.lessons': P(project),
  'factory.lesson': P({ ...project, id: num, verdict: oneOf(['approve', 'reject', 'retire']), text: str.optional() }),
  'view.run': view,
  'view.open': view,
  'script.run': P({ ...rid, ...workspace, name: str.optional() }),
  'script.stop': P({ ...workspace, name: str }),
  'script.list': P(workspace),
  'script.log': P({ ...workspace, name: str.optional() }),
  'blob.read': P({ token: str, offset: nonNeg }),
  'blob.write': P({ token: str.optional(), offset: nonNeg, data: rule<string>('base64', isStr) }),
  'archive.list': P({ paths: z.array(archivePath, { error: 'a list of paths' }).max(100).optional() }),
  // list: the archive.list this read follows (its id), whose snapshots it reads
  'archive.read': P({
    path: str,
    offset: nonNeg,
    length: intRange(1, 1 << 20),
    list: rule<string>('a list id', (v) => isStr(v) && /^\d{1,16}$/.test(v)),
  }),
  'archive.status': P({}),
  'archive.now': P({ host: str }),
  'archive.restoreTo': P({ from: str, to: str }),
  'archive.write': P({
    stamp: rule<string>('a number of ms', (v) => isStr(v) && /^\d{1,16}$/.test(v)),
    path: str,
    offset: nonNeg,
    data: rule<string>('base64', isStr),
    sha256: sha256Hex.optional(),
    roots: z.array(archivePath, { error: 'a list of paths' }).max(100).optional(), // the archive's (ArchiveMeta roots)
  }),
  'archive.restore': P({ stamp: rule<string>('a number of ms', (v) => isStr(v) && /^\d{1,16}$/.test(v)) }),
  // days: the age a transcript must pass; files: those the archive holds whole, as archive.list named them
  'archive.clean': P({
    days: intRange(1, 3650),
    files: z
      .array(z.object({ path: str, size: nonNeg, mtime: nonNeg, sha256: sha256Hex }), { error: 'a list of files' })
      .max(ARCHIVE_CLEAN_MAX),
  }),
  'kit.list': P({ groups: readsGroups }),
  'kit.get': P({ name: kitName, current: bool.optional(), export: bool.optional() }),
  'kit.review': P({ name: kitName }),
  'kit.approve': P({ name: kitName, exec: hex64 }),
  'kit.put': P({
    token: str,
    groups: groups.optional(),
    from: oneOf(['pack', 'import']).optional(), // none: pack
    as: kitName.optional(),
    dry: bool.optional(),
  }),
  'kit.capturable': P({ agent: kitAgent }),
  'kit.marketplaces': P({ agent: kitAgent }),
  // name absent: the marketplace added from source, by the name its marketplace.json gives
  'kit.marketplace': P({ agent: kitAgent, name: str.optional(), source: marketSource.optional() }).refine(
    (p) => p.name !== undefined || p.source !== undefined,
    { error: 'name or source is needed' },
  ),
  'kit.capture': P({
    agent: kitAgent,
    name: kitName,
    title: upTo(80).optional(),
    description: upTo(200).optional(),
    agents: z.array(agent).optional(),
    skills: z.array(str).max(500),
    subagents: z.array(str).max(500),
    commands: z.array(str).max(500),
    mcp: z.array(mcpName).max(100).optional(), // the host's servers it carries (their secrets by name)
    // skills of a marketplace's plugins, as files (kit.marketplaces: where it is read)
    market: z
      .array(P({ marketplace: str, source: marketSource.optional(), plugin: str, skills: z.array(str).max(500) }))
      .max(50)
      .optional(),
  }),
  'kit.show': P({ name: kitName }),
  'kit.file': P({ name: kitName, path: str }),
  // A new version of a kit from its current one (base: the version seen): see editKit in src/kit.ts.
  'kit.edit': P({
    name: kitName,
    base: hex64,
    title: upTo(80).nullable().optional(), // null: none
    description: upTo(200).nullable().optional(),
    agents: z.array(kitAgent).min(1).optional(),
    drop: z.array(str).max(2000).optional(), // paths; a skill's dir drops the skill
    dropMcp: z.array(mcpName).max(100).optional(),
    take: z
      .array(P({ kit: kitName, paths: z.array(str).max(2000), mcp: z.array(mcpName).max(100).optional() }))
      .max(50)
      .optional(),
    merge: z.array(str).max(20).optional(), // captured kits' tokens on this host (kit.capture, relayed): all of each
    plugins: kitManifest.shape.plugins, // kit.toml's [[plugins]], the whole list (absent: as it is)
    tools: kitManifest.shape.tools, // kit.toml's [tools], the whole table (absent: as it is)
    commands: kitManifest.shape.commands, // kit.toml's [commands], the whole table (absent: as it is)
    put: z
      .array(P({ path: str, data: rule<string>('base64', isStr), x: bool.optional() }))
      .max(200)
      .optional(),
  }),
  // The MCP server's kit tools (hostd/kit-agent.ts).
  'kit.agent_list': P(token),
  'kit.agent_read': P({
    ...token,
    name: agentKit,
    path: chars(1, 500).describe("One file's text; the kit's file list if unset").optional(),
  }),
  'kit.agent_save': P({
    ...token,
    name: agentKit,
    folder: chars(1, 1000).describe(
      "A folder relative to your workspace's root: kit.toml, skills/<name>/SKILL.md, agents/<name>.md, commands/<name>.md, instructions.md, install.sh",
    ),
    base: typed(
      (e) => z.string(e),
      'a sha256 in hex',
      (v) => /^[0-9a-f]{64}$/.test(v),
    )
      .describe(
        "To change a kit: the version kit_read gave. The folder's files go over that version's; the rest stay. Unset: a new kit",
      )
      .optional(),
    drop: z
      .array(str, { error: 'a list of paths' })
      .max(2000)
      .describe('With base: paths to remove from the kit; a skill by its folder, skills/<name>')
      .optional(),
    items: z
      .array(z.enum(Object.keys(SETUP_ITEMS) as SetupId[], { error: "a setup item's id (kit_list names them)" }), {
        error: 'a list of setup items',
      })
      .max(100)
      .describe(
        'All setup items the kit installs: duckdock makes [tools] and install.sh from them, so the folder has no install.sh. Unset: as the files say',
      )
      .optional(),
  }),
  'kit.assign': P({ name: kitName, groups }),
  // Host groups on the kits' source (hostd/kit-library.ts). put: no id makes one; env, mcp: patches by name (null
  // takes one out), so two writers lose none of each other's; delete: never main.
  'group.list': P({}),
  'group.put': P({
    id: groupId.optional(),
    name: chars(1, 100).optional(),
    env: envPatch.optional(),
    mcp: z.record(mcpName, mcpServer.nullable(), { error: 'a table' }).optional(),
  }),
  'group.delete': P({ id: groupId }),
  'kit.remove': P({ name: kitName }),
  // id: the library of from; move: the move's id; self: the one the caller takes this host's for
  'kit.pending': P({
    from: str.nullable(),
    id: str.optional(),
    move: str.optional(),
    self: str.optional(),
    op: oneOf(['freeze', 'unfreeze', 'cancel', 'lift']).optional(),
    seen: P({ pending: str.optional(), move: str.optional() }).optional(), // from null: the marks shown (none: live)
  }).refine((p) => p.from !== null || !p.op, { error: 'op needs from' }),
  'library.state': P({}),
  'library.export': P({ self: str }),
  'library.import': P({ token: str }),
  'library.wipe': P({ self: str, move: str }),
  'library.wiped': P({ id: str }),
  'kit.apply': P({ name: kitName, version: hex64, exec: z.union([hex64, z.literal('')]), token: str }),
  'kit.drop': P({ name: kitName }),
  'kit.status': P({}),
  'kit.rerun': P({ name: kitName, script: bool.optional() }),
  // at: the ask's own (KitAsk.at), the one the human saw; text: one line, no control characters
  'kit.answer': P({
    name: kitName,
    tool: str.optional(),
    at: nonNeg,
    text: rule<string>(
      'a line of at most 1000 characters, no control characters',
      // oxlint-disable-next-line no-control-regex
      (v) => isStr(v) && v.length <= 1000 && !/[\x00-\x1f\x7f]/.test(v),
    ),
  }),
  'vault.list': P({ groups: readsGroups }),
  'vault.set': P({
    kind: oneOf(['secret', 'file']),
    name: str, // a secret's name, a file's path (~/…)
    mode: z.union([z.literal(0o600), z.literal(0o644)], { error: '0600 or 0644' }).optional(),
    value: str.optional(), // a secret's value, a file's data (base64); none: kept
    groups: groups.optional(), // none: as it was (a new secret: main's; a new file: none)
  }),
  'vault.delete': P({ id: str }),
  'vault.get': P({ id: str }),
  'vault.put': P({
    path: vaultPath,
    mode: z.union([z.literal(0o600), z.literal(0o644)], { error: '0600 or 0644' }),
    data: rule<string>('base64', isStr),
    over: z.union([hex64, z.literal('')]).optional(), // the sha256 seen there ('' none); none: the vault's own only
  }),
  'vault.drop': P({ path: vaultPath, sha256: hex64 }),
  'vault.state': P({
    secrets: z.array(rule<string>('a secret name', (v) => isStr(v) && /^[A-Z_][A-Z0-9_]*$/.test(v))).max(1000),
    files: z.array(vaultPath).max(1000),
  }),
  'vault.secrets': P({
    values: z.record(
      rule<string>("a secret name, none of duckdock's", (v) => isStr(v) && SECRET_NAME.test(v) && !reservedSecret(v)),
      str.nullable(),
    ),
  }),
  'vault.take': P({ id: str, host: str, seen: z.union([hex64, z.literal('')]) }),
  'vault.keep': P({ name: vaultPath, seen: z.union([hex64, z.literal('')]) }),
  'kit.log': P({ name: kitName, tail: intRange(1, KIT_LOG).optional() }),
  'tool.install': P({ tool: oneOf(INSTALLABLE), up: bool.optional() }),
  'tool.terminal': P({ tool: oneOf(INSTALLABLE), up: bool.optional() }),
  'tool.terminalDone': P({ tool: oneOf(INSTALLABLE), run: str, code: int }),
  'host.ops': P({}),
  'host.opLog': P({ key: str }),
  'host.opDrop': P({ key: str }),
  'kit.resolve': P({
    name: kitName,
    path: str,
    take: oneOf(['take', 'keep']),
    disk: z.union([hex64, z.literal('')]),
    kit: z.union([hex64, z.literal('')]),
  }),
} satisfies Record<Method, z.ZodType>
export type ParamsOf = { [M in Method]: z.infer<(typeof PARAMS)[M]> }
