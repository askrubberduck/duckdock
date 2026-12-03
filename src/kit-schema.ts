// A kit's kit.toml (src/kit.ts reads it out of a .ddkit), parsed once there. Secrets go by name only: a value never
// rides in a kit.
import { z } from 'zod'

import { KIT_AGENTS, PLUGIN_AGENTS } from './agents.ts'
import { MARKET_NAME, MARKET_SOURCE } from './marketplaces.ts'
import type { AgentKind } from './protocol.ts'
import { httpsUrl, mcpServer, mcpName, rule, isStr, upTo } from './settings-schema.ts'

const TABLE = { error: 'a table' }
export const KIT_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/
export const kitName = rule<string>(
  'lower case letters, digits and - (up to 41), starting with a letter or digit',
  (v) => isStr(v) && KIT_NAME.test(v),
)
export const SECRET_NAME = /^[A-Z_][A-Z0-9_]*$/
// A vault file's name, as hostd's vault (vault.ts), its params (params-schema.ts) and the mock check it: a path under
// ~/, no . or .. part.
export const isVaultFile = (p: string) => /^~\/[^/]/.test(p) && !p.split('/').some((x) => x === '..' || x === '.' || !x)
export function vaultFile(p: string) {
  if (!isVaultFile(p)) throw new Error(`${p}: a vault file is a path under ~/`)
}
const secretName = rule<string>(
  'a secret name: upper case letters, digits and _',
  (v) => isStr(v) && SECRET_NAME.test(v),
)
// A package a manager installs by name: no option, URL or path.
export const PKG_NAME = /^(?!-)[A-Za-z0-9@][A-Za-z0-9@._/+-]*$/
const pkgName = rule<string>('a package name (no option, URL or path)', (v) => {
  if (!isStr(v) || v.length > 200 || !PKG_NAME.test(v)) return false
  return !v.includes('://') && !v.includes('..') && !v.startsWith('/') && !v.includes('//')
})
const cmd = rule<string>('a command name', (v) => isStr(v) && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/.test(v))
// cmd: what shows it is there; a name with / (a scope, a tap) is no command, so it needs one.
const tool = z
  .strictObject({ name: pkgName, cmd: cmd.optional() }, TABLE)
  .refine((t) => t.cmd || !t.name.includes('/'), { error: 'needs cmd: a name with / is no command', path: ['cmd'] })
