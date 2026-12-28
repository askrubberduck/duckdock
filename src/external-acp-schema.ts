import { z } from 'zod'

import { n, obj, list } from './external-schema.ts'
import { bool as b, str as s } from './settings-schema.ts'

// ACP's messages (Agent Client Protocol, adapters/acp.ts): session/update's updates by sessionUpdate (another is never
// read), the tool call its updates and session/request_permission carry, and the results the adapter reads.
const acpText = obj({ type: s.nullish(), text: s.nullish() })
const acpToolCall = obj({
  toolCallId: s,
  name: s.nullish(), // agy's own field: the tool's name (title is a label: "File a.txt", "ls -1")
  title: s.nullish(),
  kind: s.nullish(),
  status: s.nullish(),
  rawInput: z.unknown().optional(),
  rawOutput: z.unknown().optional(), // grok's own shape (grokResult.output)
  locations: list(obj({ path: s, line: n.nullish() })).nullish(),
  content: list(
    obj({
      type: s,
      path: s.nullish(),
      oldText: s.nullish(),
      newText: s.nullish(),
      content: acpText.nullish(),
      // grok's own: an edit's texts are only the part it replaced, each place by its line
      _meta: obj({
        details: list(obj({ old_string: s, new_string: s, old_line: n.nullish() })).nullish(),
      }).nullish(),
    }),
  ).nullish(),
  _meta: obj({ 'x.ai/tool': obj({ name: s.nullish(), namespace: s.nullish() }).nullish() }).nullish(), // grok's own: the tool's name
})
// A session's own settings (its mode, its model); a select's values may come in groups.
const choice = obj({ value: s, name: s.nullish() })
const configOptions = list(
  obj({
    id: s,
    category: s.nullish(),
    currentValue: z.unknown().optional(),
    options: list(z.union([choice, obj({ options: list(choice) })])).nullish(),
  }),
)
export type AcpConfigOption = z.infer<typeof configOptions>[number]
const update = <U extends string, S extends z.ZodRawShape>(u: U, shape: S) =>
  obj({ sessionUpdate: z.literal(u), ...shape })
