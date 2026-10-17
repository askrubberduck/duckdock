import { query, type AccountInfo, type EffortLevel, type ModelInfo as SdkModel, type PermissionResult, type SDKControlGetContextUsageResponse, type SDKControlGetUsageResponse, type SDKMessage, type SDKRateLimitInfo, type SDKUserMessage, type SlashCommand as SdkCommand } from "@anthropic-ai/claude-agent-sdk";
import type { AdapterEvent, AdapterFactory, AdapterImage, BgTask, Hunk, AgentUsage, ApprovalDecision, ListModels, ListUsage, ModelInfo, SlashCommand, UsageWindow } from "../protocol.ts";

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

// Edit/Write's tool_use_result.structuredPatch (real line numbers): whole hunks up to PATCH lines; past that,
// patchCut carries the whole patch's +/- totals. Undefined when not even the first hunk fits.
const PATCH = 400;
function patchOf(r: unknown): { patch: Hunk[]; patchCut?: { add: number; del: number } } | undefined {
  const sp = (r as { structuredPatch?: unknown } | null)?.structuredPatch;
  if (!Array.isArray(sp) || !sp.every((h) => typeof h?.oldStart === "number" && typeof h.newStart === "number" && Array.isArray(h.lines))) return undefined;
  const all = (sp as Hunk[]).map((h) => ({ oldStart: h.oldStart, newStart: h.newStart, lines: h.lines.map(String) }));
  let left = PATCH;
  const patch = all.filter((h) => left >= 0 && (left -= h.lines.length) >= 0);
  if (!patch.length) return undefined;
  if (patch.length === all.length) return { patch };
  const n = (k: string) => all.reduce((s, h) => s + h.lines.filter((l) => l[0] === k).length, 0);
  return { patch, patchCut: { add: n("+"), del: n("-") } };
}

