// hostd's RPC params of the host domain (schema/params/params.ts PARAMS).
import { z } from 'zod'

import { hasInstall, INSTALLS, type Updatable } from '../../install-cmd.ts'
import {
  ARCHIVE_CLEAN_MAX,
  FORGE_KINDS,
  isAcpId,
  ISSUE_METHODS,
  type Method,
  TERM_READ_MAX,
  TERM_WAIT_MAX,
} from '../../protocol.ts'
import { ISSUE_TRACKERS } from '../../trackers/shared.ts'
import {
  autoUpdate,
  archivePath,
  bool,
  dockInput,
  intRange,
  isStr,
  mcpName,
  mcpServer,
  oneOf,
  rule,
  sharedEnvSchema,
  str,
  typed,
  upTo,
  sha256Hex,
} from '../settings.ts'
import {
  P,
  chars,
  forgeOwner,
  ownerOnForge,
  int,
  listedAgent,
  listedChatAgent,
  noOther,
  nonNeg,
  num,
  project,
  projectId,
  refresh,
  description,
  session,
  sessionId,
  token,
  workspaceId,
} from './base.ts'

const updatable = rule<Updatable>(
  `one of ${INSTALLS.join(', ')} or acp:<id>`,
  (v) => isAcpId(v) || (isStr(v) && hasInstall(v)),
)
const stamp = rule<string>('a number of ms', (v) => isStr(v) && /^\d{1,16}$/.test(v)) // an archive's
const agentTerm = { terminal: chars(1, 60).describe('Its id from term_list or term_open') },
  // a key as tmux names it: it types a name that it does not know as text
  termKey = typed(
    (e) => z.string(e),
    'one of Enter, Escape, Tab, BTab, BSpace, Space, DC, IC, Up, Down, Left, Right, Home, End, PageUp, PageDown, F1 to F12 or a character, with C-, M- or S- before it',
    (v) =>
      /^([CMS]-)*(Enter|Escape|B?Tab|BSpace|Space|DC|IC|Up|Down|Left|Right|Home|End|Page(Up|Down)|F([1-9]|1[0-2])|[!-:<-~])$/.test(
        v,
      ),
  ),
  termLines = {
    lines: typed(
      (e) => z.number(e),
      `a whole number from 1 to ${TERM_READ_MAX}`,
      (v) => Number.isInteger(v) && v >= 1 && v <= TERM_READ_MAX,
    )
      .describe('The newest lines to give. Unset: 100')
      .optional(),
  }