const acpUpdate = z.discriminatedUnion('sessionUpdate', [
  update('agent_message_chunk', { content: acpText }),
  update('agent_thought_chunk', { content: acpText }),
  update('user_message_chunk', {}),
  update('tool_call', acpToolCall.shape),
  update('tool_call_update', acpToolCall.shape),
  update('plan', { entries: list(obj({ content: s, status: s })) }),
  update('usage_update', { used: n, size: n }),
  update('session_info_update', { title: s.nullish() }),
  update('current_mode_update', { currentModeId: s }),
  update('config_option_update', { configOptions: configOptions }),
  update('available_commands_update', {
    availableCommands: list(obj({ name: s, description: s.nullish(), input: obj({ hint: s.nullish() }).nullish() })),
  }),
])
export type AcpUpdate = z.infer<typeof acpUpdate>
export const acpUpdateParams = obj({ update: acpUpdate })
export const ACP_UPDATES: ReadonlySet<unknown> = new Set(acpUpdate.options.map((o) => o.shape.sessionUpdate.value))
export const acpPeek = obj({ update: obj({ sessionUpdate: z.unknown().optional() }).nullish() })
// grok's usage of a turn, by model; the input counts the cached, cost is in 1e-10 USD ticks
const grokModels = z.record(
  s,
  obj({ inputTokens: n, outputTokens: n, cachedReadTokens: n.nullish(), costUsdTicks: n.nullish() }),
)
export type GrokModels = z.infer<typeof grokModels>
export const acpResult = {
  initialize: obj({
    protocolVersion: n,
    agentCapabilities: obj({
      loadSession: b.nullish(),
      sessionCapabilities: obj({ resume: z.unknown().optional() }).nullish(),
    }).nullish(),
    authMethods: list(
      obj({
        _meta: obj({ 'terminal-auth': obj({ command: s, args: list(s).nullish() }).nullish() }).nullish(),
      }),
    ).nullish(),
  }),
  // session/new's (sessionId), session/resume's and session/load's
  session: obj({
    sessionId: s.nullish(),
    models: obj({
      currentModelId: s.nullish(),
      availableModels: list(obj({ modelId: s, name: s.nullish() })).nullish(), // a bad entry stops no start
    }).nullish(),
    modes: obj({ currentModeId: s.nullish(), availableModes: list(obj({ id: s })) })
      .nullish()
      .catch(null),
    configOptions: configOptions.nullish().catch(null),
  }),
  permission: obj({ toolCall: acpToolCall, options: list(obj({ optionId: s, kind: s })) }),
  prompt: obj({
    stopReason: s.nullish(),
    usage: obj({
      inputTokens: n,
      outputTokens: n,
      cachedReadTokens: n.nullish(),
      cachedWriteTokens: n.nullish(),
    }).nullish(),
    _meta: obj({
      // grok's own: the context's fill, and the turn's usage
      modelId: s.nullish(),
      totalTokens: n.nullish(),
      usage: obj({ modelUsage: grokModels, costUsdTicks: n.nullish() }).nullish(),
    }).nullish(),
  }),
}
export type AcpPromptResult = z.infer<typeof acpResult.prompt>
export type AcpInitialize = z.infer<typeof acpResult.initialize>
export type AcpSession = z.infer<typeof acpResult.session>
export type AcpModel = NonNullable<NonNullable<z.infer<typeof acpResult.session>['models']>['availableModels']>[number]
// grok's own: what its requests beyond ACP carry (x.ai/exit_plan_mode, x.ai/ask_user_question), what initialize lists (its
// models) and its files.
export const grokResult = {
  editInput: obj({ file_path: s }), // an edit's input
  // todo_write: merge true patches by id; false replaces the list. A status update omits content.
  todos: obj({
    merge: b.nullish(),
    todos: list(obj({ id: s, content: s.nullish(), status: s.nullish() })),
  }),
  useTool: obj({ tool_name: s, tool_input: z.unknown().optional() }), // its use_tool's input: an MCP tool's call
  // a result that comes with no content: an MCP tool's, a listing
  output: obj({
    output: obj({ OkayOutput: z.unknown().optional() }).nullish(),
    Content: obj({ content: s }).nullish(),
  }),
  queue: obj({ runningPromptId: s.nullish(), runningKind: s.nullish() }), // x.ai/queue/changed: the turn that runs now
  exitPlan: obj({ planContent: s.nullish() }),
  questions: obj({
    questions: list(
      obj({
        question: s,
        options: list(obj({ label: s, description: s.nullish() })),
        multiSelect: b.nullish(),
      }),
    ),
  }),
  initialize: obj({
    _meta: obj({
      modelState: obj({
        currentModelId: s.nullish(),
        availableModels: list(
          obj({
            modelId: s,
            name: s,
            _meta: obj({
              totalContextTokens: n.nullish(),
              reasoningEfforts: list(obj({ id: s, default: b.nullish() })).nullish(),
            }).nullish(),
          }),
        ),
      }).nullish(),
    }).nullish(),
  }),
  auth: z.record(s, obj({ email: s.nullish(), user_id: s.nullish() }).nullable().catch(null)), // its auth.json: a login each
  whoami: obj({ userInfo: obj({ email: s.nullish() }).nullish() }), // `grok whoami --format json` (Grok 2)
  // a session's summary.json, and its updates.jsonl's lines that end a turn (usage-scan.ts)
  summary: obj({ info: obj({ id: s, cwd: s }) }),
  turnEnd: obj({
    timestamp_us: n,
    params: obj({
      update: obj({
        sessionUpdate: z.literal('turn_completed'),
        prompt_id: s.nullish(),
        elapsed_ms: n.nullish(),
        usage: obj({ modelUsage: grokModels, costUsdTicks: n.nullish() }).nullish(),
      }),
    }),
  }),
  usage: obj({
    status: z.literal('ok'),
    plan: s.nullish(),
    period: s,
    usedPercent: n,
    resetsAt: s.nullish(),
  }),
  billing: obj({
    config: obj({
      creditUsagePercent: n.nullish(),
      currentPeriod: obj({
        type: s.nullish(),
        start: s.nullish(),
        end: s.nullish(),
      }).nullish(),
      billingPeriodEnd: s.nullish(),
    }).nullish(),
    subscription_tier: s.nullish(),
  }),
}
export type GrokInitialize = z.infer<typeof grokResult.initialize>
export type GrokBilling = z.infer<typeof grokResult.billing>
// agy's own: a plan artifact's write (its tool input), and its print commands' JSON.
export const agyArtifactInput = obj({
  Path: s.nullish(),
  Content: s.nullish(),
  ArtifactMetadata: obj({
    RequestFeedback: b.nullish(),
    UserFacing: b.nullish(),
    Summary: s.nullish(),
  }).nullish(),
})
export const agyResult = {
  // `agy -p /usage --output-format json` and `/credits` (no model call, num_turns 0).
  usage: obj({
    status: s.nullish(),
    command: obj({
      data: obj({
        groups: list(
          obj({
            name: s,
            buckets: list(
              obj({
                id: s.nullish(),
                name: s.nullish(),
                window: s.nullish(),
                remaining_fraction: n.nullish(),
                reset_time: s.nullish(),
                disabled: b.nullish(),
              }),
            ),
          }),
        ).nullish(),
      }).nullish(),
    }).nullish(),
  }),
  credits: obj({
    status: s.nullish(),
    command: obj({
      data: obj({
        remaining_credits: n.nullish(),
      }).nullish(),
    }).nullish(),
  }),
}
export type AgyUsageResult = z.infer<typeof agyResult.usage>
export type AgyCreditsResult = z.infer<typeof agyResult.credits>
