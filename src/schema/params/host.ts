// hostd's RPC params of the host domain (schema/params/params.ts PARAMS).
import { z } from 'zod'

import { hasInstall, INSTALLS, type Updatable } from '../../install-cmd.ts'
import { ARCHIVE_CLEAN_MAX, FORGE_KINDS, isAcpId, ISSUE_METHODS, type Method } from '../../protocol.ts'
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
  upTo,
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
  session,
  sha256Hex,
  workspaceId,
} from './base.ts'

const updatable = rule<Updatable>(
  `one of ${INSTALLS.join(', ')} or acp:<id>`,
  (v) => isAcpId(v) || (isStr(v) && hasInstall(v)),
)
const stamp = rule<string>('a number of ms', (v) => isStr(v) && /^\d{1,16}$/.test(v)) // an archive's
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
  'host.load': P({ on: bool }),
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
