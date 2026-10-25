import { Database } from "bun:sqlite";
import { createReadStream } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { AdapterEvent, AgentEvent, AgentKind } from "../protocol.ts";
import { mapClaudeMessage } from "./claude.ts";
import { toolText } from "./opencode.ts";

// Transcripts can be large; stream lines until one yields a cwd.
async function scan(file: string, pick: (j: any) => unknown): Promise<string | null> {
  const rl = createInterface({ input: createReadStream(file) });
  try {
    for await (const line of rl) {
      try {
        const cwd = pick(JSON.parse(line));
        if (typeof cwd === "string") return cwd;
      } catch {}
    }
  } finally {
    rl.close();
  }
  return null;
}

// file: the transcript (claude, codex) or opencode's db, which readHistory reads.
export async function findAgentSession(agent: AgentKind, id: string, home = os.homedir()): Promise<{ cwd: string; file: string } | null> {
  if (!/^[\w-]+$/.test(id)) return null; // id goes into a glob
  if (agent === "opencode") {
    const file = join((home === os.homedir() && process.env.XDG_DATA_HOME) || join(home, ".local/share"), "opencode/opencode.db");
    try {
      const db = new Database(file, { readonly: true });
      try {
        // v2 keeps its sessions in session_v2; a v1 db (or v1's rows, which v2 leaves in place) has session.
        for (const table of ["session_v2", "session"]) {
          try {
            const r = db.query<{ directory: string }, [string]>(`select directory from ${table} where id = ?`).get(id);
            if (r) return { cwd: r.directory, file };
          } catch {} // no such table
        }
        return null;
      } finally {
        db.close();
      }
    } catch {
      return null; // no db, or its schema changed
    }
  }
  const [root, pattern, pick] =
    agent === "claude"
      ? [join(home, ".claude/projects"), `*/${id}.jsonl`, (j: any) => j.cwd]
      : [join(home, ".codex/sessions"), `**/rollout-*-${id}.jsonl`, (j: any) => (j.type === "session_meta" ? j.payload?.cwd : undefined)];
  try {
    for await (const f of new Bun.Glob(pattern).scan({ cwd: root, absolute: true })) {
      const cwd = await scan(f, pick);
      if (cwd) return { cwd, file: f };
    }
  } catch {} // root missing
  return null;
}

// What an imported chat keeps: the newest this many events, from a turn's start. ponytail: a count, not bytes (each
// event is capped as it is stored, as live ones are, which no count bounds).
export const IMPORT_EVENTS = 5000;

type Step = Extract<AgentEvent, { type: "user" | "assistant_text" | "thinking" | "tool_call" | "tool_result" }> | { type: "model"; model: string };
const isStep = (e: AdapterEvent): e is Extract<AdapterEvent, Step> => ["assistant_text", "thinking", "tool_call", "tool_result"].includes(e.type);

