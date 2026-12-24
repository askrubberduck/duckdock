// hostd's RPC params of the workspace domain (params-schema.ts PARAMS).
import { z } from 'zod'

import {
  P,
  agent,
  blob,
  chars,
  diffAt,
  filled,
  forgeOwner,
  ownerOnForge,
  gitObject,
  id,
  int,
  moveMeta,
  moved,
  movedTree,
  name100,
  num,
  permission,
  posInt,
  project,
  projectId,
  refresh,
  rid,
  session,
  sessionId,
  sessionOpts,
  taskMeta,
  ticketKey,
  workspaceTicket,
  token,
  workspace,
  workspaceId,
  ws,
} from './params-base-schema.ts'
import { screenPin } from './params-screen-schema.ts'
import { FORGE_KINDS, MAX_ASK, MAX_WAIT_SEC, type Method, type SessionEvent, TRUST_MODES, dirName } from './protocol.ts'
import { bool, HIDDEN, httpsUrl, isObj, isStr, oneOf, rule, str, typed, upTo } from './settings-schema.ts'

const MAX_SHOT = 3 << 20 // base64, of a commented element

// A link an agent asks the human to open (url.ask): http or https only, so no file:, javascript: or app scheme reaches
// a browser. The length first and a pattern that cannot backtrack, as httpsUrl. Nothing HIDDEN: a bidi override would
// show the human another link than the one that opens.
const webUrl = typed(
  (e) => z.string(e),
  'an http(s) URL of up to 2000 characters',
  (v) => v.length <= 2000 && /^https?:\/\/[^\s/]\S*$/i.test(v) && !HIDDEN.test(v),
)

// workspace.import's chats blob, from another hostd through the client: each chat's row and every event as stored (seq
// and ts kept). handle: kept on the target unless one of its chats holds it. opts' parent, readOnly, aside: a subchat's
// (Session.parent, Session.aside), kept when its parent moves with it; factory: started by a factory line.
const movedChat = z.object({
  id: sessionId,
  handle: str.optional(),
  agent,
  permission,
  title: str,
  createdAt: int,
  opts: sessionOpts.extend({
    handoffFrom: sessionId.optional(),
    factory: bool.optional(),
    factoryKey: ticketKey.optional(),
    parent: sessionId.optional(),
    readOnly: bool.optional(),
    aside: bool.optional(),
  }),
  movedFrom: z.object({ host: str, session: sessionId }).optional(),
  events: z
    .array(
      rule<SessionEvent>(
        'an event with its type, seq and ts',
        (e) => isObj(e) && isStr(e.type) && Number.isSafeInteger(e.seq) && Number.isSafeInteger(e.ts),
      ),
    )
    .refine((es) => es.every((e, i) => e.seq > (i ? es[i - 1]!.seq : 0)), { error: 'events in the order of seq' }),
})
export type MovedChat = z.infer<typeof movedChat>
export const movedChats = z.array(movedChat)

