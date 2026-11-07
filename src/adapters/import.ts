import {
  getSessionInfo,
  getSessionMessages,
  listSessions,
  renameSession,
  type SDKMessage,
  type SessionMessage,
} from "@anthropic-ai/claude-agent-sdk";
import os from "node:os";
import type { AdapterEvent, AgentEvent, AgentKind } from "../protocol.ts";
import { mapClaudeMessage } from "./claude.ts";
import { appServer, mapCodexNotification } from "./codex.ts";
import {
  claudeLine,
  codexResult as CX,
  OC_PARTS,
  oc as OC,
  type CodexThread,
  type OcMessage,
} from "../external-schema.ts";
import { parse } from "../settings-schema.ts";
import { listening, serve, toolText } from "./opencode.ts";
import { todosOf } from "./todos.ts";

// What an imported chat keeps: the newest this many events, from a turn's start. ponytail: a count, not bytes (each
// event is capped as it is stored, as live ones are, which no count bounds).
export const IMPORT_EVENTS = 5000;

type Step =
  | Extract<AgentEvent, { type: "user" | "assistant_text" | "thinking" | "tool_call" | "tool_result" | "todos" }>
  | { type: "model"; model: string };
const isStep = (e: AdapterEvent): e is Extract<AdapterEvent, Step> =>
  ["assistant_text", "thinking", "tool_call", "tool_result", "todos"].includes(e.type);
type Found = { cwd: string; title?: string; steps: () => Promise<Step[]>; close?: () => void };

