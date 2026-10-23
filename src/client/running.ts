// What runs in a chat now, one line each, for the strip above its composer (TUI and app): background shell tasks,
// subagents (Agent calls running in the turn, claude's background ones, codex's sub-agents) and its workspace's
// running run scripts. Newest first; scripts last, as hostd gives no start time for them.
import { tn } from "../i18n/index.ts";
import type { Session, SessionEvent } from "../protocol.ts";
import { midTurn } from "./models.ts";
import { agentNow, agentUses, stepOf } from "./steps.ts";
import { isAgentTool, taskAge } from "./store.ts";

export interface RunLine { kind: "bash" | "agent" | "script"; text: string; task?: string; script?: string }
// The strip: three lines, then "+N more".
export const strip = (xs: RunLine[]) => ({ lines: xs.slice(0, 3), more: Math.max(0, xs.length - 3) });

type Call = Extract<SessionEvent, { type: "tool_call" }>;
type Progress = Extract<SessionEvent, { type: "progress" }>;
export function runningOf(s: Session, es: SessionEvent[], scripts: string[], now: number): RunLine[] {
  const tasks = (s.tasks ?? []).filter((x) => x.status === "running");
  const byCall = new Map(tasks.flatMap((x) => (x.tool ? [[x.tool, x] as const] : [])));
  const answered = new Set<string>(), kids = new Map<string, Call[]>(), steps = new Map<string, Progress>();
  for (const e of es) {
    if (e.type === "tool_result") answered.add(e.id);
    else if (e.type === "progress") steps.set(e.parent, e);
    else if (e.type === "tool_call" && e.parent) kids.set(e.parent, [...(kids.get(e.parent) ?? []), e]);
  }
  const out: (RunLine & { at: number })[] = [], shown = new Set<string>();
  for (const e of es) {
    if (e.type !== "tool_call" || e.parent || !isAgentTool(e.name)) continue;
    // A background one is running while its task is; one in the turn until its result (an interrupted turn has none).
    const task = byCall.get(e.id);
    if (!task && (answered.has(e.id) || !midTurn(s.status))) continue;
    if (task) shown.add(task.id);
    const calls = kids.get(e.id) ?? [], step = steps.get(e.id);
    const text = [`◐ ${stepOf(e.name, e.input).title}`, tn("count.toolUses", agentUses(calls.length, step)), agentNow(step, calls.at(-1))];
    out.push({ kind: "agent", task: task?.id, at: task?.startedAt ?? e.ts, text: text.filter(Boolean).join(" · ") });
  }
  for (const x of tasks) if (!shown.has(x.id)) out.push({ kind: x.kind, task: x.id, at: x.startedAt, text: `${x.kind === "bash" ? "⧗" : "◐"} ${x.description} · ${taskAge(x, now)}` });
  out.sort((a, b) => b.at - a.at);
  return [...out.map(({ at: _, ...x }) => x), ...scripts.map((n): RunLine => ({ kind: "script", script: n, text: `▶ ${n}` }))];
}
