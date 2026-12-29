---
paths:
  - "src/protocol/rpc*.ts"
  - "src/schema/**"
  - "src/mcp/mcp.ts"
  - "src/hostd/server.ts"
  - "src/hostd/server-*.ts"
---
# Schemas, RPC and MCP

- A new RPC method gets a params schema in its domain's `src/schema/params/<domain>.ts`, which `PARAMS`
  (`src/schema/params/params.ts`) spreads. The `server.ts` dispatch parses it before the handler.
  The method's `Methods` entry is `ParamsOf` of it.
- A new MCP tool's input is a zod schema (its method's params or a pick of `trackerArgs`). It makes the tool's
  `inputSchema` (`z.toJSONSchema`) and parses its arguments. A field that agents see needs a real zod type (`typed`,
  not `rule`). If not, the field drops out of the JSON Schema.
