import { z } from 'zod'

import { bool as b, str as s } from '../settings.ts'
import { n, obj, list } from './external.ts'

// opencode serve's SSE events ({type, id, data}), by type; another type is never read. One serve per session: every
// event is this session's.
const ocModel = obj({ providerID: s, id: s })
const ocTokens = obj({ input: n, output: n, reasoning: n, cache: obj({ read: n, write: n }) })
const ocFailure = obj({ message: s.nullish(), statusCode: n.nullish() }).nullish()
const ocFormField = obj({
  key: s,
  type: s,
  title: s.optional(),
  description: s.optional(),
  hidden: b.optional(),
  custom: b.optional(),
  options: list(obj({ value: s, label: s, description: s.optional() })).optional(),
})
export type OcFormField = z.infer<typeof ocFormField>
const ocEv = <T extends string, S extends z.ZodRawShape>(type: T, data: S) =>
  obj({ type: z.literal(type), id: s.nullish(), data: obj({ sessionID: s.nullish(), ...data }) })
const ocText = { text: s.nullish(), assistantMessageID: s.nullish(), ordinal: n.nullish() }
const ocSpent = { cost: n.nullish(), tokens: ocTokens.nullish(), assistantMessageID: s.nullish() }
export const ocEvent = z.discriminatedUnion('type', [
  ocEv('session.execution.started', {}),
  ocEv('session.step.started', { model: ocModel.nullish() }),
  ocEv('session.tool.input.started', { id: s, name: s }),
  ocEv('session.tool.called', { id: s, input: z.record(z.string(), z.unknown()).nullish() }),
  // metadata: each tool's own (a shell's exit, an edit's files, …)
  ocEv('session.tool.success', {
    id: s,
    content: z.unknown().optional(),
    metadata: z.record(z.string(), z.unknown()).nullish(),
  }),
  ocEv('session.tool.failed', { id: s, error: ocFailure }),
  // a running call's metadata: a subagent call's names its sub-agent's session (sessionID)
  ocEv('session.tool.progress', { id: s, metadata: z.record(z.string(), z.unknown()).nullish() }),
  ocEv('session.text.ended', ocText),
  ocEv('session.text.delta', { ...ocText, delta: s.nullish() }),
  ocEv('session.reasoning.delta', { ...ocText, delta: s.nullish() }),
  ocEv('session.reasoning.ended', ocText),
  ocEv('session.step.ended', ocSpent),
  ocEv('session.step.failed', ocSpent),
  ocEv('session.compaction.ended', { ...ocSpent, model: ocModel.nullish() }),
  ocEv('session.compaction.started', { reason: s.nullish() }),
  ocEv('session.renamed', { title: s.nullish() }),
  ocEv('session.execution.succeeded', {}),
  ocEv('session.execution.failed', { error: ocFailure }),
  ocEv('session.execution.interrupted', {}),
  // a model request it sends again: attempt counts from 1, error says why
  ocEv('session.retry.scheduled', { attempt: n.nullish(), error: ocFailure }),
  // a shell the agent's shell tool runs (whose session: its metadata's); its end names it alone (status: exited,
  // timeout, killed)
  ocEv('shell.created', {
    info: obj({ id: s, command: s.nullish(), file: s.nullish(), metadata: obj({ sessionID: s.nullish() }).nullish() }),
  }),
  ocEv('shell.exited', { id: s, exit: n.nullish(), status: s.nullish() }),
  ocEv('form.created', { form: obj({ id: s, sessionID: s.nullish(), fields: list(ocFormField) }) }),
  // an ask's end, whoever answered it: duckdock, opencode's own TUI, or opencode itself (an interrupt rejects its asks)
  ocEv('form.replied', { id: s }),
  ocEv('form.cancelled', { id: s }),
  ocEv('permission.replied', { requestID: s, reply: z.enum(['once', 'always', 'reject']) }),
  ocEv('model.updated', {}), // the serve's model list changed: no session; /api/model has it
  ocEv('mcp.status.changed', { server: s }), // its serve's own servers: no session; /api/mcp tells the state
  ocEv('permission.asked', {
    id: s,
    action: s,
    resources: list(s).nullish(),
    save: list(s).nullish(),
    metadata: z.unknown().optional(),
    source: obj({ id: s.nullish() }).nullish(),
  }),
])
export type OcEvent = z.infer<typeof ocEvent>
export const OC_EVENTS: ReadonlySet<unknown> = new Set(ocEvent.options.map((o) => o.shape.type.value))
// What says whose an event is (a form's session is its form's), and the ask to answer when the event is not of its shape.
export const ocPeek = obj({
  type: z.unknown().optional(),
  data: obj({
    sessionID: z.unknown().optional(),
    id: z.unknown().optional(),
    form: obj({ id: z.unknown().optional(), sessionID: z.unknown().optional() }).nullish(),
    info: obj({ metadata: obj({ sessionID: z.unknown().optional() }).nullish() }).nullish(),
  }).nullish(),
})