// `cost` is per query(): result.total_cost_usd is that query's running total, so turn cost is the delta.
// ponytail: on resume the first result also counts the transcript's earlier turns; the SDK exposes no baseline.
// cost.model: the main thread's last answering model (subagents may run another). cost.used: what that
// model's last response put in context (its input, cached or not, plus its output), reported with the window
// at the turn's end; a compaction replaces it with the compacted size for the rest of that turn (the runner asks
// the CLI when it omits post_tokens). cost.window: the last result's. cost.bg: background Agent calls (started
// so, or moved there later: cost.tasks maps task ids to calls); their tool_result is a placeholder and the end
// comes as a task_notification, mapped to a second tool_result. cost.runs: every task by id, a task event per change
// once it is in the background; out: the output file the CLI named (outs: by tool call, until its task is known).
type Run = { task: BgTask; tool?: string; bg: boolean; out?: string };
const STATUS = { pending: "running", running: "running", paused: "running", completed: "completed", failed: "failed", killed: "stopped" } as const;
export function mapClaudeMessage(m: SDKMessage, cost: { total: number; model?: string; used?: number; window?: number; compacted?: boolean; bg?: Set<string>; tasks?: Map<string, string>;
  runs?: Map<string, Run>; outs?: Map<string, string> }): AdapterEvent[] {
  const out: AdapterEvent[] = [];
  const parent = m.type === "assistant" || m.type === "user" ? m.parent_tool_use_id ?? undefined : undefined;
  const p = parent && { parent };
  const runs = (cost.runs ??= new Map());
  const emit = (r?: Run) => r?.bg && out.push({ type: "task", task: { ...r.task }, ...(r.out && { outputFile: r.out }) });
  if (m.type === "system" && m.subtype === "compact_boundary") (cost.used = m.compact_metadata.post_tokens), (cost.compacted = true);
  if (m.type === "assistant") {
    if (!m.parent_tool_use_id && m.message.model) cost.model = m.message.model;
    const u = m.message.usage;
    if (!m.parent_tool_use_id && !cost.compacted && u?.input_tokens !== undefined)
      cost.used = u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + u.output_tokens;
    for (const b of m.message.content) {
      if (b.type === "text") out.push({ type: "assistant_text", text: b.text, ...p });
      else if (b.type === "tool_use") out.push({ type: "tool_call", id: b.id, name: b.name, input: b.input, ...p });
    }
  } else if (m.type === "user" && Array.isArray(m.message.content)) {
    // tool_use_result names no call: it is the patch only of a message holding a single result.
    const results = m.message.content.filter((b) => b.type === "tool_result");
    const patch = results.length === 1 ? patchOf(m.tool_use_result) : undefined;
    for (const b of results)
      out.push({ type: "tool_result", id: b.tool_use_id, output: stringify(b.content), isError: b.is_error ?? false, ...p, ...patch });
    // A background Bash's placeholder result names its output file; a background Agent's tool_use_result does.
    const r = results.length === 1 ? (m.tool_use_result as { backgroundTaskId?: unknown; status?: unknown; outputFile?: unknown } | undefined) : undefined;
    const file = r?.status === "async_launched" && typeof r.outputFile === "string" ? r.outputFile
      : r?.backgroundTaskId ? stringify(results[0]!.content).match(/Output is being written to: (.+)/)?.[1]?.trim() : undefined;
    if (file) {
      const tool = results[0]!.tool_use_id;
      (cost.outs ??= new Map()).set(tool, file);
      const run = [...runs.values()].find((x) => x.tool === tool && !x.out);
      if (run) (run.out = file), emit(run);
    }
  } else if (m.type === "system" && m.subtype === "task_started") {
    if (m.tool_use_id) (cost.tasks ??= new Map()).set(m.task_id, m.tool_use_id);
    if (m.is_backgrounded && m.tool_use_id) (cost.bg ??= new Set()).add(m.tool_use_id);
    // Bash and Agent tasks only: other kinds' output paths (mcp_task, workflows) are not the CLI's own files.
    if (m.task_id && !m.ambient && (m.task_type === "local_bash" || m.task_type === "local_agent")) {
      const run: Run = { task: { id: m.task_id, kind: m.task_type === "local_agent" ? "agent" : "bash", description: m.description, status: "running", startedAt: Date.now() },
        bg: !!m.is_backgrounded, ...(m.tool_use_id && { tool: m.tool_use_id }) };
      const file = m.tool_use_id && cost.outs?.get(m.tool_use_id);
      if (file) run.out = file;
      runs.set(m.task_id, run);
      emit(run);
    }
  } else if (m.type === "system" && m.subtype === "task_updated") {
    const id = cost.tasks?.get(m.task_id);
    if (m.patch.is_backgrounded && id) (cost.bg ??= new Set()).add(id);
    const run = runs.get(m.task_id);
    if (run) {
      if (m.patch.is_backgrounded) run.bg = true;
      if (m.patch.description) run.task.description = m.patch.description;
      if (m.patch.status) run.task.status = STATUS[m.patch.status];
      if (run.task.status !== "running") run.task.endedAt ??= m.patch.end_time ?? Date.now();
      emit(run);
    }
  } else if (m.type === "system" && m.subtype === "task_notification") {
    if (m.tool_use_id && cost.bg?.delete(m.tool_use_id)) out.push({ type: "tool_result", id: m.tool_use_id, output: m.summary, isError: m.status !== "completed" });
    const run = runs.get(m.task_id);
    if (run) {
      run.task.status = m.status;
      run.task.endedAt ??= Date.now();
      if (m.output_file) run.out = m.output_file;
      emit(run);
    }
  } else if (m.type === "rate_limit_event") {
    const w = rateLimitWindow(m.rate_limit_info);
    if (w) out.push({ type: "usage", windows: [w] });
  } else if (m.type === "result") {
    if (m.subtype !== "success") out.push({ type: "error", message: `claude: ${m.subtype} ${m.errors.join("; ")}`.trim() });
    const d = m.total_cost_usd - cost.total;
    cost.total = m.total_cost_usd;
    const ws = Object.entries(m.modelUsage ?? {});
    const window = (cost.window = (ws.find(([k]) => k === cost.model) ?? ws[0])?.[1].contextWindow);
    if (cost.used !== undefined && window) out.push({ type: "context", used: cost.used, window });
    cost.compacted = false;
    out.push({ type: "turn_complete", costUsd: d >= 0 ? d : cost.total, ...(cost.model && { model: cost.model }) }); // a drop means the total was reset (/clear)
  }
  return out;
}

