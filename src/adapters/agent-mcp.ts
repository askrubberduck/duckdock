// An agent's own MCP servers as its config files hold them (AgentModule.mcpServers): the stdio ones, but duckdock's,
// each secret env value as its ${secret:NAME} (envTaken). A file that does not read or parse is skipped; an entry not
// of the shape is dropped alone.
import type { z } from 'zod'

import type { McpServers } from '../external-plugin-schema.ts'
import { type AgentMcp, envTaken } from '../protocol.ts'
import { parse } from '../settings-schema.ts'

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
