import { BOX_TOOLS, MCP_CALL_SEC, type AdapterStart } from '../protocol.ts'

const KEY_PROVIDER = {
  model_provider: 'duckdock',
  'model_providers.duckdock': {
    name: 'OpenAI (API key)',
    base_url: 'https://api.openai.com/v1',
    env_key: 'CODEX_API_KEY',
    wire_api: 'responses',
  },
}
// What in codex runs a command on the host, or drives its programs (AdapterStart.noShell): its shell, and the MCP servers
// and apps of its plugins, which config/read does not name.
const HOST_FEATURES = ['shell_tool', 'unified_exec', 'plugins', 'apps', 'computer_use', 'browser_use', 'in_app_browser']
// thread/start and thread/resume's config: config.toml keys, a dotted one setting that path alone (codex merges them
// into the user's config, its other MCP servers staying). off: the user's servers a read-only chat turns off, as their
// tools could write (codex's config/read names them). A CODEX_API_KEY in the chat's env (the key the human chose for
// codex: AGENT_TRAITS key) goes through a provider of duckdock's own: app-server reads no key from env for its built-in
// one, and ~/.codex/auth.json keeps its ChatGPT login.
export const codexConfig = (
  opts: Pick<AdapterStart, 'effort' | 'mcp' | 'servers' | 'env' | 'readOnly' | 'heavy' | 'noShell'>,
  off: string[] = [],
): Record<string, unknown> | null =>
  opts.effort || opts.mcp || opts.heavy || opts.noShell || off.length || opts.env?.CODEX_API_KEY
    ? {
        ...(opts.effort && { model_reasoning_effort: opts.effort }),
        ...(opts.env?.CODEX_API_KEY && KEY_PROVIDER),
        // the thread's own, so on a shared app-server too
        ...(opts.noShell && Object.fromEntries(HOST_FEATURES.map((x) => [`features.${x}`, false]))),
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
            // and without a shell its commands, which hostd bounds for such a chat
            ...(opts.readOnly && {
              tools: Object.fromEntries(
                ['factory_verdict', ...(opts.noShell ? BOX_TOOLS : [])].map((x) => [x, { approval_mode: 'approve' }]),
              ),
            }),
          },
        }),
        ...Object.fromEntries(off.map((n) => [`mcp_servers.${n}.enabled`, false])),
      }
    : null
