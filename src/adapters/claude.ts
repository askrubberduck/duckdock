import { query, type EffortLevel, type ModelInfo as SdkModel, type PermissionResult, type SDKMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AdapterEvent, AdapterFactory, ApprovalDecision, ListModels, ModelInfo } from "../protocol.ts";

const CAP = 4000;

function stringify(content: unknown): string {
  const s =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((b) => (b?.type === "text" ? b.text : JSON.stringify(b))).join("\n")
        : JSON.stringify(content ?? "");
  return s.length > CAP ? s.slice(0, CAP) + "…" : s;
}

// `cost` is per query(): result.total_cost_usd is that query's running total, so turn cost is the delta.
// ponytail: on resume the first result also counts the transcript's earlier turns; the SDK exposes no baseline.
// cost.model: the main thread's last answering model (subagents may run another).
export function mapClaudeMessage(m: SDKMessage, cost: { total: number; model?: string }): AdapterEvent[] {
  const out: AdapterEvent[] = [];
  if (m.type === "assistant") {
    if (!m.parent_tool_use_id && m.message.model) cost.model = m.message.model;
    for (const b of m.message.content) {
      if (b.type === "text") out.push({ type: "assistant_text", text: b.text });
      else if (b.type === "tool_use") out.push({ type: "tool_call", id: b.id, name: b.name, input: b.input });
    }
  } else if (m.type === "user" && Array.isArray(m.message.content)) {
    for (const b of m.message.content) {
      if (b.type === "tool_result")
        out.push({ type: "tool_result", id: b.tool_use_id, output: stringify(b.content), isError: b.is_error ?? false });
    }
  } else if (m.type === "result") {
    if (m.subtype !== "success") out.push({ type: "error", message: `claude: ${m.subtype} ${m.errors.join("; ")}`.trim() });
    const d = m.total_cost_usd - cost.total;
    cost.total = m.total_cost_usd;
    out.push({ type: "turn_complete", costUsd: d >= 0 ? d : cost.total, ...(cost.model && { model: cost.model }) }); // a drop means the total was reset (/clear)
  }
  return out;
}

// The "default" row names no model of its own: it marks the first row resolving to the same model.
export function claudeModels(ms: SdkModel[]): ModelInfo[] {
  const def = ms.find((m) => m.value === "default");
  const rows = ms.filter((m) => m !== def);
  const d = def && rows.find((m) => (m.resolvedModel ?? m.value) === (def.resolvedModel ?? def.value));
  return rows.map((m) => ({ id: m.value, name: m.displayName, efforts: m.supportedEffortLevels ?? [], ...(m === d && { isDefault: true }) }));
}

// The CLI answers supportedModels from its init, before any prompt: no model call.
export const listModels: ListModels = async (o) => {
  const exe = o.binary ?? Bun.which("claude");
  if (!exe) throw new Error("claude executable not found on PATH");
  const abortController = new AbortController();
  o.signal?.addEventListener("abort", () => abortController.abort());
  const q = query({
    prompt: (async function* () {
      await new Promise(() => {});
    })(),
    options: { pathToClaudeCodeExecutable: exe, cwd: o.cwd, env: { ...process.env, ...o.env }, settingSources: o.untrusted ? ["user"] : ["user", "project", "local"], abortController },
  });
  try {
    return claudeModels(await q.supportedModels());
  } finally {
    q.close();
  }
};

export const claude: AdapterFactory = async (opts) => {
  const exe = opts.binary ?? Bun.which("claude");
  if (!exe) throw new Error("claude executable not found on PATH");

  const queue: string[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  async function* input(): AsyncGenerator<SDKUserMessage> {
    while (!closed) {
      const text = queue.shift();
      if (text === undefined) await new Promise<void>((r) => (wake = r));
      else yield { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null };
    }
  }
  const push = () => {
    wake?.();
    wake = null;
  };

  const pending = new Map<string, (d: ApprovalDecision) => void>();
  let agentSessionId: string | null = opts.resume ?? null;

  const q = query({
    prompt: input(),
    options: {
      pathToClaudeCodeExecutable: exe,
      cwd: opts.cwd,
      resume: opts.resume,
      env: { ...process.env, ...opts.env }, // replaces the child's env, so spread ours first
      model: opts.model,
      effort: opts.effort as EffortLevel | undefined, // validated by the CLI
      settingSources: ["user", "project", "local"],
      systemPrompt: { type: "preset", preset: "claude_code", append: opts.instructions },
      ...(opts.permission === "bypass"
        ? { permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true }
        : {
            permissionMode: "default",
            canUseTool: async (tool, toolInput, { suggestions, toolUseID }): Promise<PermissionResult> => {
              const id = toolUseID ?? crypto.randomUUID();
              const decision = new Promise<ApprovalDecision>((r) => pending.set(id, r));
              opts.emit({ type: "approval_request", id, tool, input: toolInput });
              const d = await decision;
              if (d === "deny") return { behavior: "deny", message: "Denied by user" };
              return { behavior: "allow", updatedInput: toolInput, ...(d === "always" && suggestions ? { updatedPermissions: suggestions } : {}) };
            },
          }),
      hooks: {
        PreToolUse: [
          {
            hooks: [
              async () => {
                await opts.beforeTool();
                return { continue: true };
              },
            ],
          },
        ],
      },
    },
  });

  const cost = { total: 0 };
  (async () => {
    try {
      for await (const m of q) {
        if (m.type === "system" && m.subtype === "init") agentSessionId = m.session_id;
        for (const e of mapClaudeMessage(m, cost)) opts.emit(e);
      }
      if (!closed) opts.emit({ type: "exit", message: "claude exited" });
    } catch (err) {
      if (!closed) opts.emit({ type: "exit", message: `claude: ${(err as Error).message}` });
    }
  })();

  return {
    get agentSessionId() {
      return agentSessionId;
    },
    send(text) {
      queue.push(text);
      push();
    },
    async interrupt() {
      await q.interrupt();
    },
    approve(id, decision) {
      pending.get(id)?.(decision);
      pending.delete(id);
    },
    // null clears the flag layer's effort: back to the model's default.
    async configure(c) {
      await q.setModel(c.model);
      await q.applyFlagSettings({ effortLevel: (c.effort as EffortLevel | undefined) ?? null });
    },
    async stop() {
      closed = true;
      push();
      q.close();
    },
  };
};