// A user message's content: the text alone, or image blocks (base64) then the text.
export function claudeContent(text: string, images?: AdapterImage[]): SDKUserMessage["message"]["content"] {
  if (!images?.length) return text;
  return [...images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.mime, data: i.data } })), ...(text ? [{ type: "text" as const, text }] : [])];
}

const compactAt = (c: SDKControlGetContextUsageResponse) => (c.isAutoCompactEnabled && c.autoCompactThreshold ? { compactAt: c.autoCompactThreshold } : {});

// The "default" row names no model of its own: it marks the first row resolving to the same model.
export function claudeModels(ms: SdkModel[]): ModelInfo[] {
  const def = ms.find((m) => m.value === "default");
  const rows = ms.filter((m) => m !== def);
  const d = def && rows.find((m) => (m.resolvedModel ?? m.value) === (def.resolvedModel ?? def.value));
  return rows.map((m) => ({ id: m.value, name: m.displayName, efforts: m.supportedEffortLevels ?? [], ...(m === d && { isDefault: true }), ...(m.supportsFastMode && { fast: "fast" }) }));
}

// Rows can share a name; /name runs the CLI's own (builtin) one, so that is the one listed.
// Skills and custom commands first: ~80 builtins would fill the popup.
export function claudeCommands(cs: SdkCommand[]): SlashCommand[] {
  const kept = [...cs].sort((a, b) => Number(!!b.builtin) - Number(!!a.builtin)).filter((c, i, all) => all.findIndex((x) => x.name === c.name) === i);
  return [...kept.filter((c) => !c.builtin), ...kept.filter((c) => c.builtin)].map((c) => ({ name: c.name, description: c.description, ...(c.argumentHint && { argumentHint: c.argumentHint }) }));
}

// A query() that never gets a prompt: the CLI answers control requests from its init, no model call.
async function idle<T>(o: Parameters<ListModels>[0], f: (q: ReturnType<typeof query>) => Promise<T>) {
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
    return await f(q);
  } finally {
    q.close();
  }
}
export const listModels: ListModels = (o) => idle(o, async (q) => claudeModels(await q.supportedModels()));