// Its answers to duckdock's calls (/api/...), `opencode auth list --format json`, and the config layer duckdock
// adds to (OPENCODE_CONFIG_CONTENT, kept whole). A message part of a type not listed here is never read.
const ocModelInfo = obj({
  providerID: s,
  id: s,
  name: s,
  enabled: b.nullish(),
  variants: list(obj({ id: s })).nullish(),
  limit: obj({ context: n.nullish() }).nullish(),
})
export type OcModelInfo = z.infer<typeof ocModelInfo>
const ocAgent = obj({ id: s, name: s.nullish(), description: s.nullish(), mode: s.nullish(), hidden: b.nullish() })
export type OcAgent = z.infer<typeof ocAgent>
const ocCommand = obj({ name: s, description: s.nullish() })
export type OcCommand = z.infer<typeof ocCommand>
const ocPart = z.discriminatedUnion('type', [
  obj({ type: z.literal('text'), text: s.nullish() }),
  obj({ type: z.literal('reasoning'), text: s.nullish() }),
  obj({
    type: z.literal('tool'),
    id: s,
    name: s,
    state: obj({
      status: s.nullish(),
      input: z.record(z.string(), z.unknown()).nullish(),
      content: z.unknown().optional(),
      error: ocFailure,
      metadata: z.record(z.string(), z.unknown()).nullish(),
    }).nullish(),
  }),
])
export const OC_PARTS: ReadonlySet<unknown> = new Set(ocPart.options.map((o) => o.shape.type.value))
const ocMessage = obj({
  id: s.nullish(),
  type: z.unknown().optional(),
  text: s.nullish(),
  model: obj({ providerID: s.nullish(), id: s.nullish() }).nullish(),
  content: list(obj({ type: z.unknown().optional() })).nullish(),
})
export type OcMessage = z.infer<typeof ocMessage>
export const oc = {
  // /api/mcp: each server's state (connected, pending, failed, needs_auth…) and a failure's error
  mcp: obj({ data: list(obj({ name: s, status: obj({ status: s, error: s.nullish() }) })) }),
  models: obj({ data: list(ocModelInfo) }),
  default: obj({ data: ocModel.nullish() }),
  providers: obj({ data: list(obj({ id: s, name: s })) }),
  agents: obj({ data: list(ocAgent).nullish() }),
  commands: obj({ data: list(ocCommand) }),
  created: obj({ data: obj({ id: s }) }),
  // POST /api/session/:id/generate: one answer on the session's context, its history untouched
  generate: obj({ data: obj({ text: s.nullish(), ...ocSpent }) }),
  // GET /api/shell/:id/output?cursor=: what the shell wrote from that byte on, and the cursor after it
  shellOutput: obj({ data: obj({ output: s, cursor: n }) }),
  // null: an empty answer
  session: obj({
    data: obj({ title: s.nullish(), location: obj({ directory: s.nullish() }).nullish() }).nullish(),
  }).nullable(),
  messages: obj({ data: list(ocMessage), cursor: obj({ next: s.nullish() }).nullish() }),
  part: ocPart,
  auth: list(obj({ name: s, connections: list(obj({ type: s })).nullish() })),
  // GET /api/integration: the provider catalog, each with its sign-in methods (env: the variables it reads a key from)
  // and the connections it found (env: in which variable).
  integrations: obj({
    data: list(
      obj({
        id: s,
        name: s,
        methods: list(obj({ type: s, names: list(s).nullish() })),
        connections: list(obj({ type: s, name: s.nullish() })).nullish(),
      }),
    ),
  }),
  config: z.looseObject(
    {
      mcp: z.record(z.string(), z.unknown()).nullish(),
      experimental: z.looseObject({ policies: z.array(z.unknown()).nullish() }).nullish(),
    },
    { error: 'an object' },
  ),
  // opencode.json(c)'s own servers, each parsed alone (mcpLocal): under mcp, or under mcp.servers
  mcpFile: obj({ mcp: z.record(z.string(), z.unknown()).nullish() }),
  // a local one; a remote one has a url and no command
  mcpLocal: obj({
    command: z.tuple([s], s),
    environment: z.record(z.string(), s).nullish(),
    enabled: b.nullish(),
    disabled: b.nullish(),
  }),
  // OpenRouter's GET /api/v1/key, for a key in duckdock's env
  openrouter: obj({ data: obj({ limit: n.nullable(), limit_remaining: n.nullable(), usage: n }) }),
}
export type OpenrouterKey = z.infer<typeof oc.openrouter>
export type OcIntegration = z.infer<typeof oc.integrations>['data'][number]
