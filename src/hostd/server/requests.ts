// One request of a connection: who may call the method, its params' parse, its handler and the answer.
import { mark } from '../../node/watchdog.ts'
import {
  HostError,
  hubPlaced,
  isAgentMethod,
  type Method,
  ONCE,
  type Params,
  type Result,
  type RpcRequest,
} from '../../protocol.ts'
import { fitLibrary } from '../../schema/before-0.18.ts'
import { PARAMS } from '../../schema/params/params.ts'
import { parse } from '../../schema/settings.ts'
import type { createHubMember } from '../hub/member.ts'
import type { createOnce } from '../once.ts'
import { BOARD_TOOLS } from '../sessions/board.ts'
import type { Sessions } from '../sessions/sessions.ts'
import type { Connections, Sock } from './connections.ts'

export type Handlers = { [M in Method]: (p: Params<M>, s: Sock) => Result<M> | Promise<Result<M>> }

export function createRequests({
  handlers,
  member,
  once,
  redact,
  send,
  gone,
  ours,
  factorySeen,
  boardTool,
}: Pick<Connections, 'send' | 'gone' | 'ours'> & {
  handlers: Handlers
  member: Pick<ReturnType<typeof createHubMember<Sock>>, 'hubbed' | 'joined' | 'check'>
  once: ReturnType<typeof createOnce>
  redact(s: string): string
  factorySeen(all: boolean): void
  boardTool: Sessions['boardTool']
}) {
  // A hub's member takes kits, the vault, the shared settings, its automations and its open folders from its hub alone: another client's
  // would fight it.
  const fromHub = (_: unknown, s: Sock) => {
    if (member.hubbed() && !member.joined(s))
      throw new HostError(
        'hub',
        "this host's kits, secrets, folders, automations and shared settings come from its hub; refused from another connection",
      )
  }
  // What host.forget erased: a kit-sync pass under way then must not bring it back.
  const toKept = (p: unknown, s: Sock) => {
    fromHub(p, s)
    if (s.data.forgot) throw new HostError('hub', 'this host was removed; connect again')
  }
  // A method's check before its rid is looked up, so an old hub's retry is refused too. hubPlaced's calls go to
  // member.check (hub/member.ts) first.
  const before: Partial<Record<Method, (p: never, s: Sock) => void>> = {
    'kit.apply': fromHub,
    'kit.drop': fromHub,
    'vault.put': fromHub,
    'vault.drop': fromHub,
    'vault.secrets': toKept,
    'settings.dock': fromHub,
    'settings.labs': fromHub,
    'settings.group': fromHub,
    'folders.allow': fromHub,
    'automation.sync': toKept,
  }

  return function handle(s: Sock, line: string) {
    let req: RpcRequest
    try {
      req = JSON.parse(line)
    } catch {
      return send(s, { id: 0, error: { code: -32700, message: 'parse error' } })
    }
    // Every stored secret redacted: a message may quote the caller's params or a tool's output.
    const fail = (e: unknown) =>
      send(s, {
        id: req.id,
        error: {
          code: -32000,
          message: redact((e as Error)?.message ?? String(e)).trim(),
          ...(e instanceof HostError && { kind: e.kind, ...(e.host && { host: e.host }) }),
        },
      })
    const h = (
      typeof req.method === 'string' && Object.hasOwn(handlers, req.method) ? handlers[req.method as Method] : undefined
    ) as ((p: unknown, s: Sock) => unknown) | undefined
    if (!h)
      return send(s, {
        id: req.id,
        error: { code: -32601, message: redact(`unknown method ${req.method}`), kind: 'unknown_method' },
      })
    if (req.method !== 'pong') {
      mark(`rpc ${req.method}`)
      s.data.agent = (isAgentMethod(req.method) || req.method === 'folders.join') && (s.data.agent ?? true)
    }
    // pong: anyone's, an agent's MCP server too; it does nothing.
    if (req.method !== 'pong' && !isAgentMethod(req.method) && ours(s)) {
      return send(s, {
        id: req.id,
        error: {
          code: -32000,
          message: `${req.method} is the human's: refused to a process this hostd started (an agent, its shell or a script) or one it could not tell`,
        },
      })
    }
    try {
      if (req.method === 'automation.sync') fitLibrary(req.params) // before 0.18.0: the hub's list may hold a bot
      const p = parse(PARAMS[req.method as Method], req.params ?? {}, ''),
        rid = 'rid' in p && ONCE.includes(req.method as Method) ? p.rid : undefined
      if (hubPlaced(req.method, p)) member.check(p, s)
      ;(before[req.method as Method] as ((p: unknown, s: Sock) => void) | undefined)?.(p, s)
      const r = rid ? once('act' in p ? `${req.method}:${p.act.do}` : req.method, rid, () => h(p, s)) : h(p, s)
      const seen0 =
        req.method.startsWith('factory.') && req.method !== 'factory.list' && req.method !== 'factory.counts'
          ? () => factorySeen(true)
          : () => {}
      // A line chat's factory_* call, once it succeeded, goes on its project's board too.
      const tool = BOARD_TOOLS.has(req.method as Method) && 'token' in p ? p : null
      const seen = tool ? () => (seen0(), boardTool(tool.token, req.method, tool)) : seen0
      // Results are not redacted wholesale: what holds agent output was redacted where it was stored, and file
      // contents and diffs (workspace.read…) are the user's own files on their own host, open to the shell anyway.
      // Sync results go out immediately so no notification can overtake the response.
      const answered = (result: unknown) => {
        send(s, { id: req.id, result })
        if (s.data.raw) gone(s)
        seen()
      }
      if (r instanceof Promise) r.then(answered, fail)
      else answered(r)
    } catch (e) {
      fail(e)
    }
  }
}
