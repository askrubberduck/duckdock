// Codex's requests for an approval or an answer, and the replies.
import { type ApprovalDecision } from '../protocol.ts'
import { CODEX_REQUESTS, codexRequest, type CodexItem, type CodexRequest } from '../schema/external/codex.ts'
import { parse } from '../schema/settings.ts'

export const requestOf = (method: string, params: unknown): CodexRequest | null =>
  CODEX_REQUESTS.has(method) ? parse(codexRequest, { method, params }, method) : null

// Server request -> approval_request shape, or null if not an approval we handle. items: the turn's started items by
// id (a fileChange approval names only its item, whose changes carry the diffs). id: unique across app-server
// processes (JSON-RPC ids restart at 0), the item's so the approval joins its tool row. always: what
// acceptForSession grants, absent where codex does not offer it (availableDecisions); noCancel: nor cancel.
export function approvalOf(method: string, params: unknown, items: Map<string, CodexItem> = new Map()) {
  const r = requestOf(method, params)
  return r && approvalOfRequest(r, items)
}
export function approvalOfRequest(
  r: CodexRequest,
  items: Map<string, CodexItem>,
): {
  id: string
  tool: string
  input: unknown
  always?: string
  noCancel?: true
  mcp?: true
  grant?: Record<string, unknown> // a permissions request's profile: what accept grants
  prefix?: string[]
} | null {
  const id = (item: string, sub?: string | null) => (sub ? `${item}:${sub}` : item)
  const { method, params } = r
  switch (method) {
    // A call of duckdock's own MCP tools codex asks about (one not marked read-only, in an "ask" chat), as a form
    // elicitation. Any other elicitation is not an approval: another server's form is a question, a url one refused.
    case 'mcpServer/elicitation/request': {
      if (
        params.serverName !== 'duckdock'
        || params.mode !== 'form'
        || params._meta?.codex_approval_kind !== 'mcp_tool_call'
      )
        return null
      const named = params._meta.tool_name
      const tool = typeof named === 'string' ? named : (/tool "([^"]+)"/.exec(params.message ?? '')?.[1] ?? 'tool')
      return {
        id: crypto.randomUUID(),
        tool: `${params.serverName}.${tool}`,
        input: params._meta.tool_params ?? {},
        always: `${params.serverName}'s ${tool} for the rest of this chat's agent session`,
        mcp: true,
      }
    }
    case 'item/commandExecution/requestApproval': {
      const net = params.networkApprovalContext,
        offers = params.availableDecisions,
        session = !offers || offers.includes('acceptForSession'),
        limits = { ...(offers && !offers.includes('cancel') && { noCancel: true as const }) }
      // Input to a running terminal: its command goes as terminal, so no rule's prefix reads it as this ask's command.
      if (params.kind === 'writeStdin')
        return {
          id: id(params.itemId, params.approvalId),
          tool: 'Bash',
          input: {
            stdin: true,
            itemId: params.itemId,
            ...(params.command && { terminal: params.command }),
            cwd: params.cwd,
            reason: params.reason,
          },
          ...(session && { always: "input to this terminal for the rest of this chat's agent session" }),
          ...limits,
        }
      return {
        id: id(params.itemId, params.approvalId),
        tool: 'Bash',
        input: { command: params.command, cwd: params.cwd, reason: params.reason, ...(net && { network: net }) },
        ...(!net && params.proposedExecpolicyAmendment?.length && { prefix: params.proposedExecpolicyAmendment }),
        ...(session && {
          always: net
            ? `network access to ${net.host} for the rest of this chat's agent session`
            : "this exact command for the rest of this chat's agent session",
        }),
        ...limits,
      }
    }
    case 'item/fileChange/requestApproval': {
      const it = items.get(params.itemId)
      const changes =
        it?.type === 'fileChange' ? it.changes.map((c) => ({ path: c.path, kind: c.kind, diff: c.diff })) : undefined
      return {
        id: id(params.itemId),
        tool: 'Edit',
        input: {
          itemId: params.itemId,
          reason: params.reason,
          ...(params.grantRoot && { grantRoot: params.grantRoot }),
          ...(changes && { changes }),
        },
        always: params.grantRoot
          ? `writes under ${params.grantRoot} for the rest of this chat's agent session`
          : "these files' changes for the rest of this chat's agent session",
      }
    }
    case 'item/permissions/requestApproval':
      return {
        id: id(params.itemId),
        tool: 'Permissions',
        input: { permissions: params.permissions, cwd: params.cwd, reason: params.reason },
        always: "this access for the rest of this chat's agent session",
        grant: params.permissions,
      }
  }
  return null
}

// What "never" refuses for the rest of the agent session (codex has no decline-for-session): the same MCP tool, the
// same command (or network host, or terminal's input), the same files (or write root), the same access. undefined:
// nothing to match again.
export function neverKey(a: { tool: string; input: any; mcp?: true; grant?: object }): string | undefined {
  if (a.mcp) return a.tool
  if (a.grant) return `Permissions\0${JSON.stringify(a.grant)}`
  if (a.tool === 'Bash') {
    if (a.input.stdin) return `Bash\0stdin\0${a.input.itemId}`
    const what = a.input.network?.host ?? a.input.command
    return what ? `Bash\0${what}` : undefined
  }
  const paths =
    a.input.grantRoot
    ?? (a.input.changes as { path: string }[] | undefined)
      ?.map((c) => c.path)
      .sort()
      .join('\0')
  return paths ? `Edit\0${paths}` : undefined
}

// stop: a deny that ends the turn too (cancel; a request codex takes no cancel for declines, hostd interrupts the turn).
export function decisionReply(
  d: ApprovalDecision,
  a: { mcp?: true; grant?: object; noCancel?: true } = {},
  stop?: boolean,
): unknown {
  const yes = d === 'allow' || d === 'always',
    cancel = stop && !yes
  if (a.mcp)
    return {
      action: yes ? 'accept' : cancel ? 'cancel' : 'decline',
      content: null,
      _meta: d === 'always' ? { persist: 'session' } : null,
    }
  if (a.grant) return { permissions: yes ? a.grant : {}, scope: d === 'always' ? 'session' : 'turn' }
  return {
    decision:
      d === 'allow' ? 'accept' : d === 'always' ? 'acceptForSession' : cancel && !a.noCancel ? 'cancel' : 'decline',
  }
}