const WINDOWS = { five_hour: "5h", seven_day: "week", seven_day_opus: "week:Opus", seven_day_sonnet: "week:Sonnet" } as const;
// utilization: rate_limit_event's is a 0..1 fraction (the usage answer's is a percentage, see claudeUsage).
export function rateLimitWindow(r: SDKRateLimitInfo): UsageWindow | null {
  const label = WINDOWS[r.rateLimitType as keyof typeof WINDOWS];
  if (!label) return null;
  const u = r.utilization;
  return {
    label,
    usedPercent: u === undefined ? null : Math.round(u * 100),
    resetsAt: r.resetsAt === undefined ? null : r.resetsAt < 1e12 ? r.resetsAt * 1000 : r.resetsAt,
    status: r.status === "allowed" ? "ok" : r.status === "allowed_warning" ? "warning" : "rejected",
  };
}
export function claudeUsage(a: AccountInfo, u: SDKControlGetUsageResponse | null): Omit<AgentUsage, "fetchedAt"> {
  const plan = u?.subscription_type ?? undefined;
  const account = { kind: plan ? "subscription" : a.apiKeySource ? "apiKey" : "other", ...(plan && { plan }), ...(a.email && { email: a.email }) } as const;
  const r = u?.rate_limits;
  if (!r) return { account, windows: [], ...(account.kind === "subscription" && { error: "plan limits unavailable" }) };
  const win = (label: string, w?: { utilization: number | null; resets_at: string | null } | null): UsageWindow[] =>
    w ? [{ label, usedPercent: w.utilization, resetsAt: w.resets_at ? Date.parse(w.resets_at) : null }] : [];
  const windows = [
    ...Object.entries(WINDOWS).flatMap(([k, label]) => win(label, r[k as keyof typeof WINDOWS])),
    ...(r.model_scoped ?? []).flatMap((m) => win(`week:${m.display_name}`, m)),
  ].filter((w, i, all) => all.findIndex((x) => x.label === w.label) === i);
  const x = r.extra_usage;
  // ponytail: amounts taken as the account's currency units; scale by decimal_places if they turn out minor units.
  const credits = x?.is_enabled ? { used: x.used_credits ?? 0, limit: x.monthly_limit, ...(x.currency && { currency: x.currency }), source: "claude extra usage" as const } : undefined;
  return { account, windows, ...(credits && { credits }) };
}
// Usage is experimental in the SDK: a failure there still reports the account.
export const listUsage: ListUsage = (o) =>
  idle({ ...o, untrusted: true }, async (q) => {
    const a = await q.accountInfo();
    const u = await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }).catch(() => null);
    return claudeUsage(a, u);
  });

export const claude: AdapterFactory = async (opts) => {
  const exe = opts.binary ?? Bun.which("claude");
  if (!exe) throw new Error("claude executable not found on PATH");

  const queue: SDKUserMessage["message"]["content"][] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  async function* input(): AsyncGenerator<SDKUserMessage> {
    while (!closed) {
      const content = queue.shift();
      if (content === undefined) await new Promise<void>((r) => (wake = r));
      else yield { type: "user", message: { role: "user", content }, parent_tool_use_id: null };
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
      ...(opts.fast && { settings: { fastMode: true } }),
      settingSources: ["user", "project", "local"],
      perTaskStopAffordance: true, // session.stopTask: an interrupt ends the turn, background tasks keep running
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

  const cost: Parameters<typeof mapClaudeMessage>[1] = { total: 0 };
  (async () => {
    try {
      for await (const m of q) {
        if (m.type === "system" && m.subtype === "init") agentSessionId = m.session_id;
        const unsized = m.type === "result" && cost.compacted && cost.used === undefined;
        for (const e of mapClaudeMessage(m, cost)) {
          // The CLI's own auto-compact threshold: answered from local state ("summary"), no model call.
          if (e.type === "context") void q.getContextUsage({ detail: "summary" }).then((c) => opts.emit({ ...e, ...compactAt(c) }), () => opts.emit(e));
          else opts.emit(e);
        }
        // A compaction without post_tokens: the CLI's own estimate of what's left.
        const window = cost.window;
        if (unsized && window) void q.getContextUsage({ detail: "summary" }).then((c) => opts.emit({ type: "context", used: c.totalTokens, window, ...compactAt(c) }), () => {});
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
    send(text, images) {
      queue.push(claudeContent(text, images));
      push();
    },
    async interrupt() {
      await q.interrupt();
    },
    approve(id, decision) {
      pending.get(id)?.(decision);
      pending.delete(id);
    },
    // A slash command the SDK takes as input; it ends with a compact_boundary and a result.
    compact() {
      queue.push("/compact");
      push();
    },
    // Tracks the CLI's commands_changed pushes.
    async commands() {
      return claudeCommands(await q.supportedCommands());
    },
    async stopTask(id) {
      await q.stopTask(id);
    },
    // null clears the flag layer's effort: back to the model's default.
    async configure(c) {
      await q.setModel(c.model);
      await q.applyFlagSettings({ effortLevel: (c.effort as EffortLevel | undefined) ?? null, fastMode: c.fast ? true : null });
    },
    async stop() {
      closed = true;
      push();
      q.close();
    },
  };
};
