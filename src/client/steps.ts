// A transcript step as one row, shared by the app and the TUI: what kind it is (its icon), a title (the agent's own
// description when it gives one), a short preview (command, path, pattern), whether it failed and how, the lines
// it changed and how long it took.
import type { Session, SessionEvent, TodoItem } from "../protocol.ts";
import { t } from "../i18n/index.ts";
import { changeOf, toolArg, toolLabel, type Change } from "./tools.ts";
import { fmtDuration } from "./store.ts";

export type StepKind = "think" | "shell" | "read" | "edit" | "search" | "web" | "skill" | "agent" | "mcp" | "todo" | "tool";
export interface Step {
  kind: StepKind;
  title: string;
  preview: string;
  isError: boolean;
  error?: string; // a failed step's first output line
  change: Change | null; // a file edit's lines; add/del also count a cut patch
  ms?: number; // call to result
}

type Result = Extract<SessionEvent, { type: "tool_result" }>;

// Tool name (any agent's spelling, case-insensitive) → kind. codex names an MCP call server.tool.
const KINDS: [RegExp, StepKind][] = [
  [/^(bash|shell|local_shell|exec_command|command_execution)$/, "shell"],
  [/^read$/, "read"],
  [/^(edit|write|multiedit|notebookedit|apply_patch|patch|file_change)$/, "edit"],
  [/^(grep|glob|ls|list|toolsearch|codesearch)$/, "search"],
  [/^(webfetch|websearch|web_search)$/, "web"],
  [/^skill$/, "skill"],
  [/^(task|agent)$/, "agent"],
  [/^(todowrite|todoread|update_plan)$/, "todo"],
  [/^mcp__|^[\w-]+\.[\w-]+$/, "mcp"],
];
export const kindOf = (name: string): StepKind => KINDS.find(([re]) => re.test(name.toLowerCase()))?.[1] ?? "tool";

// The agent's task list (a todos event) in place of its tool's row: the ids of the calls (a subagent's own stays a
// step, as does one that failed: its list never applied) whose call and result the transcript leaves out. It shows
// the last list since a clear in full (lastTodos), earlier ones as one line.
// A successful result whose call is on a page not loaded counts when a todos event follows it (the adapters emit the
// list right after it); one whose call is loaded goes by its call (codex's plan may follow any result).
export function todoIds(evs: SessionEvent[]) {
  const failed = new Set<string>(), called = new Set<string>();
  for (const e of evs) {
    if (e.type === "tool_result" && e.isError) failed.add(e.id);
    if (e.type === "tool_call") called.add(e.id);
  }
  return new Set(evs.flatMap((e, i) => (e.type === "tool_call" && !e.parent && kindOf(e.name) === "todo" && !failed.has(e.id))
    || (e.type === "tool_result" && !e.isError && !e.parent && !called.has(e.id) && evs[i + 1]?.type === "todos") ? [e.id] : []));
}
export const lastTodos = (evs: SessionEvent[]) => {
  const e = evs.findLast((e) => e.type === "todos" || e.type === "cleared");
  return e?.type === "todos" ? e : undefined;
};
export const todoCount = (items: TodoItem[]) => ({ done: items.filter((x) => x.status === "done").length, total: items.length });
// Outside the transcript only while something on it is left.
export const openTodos = (s: Pick<Session, "todos">) => (s.todos?.some((x) => x.status !== "done") ? s.todos : undefined);
export const TODO_GLYPH: Record<TodoItem["status"], string> = { done: "✓", active: "◐", pending: "☐" };

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
// One row's text: its first non-blank line (\r ends one too), control characters as spaces.
const oneLine = (s: string) => (s.split(/\r\n?|\n/).find((l) => l.trim()) ?? "").replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim();
// A failure's line: the one giving the exit code when there is one (opencode's comes last), else the first.
const errorLine = (s: string) => oneLine(s.match(/^.*\bexit(?:ed)?(?: with)? code\b.*$/im)?.[0] ?? s);

