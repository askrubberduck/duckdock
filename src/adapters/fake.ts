// Scripted adapter for hostd tests: each send is one turn that appends the text to fake.txt.
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import type { Adapter, AdapterFactory, ApprovalDecision } from "../protocol.ts";

export const fake: AdapterFactory = async ({ cwd, permission, resume, emit, beforeTool }) => {
  let n = 0;
  let queue = Promise.resolve();
  const pending = new Map<string, (d: ApprovalDecision) => void>();

  async function turn(text: string) {
    const id = `t${++n}`;
    if (text === "!exit") return emit({ type: "exit", message: "fake died" });
    if (text === "!error") emit({ type: "error", message: "fake hiccup" });
    emit({ type: "assistant_text", text: `echo: ${text}` });
    const input = { file: "fake.txt", text };
    emit({ type: "tool_call", id, name: "write", input });
    if (permission === "ask") {
      const decision = new Promise<ApprovalDecision>((r) => pending.set(id, r));
      emit({ type: "approval_request", id, tool: "write", input });
      if ((await decision) === "deny") {
        emit({ type: "tool_result", id, output: "denied", isError: true });
        return emit({ type: "turn_complete" });
      }
    }
    await beforeTool();
    await appendFile(join(cwd, "fake.txt"), `${text}\n`);
    emit({ type: "tool_result", id, output: "ok", isError: false });
    emit({ type: "turn_complete", costUsd: 0.01 });
  }

  const adapter: Adapter = {
    agentSessionId: resume ?? `fake-${crypto.randomUUID()}`,
    send(text) {
      queue = queue.then(() => turn(text)).catch((e) => emit({ type: "error", message: String(e) }));
    },
    async interrupt() {
      for (const r of pending.values()) r("deny");
      pending.clear();
    },
    approve(id, decision) {
      pending.get(id)?.(decision);
      pending.delete(id);
    },
    async stop() {
      await adapter.interrupt();
    },
  };
  return adapter;
};