export const HOST_PARAMS = {
  'host.info': P({}),
  // acp: nothing reads it; a client sends it to a hostd before 0.18.0
  'host.bootstrap': P({ chatsOnly: bool.optional(), acp: bool.optional() }),
  'host.shutdown': P({ force: bool.optional(), hold: bool.optional() }),
  'fs.list': P({ path: rule<string>('a non-empty string', (v) => isStr(v) && !!v && v.length <= 4096).optional() }),
  'fs.mkdir': P({ path: str }),
  'forge.repos': P({ forge: oneOf(FORGE_KINDS), owner: forgeOwner.optional() }).refine(
    (p) => ownerOnForge(p.forge, p.owner),
    {
      error: "owner must be an owner's name on that forge",
    },
  ),
  'issues.api': P({
    tracker: oneOf(ISSUE_TRACKERS),
    site: rule<string>('an https site', (v) => isStr(v) && /^https:\/\/[^/?#@]+$/.test(v)),
    method: oneOf(ISSUE_METHODS),
    path: rule<string>('an API path', (v) => isStr(v) && v.startsWith('/') && v.length <= 4096),
    body: str.optional(),
  }),
  'host.status': P(refresh),
  'tool.updates': P(refresh),
  'agent.catalog': P(refresh),
  'host.system': P({}),
  'host.procs': P({}),
  'host.ports': P({}),
  'host.terms': P({}),
  'term.attach': z.union(
    [
      P({ workspace: workspaceId.optional(), n: nonNeg, open: bool, session: noOther }),
      P({ ...session, open: bool, workspace: noOther, n: noOther }),
    ],
    { error: 'params must be n, of a workspace or the host, or a session, and open' },
  ),
  'term.open': P({
    workspace: workspaceId.optional(),
    dir: rule<string>('an absolute path', (v) => isStr(v) && v.startsWith('/') && v.length <= 4096).optional(),
  }),
  'term.kill': P({ workspace: workspaceId.optional(), n: nonNeg, force: bool.optional() }),
  'term.rename': P({ workspace: workspaceId.optional(), n: nonNeg, label: upTo(100) }),
  'term.move': P({ workspace: workspaceId.optional(), n: nonNeg, to: workspaceId.optional() }),
  'term.give': P({ workspace: workspaceId, n: nonNeg, session: sessionId.optional() }),
  'term.box': P({ ...token, cols: nonNeg, rows: nonNeg }),
  'term.agent_list': P(token),
  'term.agent_open': P({
    ...token,
    description,
    name: chars(1, 100).describe("The terminal's name, for the human, like Dev server").optional(),
  }),
  'term.agent_send': P({
    ...token,
    description,
    ...agentTerm,
    text: chars(1, 4000).describe('Typed as it is, with no Enter after it').optional(),
    keys: z
      .array(termKey, { error: 'a list of keys' })
      .min(1)
      .max(50)
      .describe('Pressed after the text, in this order: ["Enter"], ["C-c"], ["Up", "Enter"]')
      .optional(),
  }),
  'term.agent_read': P({ ...token, ...agentTerm, ...termLines }),
  'term.agent_wait': P({
    ...token,
    ...agentTerm,
    text: chars(1, 500).describe('Wait for this text on the screen. Not a part of your own command').optional(),
    seconds: typed(
      (e) => z.number(e),
      `a number from 1 to ${TERM_WAIT_MAX}`,
      (v) => v >= 1 && v <= TERM_WAIT_MAX,
    )
      .describe(`At most. Unset: ${TERM_WAIT_MAX}`)
      .optional(),
    ...termLines,
  }),
  // idle: nobody looks at the load now, so a slow pace is enough. Unset (before 0.19.0): the full one.
  'host.load': P({ on: bool, idle: bool.optional() }),
  'host.here': P({ on: bool }),
  'git.signing': P({}),
  'agent.models': P({ agent: listedChatAgent, project: projectId.optional(), ...refresh }),
  'agent.commands': P({ agent: listedChatAgent, project: projectId.optional(), ...refresh }),
  'agent.usage': P({ agent: listedAgent, ...refresh }),
  'agent.login': P({
    agent: listedAgent,
    how: oneOf(['browser', 'device']),
    console: bool.optional(),
    sso: bool.optional(),
  }),
  'agent.loginCode': P({ id: chars(1, 100), code: chars(1, 4096) }),
  'agent.loginCancel': P({ id: chars(1, 100) }),
  'agent.providers': P({ agent: listedAgent, ...refresh }),
  'typesafe.models': P({}),
  'usage.report': P({ from: num, to: num, by: oneOf(['day', 'week']), tz: str }),
  'usage.byBranch': P({ from: num.optional(), to: num.optional() }),
  'settings.get': P({ project: projectId.optional() }),
  'settings.setHost': P({ patch: z.unknown() }),
  'settings.dock': P({ dock: dockInput }),
  'settings.labs': P({
    board: bool,
    artifacts: bool,
    browser: bool.optional(),
    automations: bool.optional(), // before 0.17.0: a hub keeps it for its members alone
    bots: bool.optional(),
  }),
  // The host's group's env, MCP servers and update rule (protocol/groups.ts HostGroup), from the kits' source (kit-sync).
  'settings.group': P({
    env: sharedEnvSchema.optional(),
    mcp: z.record(mcpName, mcpServer, { error: 'a table' }).optional(),
    autoUpdate: autoUpdate.optional(),
  }),
  'settings.setLocal': P({ ...project, patch: z.unknown() }),
  'settings.trust': P({ ...project, hash: str }),
  'settings.untrust': P(project),
  'settings.useRepo': P({ ...project, on: bool }),
  'settings.approveOrigin': P({ ...project, now: str }), // now: the origin shown (SettingsView.originChanged.now)
  'secret.set': P({ name: str, value: str }), // the name's form: hostd/settings/secrets.ts
  'secret.delete': P({ name: str }),
  'secret.list': P({}),
  'host.forget': P({}),
  pong: P({ n: int }),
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
    stamp,
    path: str,
    offset: nonNeg,
    data: rule<string>('base64', isStr),
    sha256: sha256Hex.optional(),
    roots: z.array(archivePath, { error: 'a list of paths' }).max(100).optional(), // the archive's (ArchiveMeta roots)
  }),
  'archive.restore': P({ stamp }),
  // days: the age a transcript must pass; files: those the archive holds whole, as archive.list named them
  'archive.clean': P({
    days: intRange(1, 3650),
    files: z
      .array(z.object({ path: str, size: nonNeg, mtime: nonNeg, sha256: sha256Hex }), { error: 'a list of files' })
      .max(ARCHIVE_CLEAN_MAX),
  }),
  'tool.install': P({ tool: updatable, up: bool.optional() }),
  'tool.terminal': P({ tool: updatable, up: bool.optional() }),
  'tool.terminalDone': P({ tool: updatable, run: str, code: int }),
  'host.ops': P({}),
  'host.opLog': P({ key: str }),
  'host.opDrop': P({ key: str }),
} satisfies Partial<Record<Method, z.ZodType>>
