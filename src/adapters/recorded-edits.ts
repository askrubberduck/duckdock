// Tests' shared fixtures: each agent's recorded edit turn (fixtures/*-edit.jsonl) as its adapter maps it. Real
// sessions: claude and opencode edit a.txt ("three" to "THREE") and write b.txt; codex also deletes c.txt in the same
// call; antigravity's file texts (it reports none) are the ones its run left, its a.txt in git as before.
import { join } from "node:path";
import type { AdapterEvent } from "../protocol.ts";
import { mapAgyEvent, newAgyState } from "./antigravity.ts";
import { mapClaudeMessage } from "./claude.ts";
import { mapCodexNotification } from "./codex.ts";
import { mapOpencodeEvent, newState } from "./opencode.ts";

const lines = async (name: string): Promise<any[]> => (await Bun.file(join(import.meta.dir, "fixtures", name)).text()).trim().split("\n").map((l) => JSON.parse(l));

export async function recordedEdits(): Promise<Record<"claude" | "codex" | "opencode" | "antigravity", AdapterEvent[]>> {
  const cost = { total: 0 }, started = new Set<string>();
  const oc = await lines("opencode-v2-edit.jsonl"), st = newState(oc.find((e) => e.type === "session.execution.started")!.data.sessionID);
  const now: Record<string, string> = { "/tmp/proj/a.txt": "one\ntwo\nTHREE\nfour\nfive\n", "/tmp/proj/b.txt": "hello\nworld\n" };
  const agy = newAgyState((p) => now[p] ?? null, (p) => (p === "/tmp/proj/a.txt" ? "one\ntwo\nthree\nfour\nfive\n" : undefined));
  return {
    claude: (await lines("claude-edit.jsonl")).flatMap((m) => mapClaudeMessage(m, cost)),
    codex: (await lines("codex-edit.jsonl")).flatMap((m) => mapCodexNotification(m.method, m.params, started)),
    opencode: oc.flatMap((e) => mapOpencodeEvent(e, st)),
    antigravity: (await lines("antigravity-edit.jsonl")).flatMap((m) => mapAgyEvent(m, agy)),
  };
}