// A call (or, before it comes, an approval's tool and input) with its result once it came.
export function stepOf(name: string, input: unknown, r?: Pick<Result, "output" | "isError" | "patch" | "patchCut"> & { ts?: number }, at?: number): Step {
  const kind = kindOf(name);
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const change = r && !r.isError ? changeOf(name, input, r.output, r.patch, r.patchCut) : null;
  const skill = kind === "skill" ? str(o.skill) ?? str(o.name) : undefined;
  const title = oneLine(str(o.description) ?? skill ?? (change ? (change.write ? "Write" : "Update") : toolLabel(name)));
  const preview = oneLine(kind === "skill" ? str(o.args) ?? "" : change?.path || toolArg(name, input));
  return {
    kind, title, preview, change,
    isError: !!r?.isError,
    ...(r?.isError && { error: errorLine(r.output) }),
    ...(r?.ts !== undefined && at !== undefined && { ms: r.ts - at }),
  };
}

// Who an Agent call (or its task) runs: its name (claude's teammates and named subagents), else its subagent type.
export const agentWho = (input: unknown) => {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  return str(o.name) ?? str(o.subagent_type);
};
// "who · what", as an agent's row reads.
export const withWho = (who: string | undefined, text: string) => (who ? `${who} · ${text}` : text);

// A running subagent's latest step, as its Agent row shows it (Claude Code's "⎿ Read(src/x.ts)").
export const stepLine = (name: string, input: unknown) => {
  const s = stepOf(name, input);
  return s.preview ? `${s.title} ${s.preview}` : s.title;
};
type Call = Extract<SessionEvent, { type: "tool_call" }>;
type Progress = Extract<SessionEvent, { type: "progress" }>;
// What a subagent does now: its latest step, a tool call of its own (last) or a progress report; and how many tools it used.
export const agentNow = (step?: Progress, last?: Call) => step && !(last && last.seq > step.seq) ? step.text : last ? stepLine(last.name, last.input) : "";
export const agentUses = (calls: number, step?: Progress) => Math.max(calls, step?.tools ?? 0);
// An event too large to send left part of it out (`omitted`): session.dump writes that part on the host, for its pager.
export const omittedOf = (...es: (SessionEvent | undefined)[]) => es.filter((e): e is SessionEvent => !!e?.omitted);
// The dump goes once read: hostd only wipes its tmp at start.
export const pagerCmd = (path: string) => ["sh", "-lc", 'trap \'rm -f "$1"\' EXIT HUP INT TERM; ${PAGER:-less} "$1"', "sh", path];
export const thinkStep = (text: string): Step => ({ kind: "think", title: t("step.thinking"), preview: oneLine(text), isError: false, change: null });

// A command's duration as its row says it: tenths under 10 s ("3.2s"), else fmtDuration's.
export const runFor = (ms: number) => (ms < 10_000 ? t("dur.s", { s: (Math.max(0, ms) / 1000).toFixed(1) }) : fmtDuration(ms));
// A command's end: "✓ 3.2s", "✕ exit 1 · 41s"; code null: killed; undefined: a failure without one ("✕ 41s").
export const runEnd = (ms: number, ok: boolean, code?: number | null) =>
  ok ? `✓ ${runFor(ms)}` : `✕ ${code === null ? `${t("shell.killed")} · ` : code !== undefined ? `${t("shell.exit", { code })} · ` : ""}${runFor(ms)}`;
// A failed command's exit code, as its agent words it ("Exit code 1", "exited with code 2").
export const exitCode = (out: string) => {
  const m = /\bexit(?:ed)?(?: with)? code:? (\d+)/i.exec(out);
  return m ? +m[1]! : undefined;
};
// The last n lines of a running command's output (store.ts outputOf), trailing blank ones dropped.
export const liveLines = (tail: string, n: number) => tail.replace(/\s+$/, "").split("\n").slice(-n);

// The running turn's current step, for the working line in place of its verb: the latest call or ! shell still without
// an end since the turn began, as one line ("npm test", "Read src/x.ts"); at: when it began (hostd's clock).
export function nowStep(evs: SessionEvent[]): { text: string; at: number } | undefined {
  const ended = new Set<string>();
  for (let i = evs.length - 1; i >= 0; i--) {
    const e = evs[i]!;
    if (e.type === "turn_start") return;
    if (e.type === "tool_result" || e.type === "shell_end") ended.add(e.id);
    else if (e.type === "shell" && !ended.has(e.id)) return { text: oneLine(e.command), at: e.ts };
    else if (e.type === "tool_call" && !e.parent && !ended.has(e.id) && kindOf(e.name) !== "todo") {
      const s = stepOf(e.name, e.input);
      return { text: s.kind === "shell" && s.preview ? s.preview : s.preview ? `${s.title} ${s.preview}` : s.title, at: e.ts };
    }
  }
}
