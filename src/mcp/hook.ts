import { join } from 'node:path'

import type { Result } from '../protocol.ts'
import { codexHookInput, subagentInput } from '../schema/external/external.ts'
import { hostd, readAskFile, type Rpc } from './rpc.ts'

// `duckdock hook <file>`: an agent's PreToolUse command hook for its own subagent start (codex's spawn_agent;
// AdapterStart.subagent.hook), and for each of its calls while a rule of the human's denies (AdapterStart.denied.hook).
// stdin: the hook's JSON; stdout: a deny with hostd's reason, else nothing, which allows.
// file: hostd's, readable by the human alone (0600), with the chat's token and duckdock's home. argv would show the
// token to each user of the host, and a shared app-server's env belongs to no one chat.
// A call that hostd cannot check is refused, so no deny is passed over; settings that do not read refuse a subagent
// start too. Else a start fails open when hostd cannot answer (its file gone, hostd gone or slower than its file's ms:
// HOOK_MS, past ROUTE_MS where hostd routes a start, spawn.native duckdock): a hook that blocks would freeze the turn.
// A routed start goes on with its input whole, model and reasoning_effort swapped (codex's hook output has no context
// for the agent: hostd's event says it). Input of a shape it does not know (a codex update) is allowed too, with a line
// on stderr for codex's hook log: refusing every call for a format change would break each codex chat, and hostd has
// nothing to check it by.

// f's call to hostd, with the chat's token; throws where hostd cannot answer in time.
async function asked<T>(file: string, f: (call: Rpc, token: string) => Promise<T>): Promise<T> {
  const { token, home, ms } = readAskFile(file)
  return Promise.race([
    f(hostd(join(home, 'hostd.sock')), token),
    Bun.sleep(ms).then(() => Promise.reject(new Error('hostd is slow'))),
  ])
}

const refuse = (why: string) =>
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: why,
      },
    }),
  )

const UNCHECKED = "Not run: duckdock did not answer, so the human's deny rules are not checked. Send the call again."

export async function hook([file]: string[]) {
  const unknown = (e: { issues: { message: string }[] }) => {
    process.stderr.write(`duckdock hook: input of an unknown shape, the call allowed: ${e.issues[0]?.message}\n`)
    process.exit(0)
  }
  const r = codexHookInput.safeParse(await Bun.stdin.json().catch(() => null))
  if (!r.success) return unknown(r.error)
  const h = r.data,
    spawns = /^(collaboration)?spawn_agent$/.test(h.tool_name)
  // The names that codex's asks and the chat have for these, so that one rule holds on both; a patch is no command.
  const c =
    h.tool_name === 'apply_patch'
      ? { tool: 'Edit', input: { patch: h.tool_input } }
      : { tool: spawns ? 'Agent' : h.tool_name, input: h.tool_input }
  const { deny }: Result<'session.denied'> = await asked(file!, (call, token) =>
    call('session.denied', { token, id: h.tool_use_id ?? crypto.randomUUID(), ...c }),
  ).catch(() => (spawns ? {} : { deny: UNCHECKED }))
  if (deny) refuse(deny)
  if (deny || !spawns) process.exit(0)
  const spawn = subagentInput.nullish().safeParse(h.tool_input)
  if (!spawn.success) return unknown(spawn.error)
  const i = spawn.data,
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
  const said: Result<'session.subagent'> = await asked(file!, (call, token) =>
    call('session.subagent', { token, tool: h.tool_name, ...at, ...(h.tool_use_id && { call: h.tool_use_id }) }),
  ).catch(() => ({})) // fail open, as above
  if (said.deny) refuse(said.deny)
  else if (said.model || said.effort)
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'allow',
          updatedInput: {
            ...i,
            ...(said.model && { model: said.model }),
            ...(said.effort && { reasoning_effort: said.effort }),
          },
        },
      }),
    )
  process.exit(0)
}
