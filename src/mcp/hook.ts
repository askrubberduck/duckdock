import { join } from 'node:path'

import type { Result } from '../protocol.ts'
import { codexHookInput } from '../schema/external/external.ts'
import { hostd, readAskFile } from './rpc.ts'

// `duckdock hook <file>`: an agent's PreToolUse command hook for its own subagent start (codex's spawn_agent;
// AdapterStart.subagent.hook). stdin: the hook's JSON; stdout: a deny with hostd's reason, else nothing, which allows.
// file: hostd's, readable by the human alone (0600), with the chat's token and duckdock's home. argv would show the
// token to each user of the host, and a shared app-server's env belongs to no one chat. It fails open when hostd
// cannot answer (its file gone, hostd gone or slower than its file's ms: HOOK_MS, past ROUTE_MS where hostd routes a
// start, spawn.native duckdock): a hook that blocks would freeze the turn. A routed start goes on with its input whole,
// model and reasoning_effort swapped (codex's hook output has no context for the agent: hostd's event says it). Input
// of a shape it does not know (a codex update) is allowed too, with a line on stderr for codex's hook log: refusing
// every spawn_agent for a format change would break each codex chat, and hostd has nothing to check it by.
export async function hook([file]: string[]) {
  const r = codexHookInput.safeParse(await Bun.stdin.json().catch(() => null))
  if (!r.success) {
    process.stderr.write(`duckdock hook: input of an unknown shape, the start allowed: ${r.error.issues[0]?.message}\n`)
    process.exit(0)
  }
  const h = r.data,
    i = h.tool_input,
    model = i?.model,
    role = i?.agent_type
  // a fork (fork_turns omitted or "all", or v1's fork_context not false) runs the chat's model, and takes no override.
  // A v1 spawn_agent without fork_context counts as a fork too: it fails safe, never routed.
  const fork = !(i?.fork_turns && i.fork_turns !== 'all') && i?.fork_context !== false
  // no model: the chat's runs, unless a role names the agent, which may set its own model
  const at = model
    ? { check: 'model' as const, model }
    : role
      ? { check: 'unknown' as const, type: role }
      : { check: 'chat' as const, ...(!fork && { open: true, ...(i?.task_name && { about: i.task_name }) }) }
  const said: Result<'session.subagent'> = await (async () => {
    const { token, home, ms } = readAskFile(file!)
    return Promise.race([
      hostd(join(home, 'hostd.sock'))('session.subagent', {
        token,
        tool: h.tool_name,
        ...at,
        ...(h.tool_use_id && { call: h.tool_use_id }),
      }),
      Bun.sleep(ms).then(() => ({})),
    ])
  })().catch(() => ({})) // fail open, as above
  if (said.deny)
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: said.deny,
        },
      }),
    )
  else if (said.model || said.effort)
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'allow',
          updatedInput: {
            ...h.tool_input,
            ...(said.model && { model: said.model }),
            ...(said.effort && { reasoning_effort: said.effort }),
          },
        },
      }),
    )
  process.exit(0)
}
