import type { AdapterEvent, AdapterFactory, ApprovalDecision } from "../protocol.ts";
import type { ThreadItem } from "./codex-protocol/v2/ThreadItem.ts";
import type { TurnStartResponse } from "./codex-protocol/v2/TurnStartResponse.ts";
import type { ThreadStartResponse } from "./codex-protocol/v2/ThreadStartResponse.ts";

const CAP = 4000;
const cap = (s: string) => (s.length > CAP ? s.slice(0, CAP) + "…" : s);

export function mapCodexNotification(method: string, params: any): AdapterEvent[] {
  if (method === "turn/completed") {
    const t = params.turn;
    return [
      ...(t.status === "failed" ? [{ type: "error" as const, message: `codex: ${t.error?.message ?? "turn failed"}` }] : []),
      { type: "turn_complete" },
    ];
  }
  if (method !== "item/completed") return [];
  const it: ThreadItem = params.item;
  switch (it.type) {
    case "agentMessage":
      return [{ type: "assistant_text", text: it.text }];
    case "commandExecution":
      return [
        { type: "tool_call", id: it.id, name: "Bash", input: { command: it.command } },
        { type: "tool_result", id: it.id, output: cap(it.aggregatedOutput ?? ""), isError: it.status !== "completed" || (it.exitCode ?? 0) !== 0 },
      ];
    case "fileChange":
      return [
        { type: "tool_call", id: it.id, name: "Edit", input: { changes: it.changes.map((c) => ({ path: c.path, kind: c.kind })) } },
        { type: "tool_result", id: it.id, output: cap(it.changes.map((c) => c.diff).join("\n")), isError: it.status !== "completed" },
      ];
    case "mcpToolCall":
      return [
        { type: "tool_call", id: it.id, name: `${it.server}.${it.tool}`, input: it.arguments },
        { type: "tool_result", id: it.id, output: cap(JSON.stringify(it.error ?? it.result)), isError: it.status !== "completed" },
      ];
  }
  return [];
}

// Server request -> approval_request shape, or null if not an approval we handle.
export function approvalOf(method: string, params: any): { tool: string; input: unknown; legacy: boolean } | null {
  switch (method) {
    case "item/commandExecution/requestApproval":
      return { tool: "Bash", input: { command: params.command, cwd: params.cwd, reason: params.reason }, legacy: false };
    case "item/fileChange/requestApproval":
      return { tool: "Edit", input: { itemId: params.itemId, reason: params.reason }, legacy: false };
    case "execCommandApproval":
      return { tool: "Bash", input: { command: params.command.join(" "), cwd: params.cwd }, legacy: true };
    case "applyPatchApproval":
      return { tool: "Edit", input: { files: Object.keys(params.fileChanges) }, legacy: true };
  }
  return null;
}

export function decisionReply(d: ApprovalDecision, legacy: boolean): unknown {
  if (legacy) return { decision: d === "allow" ? "approved" : d === "always" ? "approved_for_session" : { denied: { rejection: "Denied by user" } } };
  return { decision: d === "allow" ? "accept" : d === "always" ? "acceptForSession" : "decline" };
}

export const codex: AdapterFactory = async (opts) => {
  const p = Bun.spawn([opts.binary ?? "codex", "app-server", "--listen", "stdio://"], {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  const write = (m: unknown) => {
    p.stdin.write(JSON.stringify(m) + "\n");
    p.stdin.flush();
  };
  let nextId = 0;
  const calls = new Map<number, { ok: (r: any) => void; fail: (e: Error) => void }>();
  const call = <T = any>(method: string, params: unknown) =>
    new Promise<T>((ok, fail) => {
      const id = ++nextId;
      calls.set(id, { ok, fail });
      write({ id, method, params });
    });

  let stopped = false;
  let threadId = "";
  let turn: Promise<string> | null = null; // resolves to the active turn id
  const pending = new Map<string, (d: ApprovalDecision) => void>();

  async function onRequest(id: number | string, method: string, params: any) {
    const a = approvalOf(method, params);
    if (!a) return write({ id, error: { code: -32601, message: `duckdock: unsupported request ${method}` } });
    let d: ApprovalDecision = "allow";
    if (opts.permission === "ask") {
      const key = String(id);
      const decision = new Promise<ApprovalDecision>((r) => pending.set(key, r));
      opts.emit({ type: "approval_request", id: key, tool: a.tool, input: a.input });
      d = await decision;
    }
    write({ id, result: decisionReply(d, a.legacy) });
  }

  function onNotification(method: string, params: any) {
    if (method === "turn/completed") turn = null;
    for (const e of mapCodexNotification(method, params)) opts.emit(e);
  }

  (async () => {
    let buf = "";
    const dec = new TextDecoder();
    for await (const chunk of p.stdout) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const m = JSON.parse(line);
        if (m.method && m.id !== undefined) onRequest(m.id, m.method, m.params).catch((e) => opts.emit({ type: "error", message: `codex: ${e.message}` }));
        else if (m.method) onNotification(m.method, m.params);
        else {
          const c = calls.get(m.id);
          calls.delete(m.id);
          if (m.error) c?.fail(new Error(m.error.message));
          else c?.ok(m.result);
        }
      }
    }
  })().finally(() => {
    for (const c of calls.values()) c.fail(new Error("codex app-server exited"));
    if (!stopped) opts.emit({ type: "exit", message: "codex app-server exited" });
  });

  try {
    await call("initialize", { clientInfo: { name: "duckdock", title: null, version: "0" }, capabilities: null });
    write({ method: "initialized" });
    // Both take these; config keys are codex's config.toml names.
    const settings = {
      model: opts.model ?? null,
      developerInstructions: opts.instructions ?? null,
      config: opts.effort ? { model_reasoning_effort: opts.effort } : null,
    };
    const r = opts.resume
      ? await call<ThreadStartResponse>("thread/resume", { threadId: opts.resume, ...settings })
      : await call<ThreadStartResponse>("thread/start", {
          ...settings,
          cwd: opts.cwd,
          approvalPolicy: opts.permission === "bypass" ? "never" : "untrusted",
          sandbox: opts.permission === "bypass" ? "danger-full-access" : "workspace-write",
        });
    threadId = r.thread.id;
  } catch (e) {
    stopped = true;
    p.kill();
    throw e;
  }

  const input = (text: string) => [{ type: "text", text, text_elements: [] }];
  const fail = (e: Error) => opts.emit({ type: "error", message: `codex: ${e.message}` });

  const adapter = {
    get agentSessionId() {
      return threadId;
    },
    send(text: string) {
      if (!turn) {
        // codex has no pre-tool hook without approvals, so the start checkpoint precedes the whole turn.
        turn = opts
          .beforeTool()
          .then(() => call<TurnStartResponse>("turn/start", { threadId, input: input(text) }))
          .then((r) => r.turn.id);
        turn.catch((e) => {
          turn = null;
          fail(e);
          opts.emit({ type: "turn_complete" }); // no turn/completed will follow
        });
        return;
      }
      turn
        .then((expectedTurnId) => call("turn/steer", { threadId, input: input(text), expectedTurnId }))
        // Turn finished between our check and the steer: start a new one.
        .catch((e) => (turn ? fail(e) : adapter.send(text)));
    },
    async interrupt() {
      if (turn) await call("turn/interrupt", { threadId, turnId: await turn });
    },
    approve(id: string, decision: ApprovalDecision) {
      pending.get(id)?.(decision);
      pending.delete(id);
    },
    async stop() {
      stopped = true;
      p.kill();
      await p.exited;
    },
  };
  return adapter;
};