export const WORKSPACE_PARAMS = {
  'project.add': P({ path: str }),
  'project.list': P({}),
  'project.match': P({ origin: str }),
  'project.clone': P({ url: rule<string>('a git URL', (v) => isStr(v) && !!v && !v.startsWith('-')), path: str }),
  'project.create': P({
    name: rule<string>('a folder name', (v) => isStr(v) && dirName(v)),
    parent: str,
    forge: z
      .object({ kind: oneOf(FORGE_KINDS), owner: forgeOwner }, { error: 'an object' })
      .refine((f) => ownerOnForge(f.kind, f.owner), { error: "forge.owner must be an owner's name on that forge" })
      .optional(),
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
  'workspace.order': P({ ...project, ids: z.array(workspaceId, { error: 'an array' }).max(10_000) }),
  'workspace.setTicket': P({ ...ws, expected: workspaceTicket.nullable(), ticket: workspaceTicket.nullable() }),
  'workspace.create': P({
    ticket: workspaceTicket.optional(),
    ...rid,
    ...project,
    mode: oneOf(['worktree', 'folder', 'task']),
    repos: z.array(projectId).min(1).max(100).optional(),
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
    expectTrees: z.record(z.string(), z.object({ tree: str, head: str })).optional(),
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
    pin: screenPin.optional(), // path is a page of the workspace's screen
    shot: chars(1, MAX_SHOT).optional(), // its picture, a JPEG in base64
    thread: chars(1, 64).optional(),
    text: chars(1, MAX_ASK),
  }),
  'artifact.resolve': P({ thread: chars(1, 64), open: bool.optional() }),
  'workspace.status': P(ws),
  'workspace.git': P({
    ...rid,
    ...ws,
    op: rule<'fetch' | 'pull' | 'push' | 'abort' | 'stackRebase' | 'stackContinue'>(
      'fetch, pull, push, abort, stackRebase or stackContinue',
      (v) => ['fetch', 'pull', 'push', 'abort', 'stackRebase', 'stackContinue'].includes(v as string),
    ),
    onto: upTo(255).optional(), // stackRebase: the branch below
    from: upTo(255).optional(), // stackRebase: the branch it was based on before (a merged layer's)
    force: bool.optional(), // pull or abort in a busy workspace: its chats keep working
    check: bool.optional(), // stackRebase: only its refusals, nothing done (a stack sync asks each layer first)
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
  'workspace.exportTask': P({ ...ws, chats: bool.optional(), full: bool.optional() }),
  'workspace.importTask': P({
    ...project,
    trees: z.array(movedTree).min(1).max(100),
    chats: blob,
    meta: taskMeta,
    fromHost: filled,
    onDiverged: oneOf(['overwrite', 'rename']).optional(),
  }),
  'pr.list': P({ ...project, ...refresh }),
  'pr.view': P({ ...project, number: posInt, ...refresh }),
  'pr.ready': P({ ...project, number: posInt }),
  'pr.merge': P({ ...project, number: posInt }),
  'pr.mergeStack': P({ ...project, number: posInt }),
  'pr.checkLog': P({ ...project, number: posInt.optional(), url: str, all: bool.optional() }),
  'pr.edit': P({
    ...project,
    number: posInt,
    title: chars(1, 256).optional(),
    body: chars(0, 65_536).optional(),
    base: chars(1, 255).optional(), // the branch the PR merges into (a stack layer retargeted below)
  }).refine((p) => p.title !== undefined || p.body !== undefined || p.base !== undefined, {
    error: 'title, body or base must be given',
  }),
  'pr.comment': P({ ...project, number: posInt, body: chars(1, 65_536) }),
  'pr.noteEdit': P({ ...project, number: posInt, id: chars(1, 200), body: chars(1, 65_536) }),
  'pr.noteDelete': P({ ...project, number: posInt, id: chars(1, 200) }),
  'pr.reply': P({ ...project, number: posInt, thread: chars(1, 200), body: chars(1, 65_536) }),
  'pr.resolve': P({ ...project, number: posInt, thread: chars(1, 200), resolved: bool }),
  'pr.updateBranch': P({ ...project, number: posInt }),
  'pr.close': P({ ...project, number: posInt }),
  'pr.rerun': P({ ...project, number: posInt, url: str.optional() }),
  'artifact.publish': P({
    ...token,
    path: str.describe("The file's path, relative to your workspace's root"),
    title: chars(1, 200).describe('A title for the human; the file name if unset').optional(),
    note: chars(1, 2000).describe('What it is and what to look at, in a sentence or two').optional(),
    url: httpsUrl
      .describe('The original this file is a copy of, such as the Claude Doc you exported it from')
      .optional(),
  }),
  // by: who asked, the agent (MCP open_url) or a command in its shell (duckdock open, as BROWSER); the tool sets it.
  // The caller's own word: an agent may run duckdock open itself. Either way the card opens nothing.
  'url.ask': P({
    ...token,
    url: webUrl.describe('The http(s) link, such as a dev server on this host (http://localhost:5173) or a PR'),
    note: chars(1, 2000).describe('What the human sees there, in a sentence').optional(),
    by: oneOf(['agent', 'cli']).optional(),
  }),
  'sandbox.run': P({
    ...token,
    command: chars(1, 100_000).describe('A shell command (sh -c), run in the root of the workspace'),
    timeoutSec: typed(z.int, `an integer of 1 to ${MAX_WAIT_SEC}`, (v) => v >= 1 && v <= MAX_WAIT_SEC)
      .describe(`Seconds until it is stopped, at most ${MAX_WAIT_SEC}; 120 if unset`)
      .optional(),
    take: z
      .array(chars(1, 4096))
      .max(20)
      .describe('Files that the command made, to copy into the workspace: paths relative to its root, up to 5 MB each')
      .optional(),
    fresh: bool.describe('true: begin with a new sandbox, without what earlier commands left there').optional(),
  }),
  'sandbox.list': P(refresh),
  'sandbox.drop': P({ workspace: workspaceId }),
  'artifact.threads_of': P({
    ...token,
    path: str
      .describe(
        "One file's threads, relative to your workspace's root, or one page's, by its address; all open ones if unset",
      )
      .optional(),
  }),
  'artifact.reply': P({
    ...token,
    thread: chars(1, 64).describe("The thread's id, as its message or artifact_threads gives it"),
    text: chars(1, MAX_ASK).describe('Your answer to the human, in a sentence or a few').optional(),
    resolve: bool.describe('Close the thread: its point is done').optional(),
  }),
  'script.run': P({ ...rid, ...workspace, name: str.optional() }),
  'script.stop': P({ ...workspace, name: str }),
  'script.list': P(workspace),
  'script.log': P({ ...workspace, name: str.optional() }),
} satisfies Partial<Record<Method, z.ZodType>>
