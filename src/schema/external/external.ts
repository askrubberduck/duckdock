// External responses (D6): the shared rules of every file of this folder, and the inputs that no other one holds
// (subagent and hook inputs, nvidia-smi, the site, claude's settings env and channel, ask input and claude.ai content). Only the fields the code reads; one read with ?. or ?? is nullish here; objects are not
// strict, so a vendor's extra fields pass.
import { z } from 'zod'

import { IMAGE_MIMES } from '../../protocol/session.ts'
import { bool as b, isNum, isStr, rule, str as s } from '../settings.ts'

export const n = rule<number>('a number', isNum)
export const obj = <S extends z.ZodRawShape>(shape: S) => z.object(shape, { error: 'an object' })
export const list = <T extends z.ZodType>(t: T) => z.array(t, { error: 'a list' })
export const nodes = <T extends z.ZodType>(t: T) => obj({ nodes: list(t) })
export const named = obj({ name: s.nullish() }).nullish()

// A subagent tool's input as a PreToolUse hook gets it (claude's Agent, Task, Workflow; codex's spawn_agent): what the
// bounds' check reads (AdapterStart.subagent).
// agent_type: codex's role, which may set its own model. description, prompt (claude), task_name (codex): what the
// start is for, as duckdock routes it (spawn.native duckdock). fork_turns ("none" or "all", the default), fork_context
// (v1): codex's fork, which runs the chat's model and takes no override. Loose: a routed start's input goes back whole,
// its model swapped.
export const subagentInput = z.looseObject(
  {
    model: s.nullish(),
    subagent_type: s.nullish(),
    agent_type: s.nullish(),
    description: s.nullish(),
    prompt: s.nullish(),
    task_name: s.nullish(),
    fork_turns: s.nullish(),
    fork_context: z.boolean().nullish(),
  },
  { error: 'an object' },
)
// A claude settings file's env (user, project, local, managed): where the human may set the default subagent model.
export const claudeSettingsEnv = obj({ env: z.record(z.string(), z.unknown()).nullish() })
// A claude settings file's release channel: what its own update installs. Another value: as if unset.
export const claudeChannel = obj({ autoUpdatesChannel: z.enum(['latest', 'stable']).nullish() })
// A claude settings file whole, as hostd sets one key in it (claude.ts setChannel): every key kept, in its order.
export const claudeSettingsFile = z.record(z.string(), z.unknown(), { error: 'a JSON object' })
// claude's AskUserQuestion input as canUseTool gets it: what the question the human answers reads.
export const claudeAskInput = obj({
  questions: list(
    obj({
      question: s,
      header: s.optional(),
      options: list(obj({ label: s, description: s.optional() })),
      multiSelect: b.optional(),
    }),
  ),
})
// `claude agents --json`: its sessions that run; one that ended has no pid.
export const claudeSessions = list(obj({ pid: n.nullish(), status: s.nullish(), waitingFor: s.nullish() }))
// What canUseTool's options carry beyond the SDK's type (0.3.337): the kind of the CLI's reason to ask.
export const claudeAskWhy = obj({ decisionReasonType: s.nullish() })
// codex's PreToolUse hook's stdin (`duckdock hook`, mcp/mcp.ts hook).
export const codexHookInput = obj({ tool_name: s, tool_use_id: s.nullish(), tool_input: z.unknown() })

// nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits, a line a GPU
// split at its commas: util a share (1 full), memory in bytes. [N/A] fails the line.
const csvNum = z.coerce.number({ error: 'a number' })
export const nvidiaSmiGpu = z
  .tuple([s, csvNum, csvNum, csvNum], { error: 'name, util, used, total' })
  .transform(([model, util, used, total]) => ({
    model,
    util: util / 100,
    memUsed: used * 2 ** 20,
    memTotal: total * 2 ** 20,
  }))
export type HostGpu = z.output<typeof nvidiaSmiGpu>

// duckdock.dev's /latest.json, the update check's first source (client/installs/self-update.ts). The site may add
// fields; only version is read.
export const siteLatest = obj({
  version: rule<string>('a version X.Y.Z', (v) => isStr(v) && /^\d+\.\d+\.\d+$/.test(v)),
})

// A claude.ai message's content (adapters/claude-remote.ts): a string, or blocks. A pasted image is taken as session.send takes
// it; any other block (a URL or file image, a tool block, junk) reads as null.
export const claudeAiContent = z.union([
  s,
  list(
    z.union([
      obj({ type: z.literal('text'), text: s }),
      obj({
        type: z.literal('image'),
        source: obj({ type: z.literal('base64'), media_type: z.enum(IMAGE_MIMES), data: s }),
      }),
      z.unknown().transform(() => null),
    ]),
  ),
])

// What claude says of Remote Control and the SDK does not type (0.3.347, claude 2.1.357; adapters/claude-remote.ts):
// enableRemoteControl's answer, the link's state, a model or a title picked on claude.ai, and how an ask answered there
// ended.
export const claudeRemoteOn = obj({
  bridge_session_id: s.min(1),
  session_url: s.startsWith('https://claude.ai/'),
})
export const claudeRemoteSays = z.union([
  obj({
    subtype: z.literal('bridge_state'),
    state: s,
    detail: s.nullish(),
    failure_kind: s.nullish(),
  }),
  obj({ subtype: z.literal('session_metadata'), metadata: obj({ model: s.nullish() }) }),
  obj({ subtype: z.literal('session_title_changed'), title: s, renamed_remotely: z.literal(true) }),
])
export const claudeAnswered = obj({
  tool_result_meta: list(obj({ id: s, permission_decision: obj({ decision: s }).nullish() })),
})

// What an npm package says of itself: its package.json, and the registry's copy of it for one version.
export const npmManifest = obj({
  version: s,
  description: s.nullish(),
  bin: z.union([s, z.record(z.string(), s)]).nullish(),
  repository: z.union([s, obj({ url: s.nullish() })]).nullish(),
})
