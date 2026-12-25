// hostd's RPC params of the kits domain (params-schema.ts PARAMS).
import { z } from 'zod'

import { SETUP_ITEMS, type SetupId } from './client/setup-kit.ts'
import { SECRET_NAME, folderPatch, kitManifest, kitName, marketSource } from './kit-schema.ts'
import {
  P,
  agent,
  agentKit,
  chars,
  envPatch,
  groups,
  sha256Hex,
  kitAgent,
  nonNeg,
  posInt,
  groupsAsked,
  token,
  vaultPath,
} from './params-base-schema.ts'
import { KIT_LOG, type Method, reservedSecret } from './protocol.ts'
import {
  autoUpdate,
  bool,
  groupId,
  intRange,
  isStr,
  mcpName,
  mcpServer,
  oneOf,
  rule,
  str,
  typed,
  upTo,
} from './settings-schema.ts'

export const KIT_PARAMS = {
  'kit.list': P({ groups: groupsAsked }),
  'kit.get': P({ name: kitName, current: bool.optional(), export: bool.optional() }),
  'kit.review': P({ name: kitName, items: bool.optional() }), // items: a hostd before 0.14.0 asks for true
  'kit.approve': P({ name: kitName, exec: sha256Hex }),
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
    base: sha256Hex,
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
        'All setup items the kit installs: they go into [tools] items, with their default [commands]. Unset: as the files say',
      )
      .optional(),
  }),
  'kit.assign': P({ name: kitName, groups }),
  // Host groups on the kits' source (hostd/kit-library.ts). put: no id makes one; env, mcp, folders: patches by name
  // (null takes one out), so two writers lose none of each other's; delete: never main.
  'group.list': P({}),
  'group.put': P({
    id: groupId.optional(),
    name: chars(1, 100).optional(),
    env: envPatch.optional(),
    mcp: z.record(mcpName, mcpServer.nullable(), { error: 'a table' }).optional(),
    folders: folderPatch.optional(),
    autoUpdate: autoUpdate.nullable().optional(),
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
    format: posInt.optional(), // freeze: the target's LibraryState.format
    seen: P({ pending: str.optional(), move: str.optional() }).optional(), // from null: the marks shown (none: live)
  }).refine((p) => p.from !== null || !p.op, { error: 'op needs from' }),
  'library.state': P({}),
  'library.export': P({ self: str }),
  'library.import': P({ token: str }),
  'library.wipe': P({ self: str, move: str }),
  'library.wiped': P({ id: str }),
  'kit.apply': P({ name: kitName, version: sha256Hex, exec: z.union([sha256Hex, z.literal('')]), token: str }),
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
  'vault.list': P({ groups: groupsAsked }),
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
    over: z.union([sha256Hex, z.literal('')]).optional(), // the sha256 seen there ('' none); none: the vault's own only
  }),
  'vault.drop': P({ path: vaultPath, sha256: sha256Hex }),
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
  'vault.take': P({ id: str, host: str, seen: z.union([sha256Hex, z.literal('')]) }),
  'vault.keep': P({ name: vaultPath, seen: z.union([sha256Hex, z.literal('')]) }),
  'kit.log': P({ name: kitName, tail: intRange(1, KIT_LOG).optional() }),
  'kit.resolve': P({
    name: kitName,
    path: str,
    take: oneOf(['take', 'keep']),
    disk: z.union([sha256Hex, z.literal('')]),
    kit: z.union([sha256Hex, z.literal('')]),
  }),
} satisfies Partial<Record<Method, z.ZodType>>
