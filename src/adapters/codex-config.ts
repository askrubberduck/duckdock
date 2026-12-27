import { MCP_CALL_SEC, type AdapterStart } from '../protocol.ts'

const KEY_PROVIDER = {
  model_provider: 'duckdock',
  'model_providers.duckdock': {
    name: 'OpenAI (API key)',
    base_url: 'https://api.openai.com/v1',
    env_key: 'CODEX_API_KEY',
    wire_api: 'responses',
  },
}
// thread/start and thread/resume's config: config.toml keys, a dotted one setting that path alone (codex merges them
// into the user's config, its other MCP servers staying). off: the user's servers a read-only chat turns off, as their
// tools could write (codex's config/read names them). A CODEX_API_KEY in the chat's env (the key the human chose for
// codex: AGENT_TRAITS key) goes through a provider of duckdock's own: app-server reads no key from env for its built-in
// one, and ~/.codex/auth.json keeps its ChatGPT login.
export const codexConfig = (
  opts: Pick<AdapterStart, 'effort' | 'mcp' | 'servers' | 'env' | 'readOnly' | 'heavy'>,
  off: string[] = [],
): Record<string, unknown> | null =>
  opts.effort || opts.mcp || opts.heavy || off.length || opts.env?.CODEX_API_KEY
    ? {
        ...(opts.effort && { model_reasoning_effort: opts.effort }),
        ...(opts.env?.CODEX_API_KEY && KEY_PROVIDER),
        // the thread's own, so on a shared app-server too
        ...(opts.heavy && {
          allow_login_shell: false,
          'shell_environment_policy.set.PATH': `${opts.heavy.dir}:${opts.env?.PATH ?? process.env.PATH ?? ''}`,
        }),
        ...(opts.mcp && {
          ...Object.fromEntries(Object.entries(opts.servers ?? {}).map(([n, x]) => [`mcp_servers.${n}`, x])),
          'mcp_servers.duckdock': {
            command: opts.mcp.command,
            args: opts.mcp.args,
            env: opts.mcp.env,
            tool_timeout_sec: MCP_CALL_SEC, // session_wait waits up to MAX_WAIT_SEC; codex's default is 60
            // nobody is asked in a read-only chat, and codex refuses what it would ask for: a reviewer's answer among it
            ...(opts.readOnly && { tools: { factory_verdict: { approval_mode: 'approve' } } }),
          },
        }),
        ...Object.fromEntries(off.map((n) => [`mcp_servers.${n}.enabled`, false])),
      }
    : null
