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
  ghOwner,
  gitObject,
  id,
  int,
  moveMeta,
  moved,
  name100,
  num,
  posInt,
  project,
  projectId,
  refresh,
  rid,
  session,
  sessionId,
  workspaceTicket,
  token,
  view,
  workspace,
  workspaceId,
  ws,
} from './params-base-schema.ts'
import { FORGE_KINDS, MAX_ASK, type Method, TRUST_MODES, dirName } from './protocol.ts'
import { bool, httpsUrl, isStr, oneOf, rule, str, typed, upTo } from './settings-schema.ts'

// A link an agent asks the human to open (url.ask): http or https only, so no file:, javascript: or app scheme reaches
// a browser. The length first and a pattern that cannot backtrack, as httpsUrl. No format character (\p{Cf}: a bidi
// override would show the human another link than the one that opens).
const webUrl = typed(
  (e) => z.string(e),
  'an http(s) URL of up to 2000 characters',
  (v) => v.length <= 2000 && /^https?:\/\/[^\s/\x00-\x1f\x7f-\x9f\p{Cf}][^\s\x00-\x1f\x7f-\x9f\p{Cf}]*$/iu.test(v),
)

export const WORKSPACE_PARAMS = {
  'project.add': P({ path: str }),
  'project.list': P({}),
  'project.match': P({ origin: str }),
  'project.clone': P({ url: rule<string>('a git URL', (v) => isStr(v) && !!v && !v.startsWith('-')), path: str }),
  'project.create': P({
    name: rule<string>('a folder name', (v) => isStr(v) && dirName(v)),
    parent: str,
    // github: forge on GitHub, for a client before 0.10.0
    github: z.object({ owner: ghOwner }, { error: 'an object' }).optional(),
    forge: z
      .object({ kind: oneOf(FORGE_KINDS), owner: forgeOwner }, { error: 'an object' })
      .refine((f) => ownerOnForge(f.kind, f.owner), { error: 'forge.owner must be a GitHub owner' })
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
  'pr.list': P({ ...project, ...refresh }),
  'pr.view': P({ ...project, number: posInt, ...refresh }),
  'pr.ready': P({ ...project, number: posInt }),
  'pr.merge': P({ ...project, number: posInt }),
  'pr.mergeStack': P({ ...project, number: posInt }),
  'pr.checkLog': P({ ...project, url: str, all: bool.optional() }),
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
  'view.run': view,
  'view.open': view,
  'script.run': P({ ...rid, ...workspace, name: str.optional() }),
  'script.stop': P({ ...workspace, name: str }),
  'script.list': P(workspace),
  'script.log': P({ ...workspace, name: str.optional() }),
} satisfies Partial<Record<Method, z.ZodType>>
