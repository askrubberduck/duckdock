import type { SessionEvent, SessionStatus } from "../protocol.ts";
import { rows, state, type Key } from "../client/store.ts";

export const C = { dim: "#6c7086", text: "#cdd6f4", accent: "#89b4fa", warn: "#f9e2af", err: "#f38ba8", ok: "#a6e3a1", selBg: "#313244" };

const GLYPH: Record<SessionStatus, [string, string]> = {
  working: ["●", C.ok],
  "needs-approval": ["◐", C.warn],
  idle: ["○", C.text],
  error: ["✕", C.err],
  released: ["◌", C.dim],
};

export function summary(input: unknown): string {
  if (typeof input === "string") return input.slice(0, 60);
  if (input && typeof input === "object") {
    const o = input as Record<string, unknown>;
    const v = o.command ?? o.file_path ?? o.path ?? o.pattern ?? o.url ?? Object.values(o).find((x) => typeof x === "string");
    if (typeof v === "string") return v.split("\n")[0]!.slice(0, 60);
  }
  return "";
}

export function SessionList({ keys, highlight }: { keys?: Key[]; highlight: Key | null | undefined }) {
  const shown = keys ? new Set(keys) : null;
  return (
    <box flexDirection="column">
      {state.hosts.map((h) => {
        const items = rows().filter((r) => r.host === h && (!shown || shown.has(r.key)));
        if (shown && !items.length) return null;
        return (
          <box key={h.name} flexDirection="column">
            <text fg={h.connected ? C.accent : C.dim}>{h.name}{h.connected ? "" : " (disconnected)"}</text>
            {items.map(({ session: s, key: k }) => {
              const [g, color] = GLYPH[s.status];
              const sel = k === highlight;
              const unread = state.unread.get(k);
              const fg = !h.connected ? C.dim : s.status === "needs-approval" ? C.warn : C.text;
              return (
                <box key={k} backgroundColor={sel ? C.selBg : undefined} flexDirection="row">
                  <text fg={h.connected ? color : C.dim} flexShrink={0}> {g} </text>
                  <text fg={fg} flexGrow={1} wrapMode="none">{s.id} {s.title}</text>
                  {unread ? <text fg={C.accent}> {unread}</text> : null}
                </box>
              );
            })}
          </box>
        );
      })}
    </box>
  );
}

export function EventLine({ e, pending }: { e: SessionEvent; pending: boolean }) {
  switch (e.type) {
    case "user":
      return <text fg={C.accent}>› {e.text}</text>;
    case "assistant_text":
      return <text fg={C.text}>{e.text}</text>;
    case "tool_call":
      return <text fg={C.text}>⏺ {e.name} <span fg={C.dim}>{summary(e.input)}</span></text>;
    case "tool_result": {
      const lines = e.output.split("\n");
      const more = lines.length > 1 ? ` (+${lines.length - 1} lines)` : "";
      return <text fg={e.isError ? C.err : C.dim}>  ⎿ {lines[0] || "(no output)"}{more}</text>;
    }
    case "approval_request":
      return pending
        ? <text fg={C.warn} bg={C.selBg}>◐ allow {e.tool} {summary(e.input)} ?  [y] yes  [n] no  [a] always</text>
        : <text fg={C.dim}>◐ approval: {e.tool} {summary(e.input)}</text>;
    case "approval_resolved":
      return <text fg={C.dim}>  ⎿ {e.decision}</text>;
    case "turn_start":
      return null;
    case "turn_end": {
      const stat = e.diffstat ?? [];
      const add = stat.reduce((n, d) => n + d.added, 0);
      const del = stat.reduce((n, d) => n + d.removed, 0);
      const parts = [`turn ${e.turn} done`];
      if (e.costUsd !== undefined) parts.push(`$${e.costUsd.toFixed(4)}`);
      if (stat.length) parts.push(`${stat.length} file${stat.length > 1 ? "s" : ""} +${add} -${del}`);
      return <text fg={C.dim}>── {parts.join(" · ")}</text>;
    }
    case "status":
      return null;
    case "error":
      return <text fg={C.err}>✕ {e.message}</text>;
  }
}

export interface Field {
  key: string;
  label: string;
  choices?: string[]; // cycled with left/right
}

export function Form({ title, fields, values, focus, onInput, onSubmit }: {
  title: string;
  fields: Field[];
  values: Record<string, string>;
  focus: number;
  onInput: (k: string, v: string) => void;
  onSubmit: (k: string, v: string) => void;
}) {
  return (
    <box border title={title} flexDirection="column" padding={1} flexGrow={1}>
      {fields.map((f, i) => (
        <box key={f.key} flexDirection="row" height={1}>
          <text fg={i === focus ? C.accent : C.dim} width={12}>{i === focus ? "›" : " "} {f.label}</text>
          {f.choices
            ? <text fg={C.text}>{f.choices.map((c) => (c === values[f.key] ? `[${c}]` : ` ${c} `)).join(" ")}</text>
            : <input focused={i === focus} value={values[f.key] ?? ""} flexGrow={1} onInput={(v) => onInput(f.key, v)} onSubmit={(v: unknown) => onSubmit(f.key, v as string)} />}
        </box>
      ))}
      <text fg={C.dim}>{"\n"}tab/shift-tab field · left/right choice · enter submit · esc cancel</text>
    </box>
  );
}