const PLATFORM = /^(linux|darwin)-(x64|arm64)$/
const bin = z.strictObject(
  {
    name: cmd,
    url: httpsUrl,
    path: rule<string>(
      'a path in the archive (no * ? [)',
      (v) => isStr(v) && v.length <= 200 && !/[*?[]/.test(v),
    ).optional(),
    sha256: z.record(
      rule<string>('a platform like linux-x64', (k) => isStr(k) && PLATFORM.test(k)),
      rule<string>('a sha256 in hex', (v) => isStr(v) && /^[0-9a-f]{64}$/.test(v)),
      TABLE,
    ),
  },
  TABLE,
)
// A plugin the kit installs by reference, through its agent's CLI (hostd/kit-run.ts): plugin@marketplace, the
// marketplace added from source first when the host lacks it (none: one that comes with the agent).
const marketName = rule<string>('a marketplace or plugin name', (v) => isStr(v) && MARKET_NAME.test(v))
export const marketSource = rule<string>(
  'GitHub owner/repo or an https git URL',
  (v) => isStr(v) && v.length <= 300 && MARKET_SOURCE.test(v),
)
const kitPlugin = z.strictObject(
  {
    agent: rule<AgentKind>(PLUGIN_AGENTS.join(', '), (v) => PLUGIN_AGENTS.includes(v as AgentKind)),
    name: marketName,
    marketplace: marketName,
    source: marketSource.optional(),
  },
  TABLE,
)
// A kit's env names its secrets only: the value is the host's (its secrets or the vault's).
const kitMcp = mcpServer.extend({
  env: z
    .record(
      rule<string>('named like an environment variable', (k) => isStr(k) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)),
      rule<string>(
        '${secret:NAME}: a kit carries no values',
        (v) => isStr(v) && /^\$\{secret:[A-Z_][A-Z0-9_]*\}$/.test(v),
      ),
      TABLE,
    )
    .optional(),
})
export const kitManifest = z.strictObject(
  {
    name: kitName,
    title: upTo(80).optional(), // the name the human reads; name: the file's, normalized (kitSlug)
    description: upTo(200).optional(),
    agents: z
      .array(
        rule<AgentKind>(KIT_AGENTS.join(', '), (v) => KIT_AGENTS.includes(v as AgentKind)),
        { error: 'a list of agents' },
      )
      .optional(),
    secrets: z.array(secretName, { error: 'a list of secret names' }).optional(),
    tools: z
      .strictObject(
        {
          pkg: z.array(tool, { error: 'a list of packages' }).optional(),
          npm: z.array(tool, { error: 'a list of packages' }).optional(),
          bin: z.array(bin, { error: 'a list of binaries' }).optional(),
        },
        TABLE,
      )
      .optional(),
    mcp: z.record(mcpName, kitMcp, TABLE).optional(),
    plugins: z.array(kitPlugin, { error: 'a list of plugins' }).max(100).optional(),
    // The editor's command lines by setup item (src/client/setup-kit.ts): install in place of duckdock's, setup after
    // it. install.sh is made from them; they are kept here so the editor shows them again.
    commands: z
      .record(
        rule<string>('a setup item', (k) => isStr(k) && /^[a-z0-9][a-z0-9-]{0,40}$/.test(k)),
        z.strictObject({ install: upTo(2000).optional(), setup: upTo(4000).optional() }, TABLE),
        TABLE,
      )
      .optional(),
  },
  TABLE,
)
export type KitManifest = z.infer<typeof kitManifest>
const host = rule<string>('a host name', isStr)
const id = rule<string>('a library id', isStr)
const move = rule<string>('a move id', isStr)
const wipes = z.array(z.strictObject({ host, id, move }, TABLE), { error: 'a list of libraries' })
// <home>/library.json: the library's own id, made once, and its marks (hostd/library-marks.ts).
export const libraryJson = z.strictObject(
  {
    id,
    // the source it waits for, or with frozen the target it moves to. No id: a source off line, bound on first sight.
    // move: the move's, the one copy that may land; none: a stopped move, or a source not known
    pending: z.strictObject({ host, id: id.optional(), move: move.optional() }, TABLE).optional(),
    frozen: z.literal(true).optional(),
    wiped: z.literal(true).optional(),
    wipe: wipes.optional(), // the sources before it still to be erased, and the move each was frozen for
  },
  TABLE,
)
// A library's snapshot (library.export, library.import): its files by name, base64; kits.json among them. move: whose
// it is and of which move.
export const librarySnapshot = z.strictObject(
  {
    move: z.strictObject({ id, move, wipe: wipes }, TABLE),
    files: z.record(
      rule<string>('a library file', (k) => isStr(k) && LIBRARY_FILE.test(k)),
      rule<string>('base64', isStr),
      TABLE,
    ),
  },
  TABLE,
)
// The vault's vault.json and secrets.json (hostd/vault.ts), parsed where they are read and at a library import.
export const vaultJson = z.strictObject(
  {
    entries: z.array(
      z.strictObject(
        {
          id: rule<string>('a uuid', (v) => isStr(v) && /^[0-9a-f-]{36}$/.test(v)),
          kind: z.enum(['secret', 'file']),
          name: rule<string>(
            'a secret name or a ~/ path',
            (v) => isStr(v) && (SECRET_NAME.test(v) || /^~\/[^/]/.test(v)),
          ),
          mode: z.union([z.literal(0o600), z.literal(0o644)]).optional(),
          hosts: z.union([z.literal('all'), z.array(rule<string>('a host name', isStr))]).nullable(),
          at: rule<number>('a time', (v) => typeof v === 'number'),
        },
        TABLE,
      ),
    ),
  },
  TABLE,
)
// A host's secrets.json is of its form too (hostd/settings.ts secretStore), from an older build's mark.
export const vaultSecrets = z.record(
  rule<string>('a secret name', (k) => isStr(k) && SECRET_NAME.test(k)),
  z.object({
    value: rule<string>('a string', isStr),
    updatedAt: rule<number>('a time', (v) => typeof v === 'number'),
    from: z.literal('vault').optional(),
  }),
  TABLE,
)
// kits.json, a kit, its ready version, and the vault's files (hostd/vault.ts): secrets.json, vault.json, files/<id>.
export const LIBRARY_FILE =
  /^(kits\.json|(\.approved\/)?[a-z0-9][a-z0-9-]{0,40}\.ddkit|vault\/(secrets\.json|vault\.json|files\/[0-9a-f-]{36}))$/
const hashes = z.record(
  kitName,
  z.array(rule<string>('a sha256 in hex', (v) => isStr(v) && /^[0-9a-f]{64}$/.test(v))),
  TABLE,
)
// The library's kits.json (hostd/kit-library.ts): each kit's hosts, all or a list.
export const kitsJson = z.strictObject(
  {
    hosts: z.record(
      kitName,
      z.union([z.literal('all'), z.array(rule<string>('a host name', isStr), { error: 'a list of hosts' })], {
        error: '"all" or a list of hosts',
      }),
      TABLE,
    ),
    // the kits that are one host's own (Prepare server's setup kit, not saved for others): no picker offers them
    own: z.array(kitName).optional(),
    // each kit's approved execs (the human's kit.approve): a version with one of them goes to the hosts
    approved: hashes.optional(),
    // each kit's versions that an agent made (kit.agent_save): one goes to the hosts only once kit.approve names it
    held: hashes.optional(),
  },
  TABLE,
)