// The SDK's own reader, under hostd's claude config dir (CLAUDE_CONFIG_DIR, else ~/.claude): the conversation chain
// only, so a rewound branch drops out, without subagent messages. customTitle: a /rename's, else the ai title; summary
// falls back to the prompts. ponytail: no tool_use_result in it, so an Edit's result comes without its patch.
async function claudeSession(id: string): Promise<Found | null> {
  const info = await getSessionInfo(id);
  if (!info?.cwd) return null;
  const cost = { total: 0, inTurn: true }; // inTurn: no turn_started; turns are made below
  return {
    cwd: info.cwd,
    title: info.customTitle ?? info.summary,
    steps: async () => (await getSessionMessages(id)).flatMap((m) => claudeSteps(m, cost)),
  };
}
// A user message's text is the message (a slash command as typed); its tool_result blocks and the assistant's go
// through the live mapping. Meta and compaction-summary messages are skipped.
function claudeSteps(m: SessionMessage, cost: Parameters<typeof mapClaudeMessage>[1]): Step[] {
  const msg = m.message as { content?: unknown; model?: unknown } | null;
  if ((m.type !== "user" && m.type !== "assistant") || (m as { is_meta?: boolean }).is_meta || !msg) return [];
  const c = msg.content;
  const said: string =
    m.type !== "user"
      ? ""
      : typeof c === "string"
        ? c
        : Array.isArray(c)
          ? c
              .filter((b) => b?.type === "text")
              .map((b) => b.text)
              .join("\n")
          : "";
  const cmd = /<command-name>(.*?)<\/command-name>/.exec(said)?.[1];
  const text = cmd
    ? `${cmd} ${/<command-args>([\s\S]*?)<\/command-args>/.exec(said)?.[1] ?? ""}`.trim()
    : /^(<local-command-|\[Request interrupted)/.test(said)
      ? ""
      : said;
  const model =
    m.type === "assistant" && typeof msg.model === "string" && !msg.model.startsWith("<") ? msg.model : undefined; // not "<synthetic>"
  return [
    ...(text ? [{ type: "user" as const, text }] : []),
    ...mapClaudeMessage({ ...m, parent_tool_use_id: null } as unknown as SDKMessage, cost).filter(isStep),
    ...(model ? [{ type: "model" as const, model }] : []),
  ];
}

// A claude subagent's transcript (an agent task's output file, JSONL) as a short chat: its prompts, replies and a line
// per tool call. Attachments (hooks), meta and system lines are left out, as is a line the read's tail cut.
export function agentChat(jsonl: string): string {
  const cost = { total: 0, inTurn: true },
    out: string[] = [];
  for (const line of jsonl.split("\n")) {
    let m;
    try {
      m = parse(claudeLine, JSON.parse(line), "claude line");
    } catch {
      continue;
    } // parse: the whole line, as written
    for (const s of claudeSteps({ ...m, is_meta: m.isMeta } as unknown as SessionMessage, cost)) {
      // the SDK's reader takes these lines too
      if (s.type === "user") out.push(`> ${s.text.trim()}`);
      else if (s.type === "assistant_text" && s.text.trim()) out.push(s.text.trim());
      else if (s.type === "tool_call") {
        const o = (s.input ?? {}) as Record<string, unknown>,
          v = [o.command, o.file_path, o.path, o.pattern, o.url, o.description].find((x) => typeof x === "string");
        out.push(`[${s.name}] ${(v as string | undefined)?.split("\n")[0] ?? ""}`.trimEnd());
      }
    }
  }
  return out.join("\n");
}

// codex's app-server, as the adapter runs it: thread/read finds the thread (an error: none), its turns hold the items
// the live mapping takes. ponytail: the thread's current model stands for every turn's.
async function codexSession(id: string, o: { binary?: string; env?: Record<string, string> }): Promise<Found | null> {
  const { p, call } = await appServer({ ...o, cwd: os.homedir() });
  const read = (includeTurns: boolean) =>
    call("thread/read", { threadId: id, includeTurns }).then((r) => parse(CX.read, r, "codex thread/read").thread);
  const t = await read(false).catch(() => null);
  if (!t) return (p.kill(), null);
  return { cwd: t.cwd, title: t.name ?? undefined, steps: () => read(true).then(codexSteps), close: () => p.kill() };
}
function codexSteps(t: CodexThread): Step[] {
  const steps: Step[] = t.model ? [{ type: "model", model: t.model }] : [];
  for (const it of t.turns.flatMap((x) => x.items)) {
    if (it.type !== "userMessage") steps.push(...mapCodexNotification("item/completed", { item: it }).filter(isStep));
    else {
      const text = parse(CX.userMessage, it, "codex userMessage")
        .content.map((c) => (c.type === "text" ? c.text : ""))
        .filter(Boolean)
        .join("\n");
      if (text) steps.push({ type: "user", text });
    }
  }
  return steps;
}

// opencode's serve, as the adapter runs it: the session (404: none) and its messages, oldest first, a page at a time.
// Shell runs, synthetic and system messages are skipped.
const PAGE = 200; // the most the endpoint gives at once
async function opencodeSession(
  id: string,
  o: { binary?: string; env?: Record<string, string> },
): Promise<Found | null> {
  const s = await serve({ ...o, cwd: os.homedir(), untrusted: true });
  const path = `/api/session/${encodeURIComponent(id)}`;
  let info;
  try {
    s.url = await listening(s.p.stdout);
    info = await s.api("GET", path).then(
      (j) => parse(OC.session, j, "opencode session"),
      (e: Error) => (/: 40[04] /.test(e.message) ? null : Promise.reject(e)),
    );
  } catch (e) {
    return s.failed(e);
  }
  const cwd = info?.data?.location?.directory;
  if (!cwd) return (s.p.kill(), null);
  const steps = async () => {
    const all: OcMessage[] = [];
    for (let cursor = ""; ;) {
      const r = parse(
        OC.messages,
        await s.api(
          "GET",
          `${path}/message?limit=${PAGE}&${cursor ? `cursor=${encodeURIComponent(cursor)}` : "order=asc"}`,
        ),
        "opencode messages",
      );
      all.push(...r.data);
      if (r.data.length < PAGE || !r.cursor?.next) return all.flatMap(opencodeSteps);
      cursor = r.cursor.next;
    }
  };
  return { cwd, title: info?.data?.title || undefined, steps, close: () => s.p.kill() };
}
function opencodeSteps(d: OcMessage): Step[] {
  if (d.type === "user") return d.text ? [{ type: "user", text: d.text }] : [];
  if (d.type !== "assistant") return [];
  const steps: Step[] = d.model?.providerID ? [{ type: "model", model: `${d.model.providerID}/${d.model.id}` }] : [];
  for (const part of d.content ?? []) {
    if (!OC_PARTS.has(part.type)) continue;
    const c = parse(OC.part, part, "opencode part");
    if (c.type === "text" && c.text) steps.push({ type: "assistant_text", text: c.text });
    else if (c.type === "reasoning" && c.text) steps.push({ type: "thinking", text: c.text });
    else if (c.type === "tool") {
      const st = c.state ?? {};
      steps.push({ type: "tool_call", id: c.id, name: c.name, input: st.input });
      // As the live mapping's ends: a shell's exit status, codemode's metadata.error.
      if (st.status === "completed" || st.status === "error")
        steps.push({
          type: "tool_result",
          id: c.id,
          output: toolText(st.content) || st.error?.message || "",
          isError: st.status === "error" || (st.metadata?.exit ?? 0) !== 0 || st.metadata?.error === true,
        });
      if (c.name === "todowrite" && st.status === "completed" && !st.metadata?.error)
        steps.push(...(todosOf(st.input?.todos) as Step[])); // as the live mapping: once it applied
    }
  }
  return steps;
}

// The agent's own session through its own API: its cwd, its name for it, and (history) its conversation as a chat's
// events, laid out as a send's: each user message, then a turn that ends before the next one. null: the agent has no
// such session; an unreadable history is an Error in events. o: the agent's binary and env from the host layers.
export async function agentSession(
  agent: AgentKind,
  id: string,
  o: { binary?: string; env?: Record<string, string> },
  history = true,
) {
  if (agent === "antigravity") throw new Error("antigravity conversations cannot be read"); // agy has no API for them
  const found = await (agent === "claude"
    ? claudeSession(id)
    : agent === "codex"
      ? codexSession(id, o)
      : opencodeSession(id, o));
  if (!found) return null;
  try {
    const steps = history ? await found.steps().catch((e: Error) => e) : [];
    const events =
      steps instanceof Error
        ? steps
        : steps.length || !history
          ? layout(steps)
          : new Error("no message in it could be read");
    return { cwd: found.cwd, title: found.title, events };
  } finally {
    found.close?.();
  }
}

// The agent's stored sessions whose cwd is dir, newest first (at: ms): claude's from its transcripts (its worktrees'
// not), codex's interactive and app-server threads (not sub-agents'). Others have none to list.
export async function agentSessions(
  agent: AgentKind,
  dir: string,
  o: { binary?: string; env?: Record<string, string> },
  limit = 100,
) {
  if (agent === "claude")
    return (await listSessions({ dir, includeWorktrees: false, limit })).map((x) => ({
      id: x.sessionId,
      title: x.customTitle ?? x.summary,
      at: x.lastModified,
    }));
  if (agent !== "codex") return [];
  const { p, call } = await appServer({ ...o, cwd: os.homedir() }); // not dir: its project config stays unread
  try {
    const r = parse(
      CX.list,
      await call("thread/list", { cwd: dir, limit, sourceKinds: ["cli", "vscode", "exec", "appServer"] }),
      "codex thread/list",
    );
    return r.data.map((t) => ({ id: t.id, title: t.name || t.preview, at: t.updatedAt * 1000 }));
  } finally {
    p.kill();
  }
}

// Names the agent's stored session as agentSession reads it: claude's transcript (a custom-title entry, as /rename
// writes), codex's thread/name/set and opencode's session update through a short-lived server.
export async function renameAgentSession(
  agent: AgentKind,
  id: string,
  title: string,
  o: { binary?: string; env?: Record<string, string> },
) {
  if (agent === "claude") return renameSession(id, title);
  if (agent === "antigravity") return; // no way to name an agy conversation
  if (agent === "codex") {
    const { p, call } = await appServer({ ...o, cwd: os.homedir() });
    try {
      await call("thread/name/set", { threadId: id, name: title });
    } finally {
      p.kill();
    }
    return;
  }
  const s = await serve({ ...o, cwd: os.homedir(), untrusted: true });
  try {
    s.url = await listening(s.p.stdout);
    await s.api("PATCH", `/api/session/${encodeURIComponent(id)}`, { title });
  } catch (e) {
    return s.failed(e);
  }
  s.p.kill();
}

export function layout(steps: Step[]): AgentEvent[] {
  const out: AgentEvent[] = [];
  let turn = 0,
    open = false,
    model: string | undefined;
  const close = () => open && out.push({ type: "turn_end", turn, ...(model && { model }) });
  for (const s of steps) {
    if (s.type === "model") {
      model = s.model;
      continue;
    }
    if (s.type === "user") (close(), (open = false), out.push(s));
    if (!open) (out.push({ type: "turn_start", turn: ++turn }), (open = true));
    if (s.type !== "user") out.push(s);
  }
  close();
  const kept = out.slice(-IMPORT_EVENTS);
  const at = kept.findIndex((e) => e.type === "turn_start");
  const from = at > 0 && kept[at - 1]!.type === "user" ? at - 1 : Math.max(at, 0);
  const first = at < 0 ? 0 : (kept[at] as { turn: number }).turn - 1;
  // The latest task list, if cut off, leads what is kept: the chat's list stays the agent's.
  const list = out.findLast((e) => e.type === "todos" || e.type === "cleared"),
    rest = kept.slice(from);
  const lead = list?.type === "todos" && !rest.includes(list) ? [list] : [];
  // Renumbered from 1: the next live turn is the count of turn_starts plus one.
  return [
    ...lead,
    ...rest.map((e) => (e.type === "turn_start" || e.type === "turn_end" ? { ...e, turn: e.turn - first } : e)),
  ];
}