// claude's jsonl: SDK messages with meta lines between. Subagent (sidechain), meta and compaction-summary lines are
// skipped; a user line's text is the message, its tool_result blocks go through the live mapping.
function claudeLine(j: any, cost: Parameters<typeof mapClaudeMessage>[1]): Step[] {
  if ((j.type !== "user" && j.type !== "assistant") || j.isSidechain || j.isMeta || j.isCompactSummary || !j.message) return [];
  const c = j.message.content;
  const said: string = j.type !== "user" ? "" : typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join("\n") : "";
  const cmd = /<command-name>(.*?)<\/command-name>/.exec(said)?.[1]; // a slash command, as typed
  const text = cmd ? `${cmd} ${/<command-args>([\s\S]*?)<\/command-args>/.exec(said)?.[1] ?? ""}`.trim() : /^(<local-command-|\[Request interrupted)/.test(said) ? "" : said;
  const model = j.type === "assistant" && typeof j.message.model === "string" && !j.message.model.startsWith("<") ? j.message.model : undefined; // not "<synthetic>"
  return [
    ...(text ? [{ type: "user" as const, text }] : []),
    ...mapClaudeMessage({ ...j, parent_tool_use_id: null, tool_use_result: j.toolUseResult }, cost).filter(isStep),
    ...(model ? [{ type: "model" as const, model }] : []),
  ];
}

// A command tool's command line ("bash -lc x" as x), else undefined.
function commandOf(a: any): string | undefined {
  const c = a?.command ?? a?.cmd;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.length === 3 && /(^|\/)(ba|z)?sh$/.test(c[0]) && c[1] === "-lc" ? c[2] : c.join(" ");
}
function outputOf(o: any): { output: string; isError: boolean } {
  let output = typeof o === "string" ? o : Array.isArray(o) ? o.map((x) => x?.text ?? "").join("\n") : typeof o?.content === "string" ? o.content : JSON.stringify(o ?? "");
  let code: unknown;
  try {
    const j = JSON.parse(output);
    if (typeof j?.output === "string") (output = j.output), (code = j.metadata?.exit_code);
  } catch {}
  code ??= /^(?:Exit code: |Process exited with code )(\d+)$/m.exec(output.split("\nOutput:\n")[0]!)?.[1];
  return { output, isError: o?.success === false || (code !== undefined && Number(code) !== 0) };
}
// codex's rollout: user messages from event_msg (response_item's user messages carry injected context too), the
// rest from response_item. Tools keep codex's names; shell commands show as Bash, as live.
function codexLine(j: any): Step[] {
  const p = j.payload;
  if (j.type === "event_msg") return p?.type === "user_message" && p.message ? [{ type: "user", text: p.message }] : [];
  if (j.type === "turn_context") return typeof p?.model === "string" ? [{ type: "model", model: p.model }] : [];
  if (j.type !== "response_item") return [];
  const texts = (xs: any) => (Array.isArray(xs) ? xs.map((x) => x?.text ?? "").filter(Boolean).join("\n\n").trim() : "");
  switch (p?.type) {
    case "message": {
      const text = p.role === "assistant" && texts(p.content);
      return text ? [{ type: "assistant_text", text }] : [];
    }
    case "reasoning": {
      const text = texts(p.summary) || texts(p.content);
      return text ? [{ type: "thinking", text }] : [];
    }
    case "function_call": {
      let input: unknown = p.arguments;
      try {
        input = JSON.parse(p.arguments);
      } catch {}
      const command = commandOf(input);
      return [{ type: "tool_call", id: p.call_id, name: command === undefined ? p.name : "Bash", input: command === undefined ? input : { command } }];
    }
    case "local_shell_call":
      return [{ type: "tool_call", id: p.call_id ?? p.id, name: "Bash", input: { command: commandOf(p.action) ?? "" } }];
    case "custom_tool_call":
      return [{ type: "tool_call", id: p.call_id, name: p.name, input: p.input }];
    case "function_call_output":
    case "custom_tool_call_output":
      return [{ type: "tool_result", id: p.call_id, ...outputOf(p.output) }];
  }
  return [];
}

async function jsonlSteps(file: string, line: (j: any) => Step[]) {
  const steps: Step[] = [];
  let bad = 0;
  const input = createReadStream(file);
  const rl = createInterface({ input });
  const failed = new Promise<never>((_, no) => input.once("error", no)); // a file gone or unreadable: readHistory throws
  try {
    await Promise.race([failed, (async () => {
      for await (const l of rl) {
        if (!l.trim()) continue;
        try {
          steps.push(...line(JSON.parse(l)));
        } catch {
          bad++;
        }
      }
    })()]);
  } finally {
    rl.close();
  }
  return { steps, bad };
}

// opencode v2's session_message rows (data: the message less type and id). Shell runs, synthetic and system messages
// are skipped; a v1 session has no rows here.
function opencodeSteps(file: string, id: string) {
  const db = new Database(file, { readonly: true });
  try {
    const steps: Step[] = [];
    let bad = 0;
    for (const r of db.query<{ type: string; data: string }, [string]>("select type, data from session_message where session_id = ? order by seq").all(id)) {
      try {
        const d = JSON.parse(r.data);
        if (r.type === "user" && d.text) steps.push({ type: "user", text: d.text });
        if (r.type !== "assistant") continue;
        if (d.model?.providerID) steps.push({ type: "model", model: `${d.model.providerID}/${d.model.id}` });
        for (const c of d.content ?? []) {
          if (c.type === "text" && c.text) steps.push({ type: "assistant_text", text: c.text });
          else if (c.type === "reasoning" && c.text) steps.push({ type: "thinking", text: c.text });
          else if (c.type === "tool") {
            const s = c.state ?? {};
            steps.push({ type: "tool_call", id: c.id, name: c.name, input: s.input });
            // As the live mapping's ends: a shell's exit status, codemode's metadata.error.
            if (s.status === "completed" || s.status === "error")
              steps.push({ type: "tool_result", id: c.id, output: toolText(s.content) || s.error?.message || "", isError: s.status === "error" || (s.metadata?.exit ?? 0) !== 0 || s.metadata?.error === true });
          }
        }
      } catch {
        bad++;
      }
    }
    return { steps, bad };
  } finally {
    db.close();
  }
}

// The agent's own transcript as a chat's events, laid out as a send's: each user message, then a turn that ends
// before the next one. Lines that do not parse are skipped; throws when none could be read.
export async function readHistory(agent: AgentKind, id: string, file: string): Promise<AgentEvent[]> {
  const cost = { total: 0, inTurn: true }; // inTurn: no turn_started; turns are made below
  const { steps, bad } = agent === "opencode" ? opencodeSteps(file, id) : await jsonlSteps(file, agent === "claude" ? (j) => claudeLine(j, cost) : codexLine);
  if (!steps.length && bad) throw new Error(`no message in ${file} could be read`);
  const out: AgentEvent[] = [];
  let turn = 0, open = false, model: string | undefined;
  const close = () => open && out.push({ type: "turn_end", turn, ...(model && { model }) });
  for (const s of steps) {
    if (s.type === "model") {
      model = s.model;
      continue;
    }
    if (s.type === "user") close(), (open = false), out.push(s);
    if (!open) out.push({ type: "turn_start", turn: ++turn }), (open = true);
    if (s.type !== "user") out.push(s);
  }
  close();
  const kept = out.slice(-IMPORT_EVENTS);
  const at = kept.findIndex((e) => e.type === "turn_start");
  const from = at > 0 && kept[at - 1]!.type === "user" ? at - 1 : Math.max(at, 0);
  const first = at < 0 ? 0 : (kept[at] as { turn: number }).turn - 1;
  // Renumbered from 1: the next live turn is the count of turn_starts plus one.
  return kept.slice(from).map((e) => (e.type === "turn_start" || e.type === "turn_end" ? { ...e, turn: e.turn - first } : e));
}
