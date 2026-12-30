// An agent's own MCP servers as its config files hold them (AgentModule.mcpServers): the stdio ones, but duckdock's,
// each secret env value as its ${secret:NAME} (envTaken). A file that does not read or parse is skipped; an entry not
// of the shape is dropped alone.
import { appendFileSync } from 'node:fs'

import type { z } from 'zod'

import { hadLine } from '../mcp/heavy-had.ts'
import { type AdapterStart, type AgentMcp, envTaken } from '../protocol.ts'
import type { McpServers } from '../schema/external/plugin.ts'
import { parse } from '../schema/settings.ts'

export async function readConfig<S extends z.ZodType>(file: string, decode: (t: string) => unknown, schema: S) {
  try {
    return parse(schema, decode(await Bun.file(file).text()), file, [])
  } catch {
    return null
  }
}

export const stdioOf = (from: string, servers: McpServers, use = (_name: string) => true): AgentMcp[] =>
  Object.entries(servers ?? {}).flatMap(([name, d]) =>
    d.command && (!d.type || d.type === 'stdio') && name !== 'duckdock' && use(name)
      ? [
          {
            name,
            from,
            command: d.command,
            ...(d.args?.length && { args: d.args }),
            ...(d.env
              && Object.keys(d.env).length && {
                env: Object.fromEntries(Object.entries(d.env).map(([k, v]) => [k, envTaken(k, v)])),
              }),
          },
        ]
      : [],
  )

// env, all that the agent's process gets, with the pool's wrappers in front (AdapterStart.heavy), for an agent whose shell
// takes PATH and SHELL from it. What the adapter itself has set (a token among it) is no part of a command line: it goes to
// no other host (mcp/heavy-had.ts).
export function heavyEnv(heavy: AdapterStart['heavy'], env: Record<string, string | undefined>) {
  if (!heavy) return env
  appendFileSync(heavy.had, Object.entries(env).map(hadLine).join(''))
  return { ...env, PATH: `${heavy.dir}:${env.PATH ?? ''}`, ...(heavy.shell && { SHELL: heavy.shell }) }
}
