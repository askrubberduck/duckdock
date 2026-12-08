// The MCP server's relay tools (mcp.ts mcp_relay_list, mcp_relay_put): an ordinary chat's agent reads what this host
// runs for its chats and puts a server into this host's own layer. Each put waits for the human (hostd asks, in every
// permission mode: a bypass chat's agent asks nobody), then goes through settings.setHost's write. Groups stay the
// human's. env leaves by name only; a command line, redacted and its secret args masked, only for a server of the
// chat's repo.
import {
  envTaken,
  type HostSettings,
  maskArgs,
  type Params,
  type Result,
  SECRET_ONLY,
  secretArgs,
  secretName,
  secretRef,
  type SessionId,
  URL_CREDS,
} from '../protocol.ts'
import { mcpServer, parse } from '../settings-schema.ts'
import type { Db } from './db.ts'
import { mcpFound } from './mcp-found.ts'
import { lists } from './mcp-run.ts'
import type { Settings } from './settings.ts'

type Def = NonNullable<HostSettings['mcp']>[string]
const names = (env?: Record<string, string>) => (env && Object.keys(env).length ? { env: Object.keys(env) } : {})

export function createMcpAgent(o: {
  db: Db
  settings: Settings
  chat: (token: string) => SessionId // the token's chat; throws for none, or a line's
  allowed: (session: SessionId) => boolean // the relay's: no reviewer's, role's or read-only chat
  origin: (session: SessionId) => string | null | undefined // the chat's project's approved origin
  ask: (session: SessionId, input: unknown) => Promise<string | undefined> // the human's answer (sessions hostAsk)
  setHost: (patch: unknown) => unknown // settings.setHost's handler
}) {
  const chat = (token: string) => {
    const s = o.chat(token)
    if (!o.allowed(s)) throw new Error("a reviewer's or a role's chat has no MCP relay tools")
    return s
  }
  // Every layer's servers, the higher one's over the lower: each with the layer it comes from.
  const servers = () => {
    const v = o.settings.get({})
    const layer = (n: string) =>
      Object.hasOwn(v.host.mcp ?? {}, n) ? 'host' : Object.hasOwn(v.app?.mcp ?? {}, n) ? 'group' : 'kit'
    const all: Record<string, Def> = { ...v.kitMcp, ...v.app?.mcp, ...v.host.mcp }
    return Object.entries(all).map(([name, d]) => ({ name, d, layer: layer(name) as 'host' | 'group' | 'kit' }))
  }
  const line = (d: Def) => ({
    command: URL_CREDS.test(d.command) ? '***' : d.command,
    ...(d.args?.length && { args: maskArgs(d.args) }),
  })
  return {
    async list(p: Params<'mcp.agent_list'>): Promise<Result<'mcp.agent_list'>> {
      const s = chat(p.token),
        origin = o.origin(s),
        { missing } = o.settings.mcp()
      return o.settings.redact({
        servers: servers().map(({ name, d, layer }) => ({
          name,
          layer,
          ...(origin && lists(d.repos, origin) && { ...line(d), ...names(d.env) }),
          repos: d.repos,
          ...(missing[name] && { missing: missing[name] }),
        })),
        found: (await mcpFound(o.settings, o.db)).map(({ env, command, args, ...x }) => ({
          ...x,
          ...line({ command, args, repos: [] }),
          ...names(env),
        })),
      })
    },
    async put(p: Params<'mcp.agent_put'>): Promise<Result<'mcp.agent_put'>> {
      const s = chat(p.token)
      const { token: _, name, remove, ...rest } = p
      let def: Def | null = null
      if (!remove) {
        if (!p.command) throw new Error('command is required, unless remove')
        def = parse(mcpServer, { ...rest, repos: p.repos ?? ['*'] }, `mcp.${name}`)
        // a secret's value never goes in plain: the agent names it by reference
        const plain = Object.entries(def.env ?? {}).filter(([k, x]) => envTaken(k, x) !== x && !SECRET_ONLY.test(x))
        if (plain.length)
          throw new Error(
            `env ${plain.map(([k]) => k).join(', ')}: a secret goes by reference (${plain.map(([k]) => `${k}=${secretRef(secretName(k))}`).join(', ')}), never its value`,
          )
        if (URL_CREDS.test(def.command) || secretArgs(def.args ?? []))
          throw new Error(
            `the command line holds a secret: put it in env by reference (NAME=${secretRef('NAME')}) and read it from there, never its value`,
          )
      } else if (!Object.hasOwn(o.settings.get({}).host.mcp ?? {}, name))
        throw new Error(`no server ${name} in this host's own MCP servers`)
      // what the put replaces or shadows, in whichever layer it is: the human sees it beside the new one
      const old = servers().find((x) => x.name === name)
      const no = await o.ask(s, {
        name,
        ...(def ?? { remove: true }),
        ...(old && { was: { layer: old.layer, ...line(old.d) } }),
      })
      if (no) throw new Error(no)
      // a put replaces the server whole: the merge patch clears what it leaves out (hostd merges a layer's patch)
      const was = o.settings.get({}).host.mcp?.[name]
      o.setHost({
        mcp: {
          [name]: def && {
            command: def.command,
            args: def.args ?? null,
            env: def.env
              ? { ...Object.fromEntries(Object.keys(was?.env ?? {}).map((k) => [k, null])), ...def.env }
              : null,
            repos: def.repos,
          },
        },
      })
      return {}
    },
  }
}
