// A stdio MCP server of one tool, secret_word: it answers with its env's SECRET.
const out = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");
const tool = {
  name: "secret_word",
  description: "Returns the secret word.",
  inputSchema: { type: "object", properties: { why: { type: "string" } }, required: ["why"] },
};
for await (const line of console) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.id === undefined) continue;
  const result =
    m.method === "initialize"
      ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "echo", version: "1" } }
      : m.method === "tools/list"
        ? { tools: [tool] }
        : m.method === "tools/call"
          ? { content: [{ type: "text", text: `secret: ${process.env.SECRET}` }] }
          : {};
  out({ jsonrpc: "2.0", id: m.id, result });
}

export {}; // a module: top-level await
