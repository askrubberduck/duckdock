import type { Project, ScriptState, SessionEvent, SessionStatus, SettingsView, Workspace } from "../protocol.ts";
import { key, setupText, state, summary, type Key } from "../client/store.ts";
import type { HostState } from "../client/types.ts";
import { t, tn, usd } from "../i18n/index.ts";

export const C = { dim: "#6c7086", text: "#cdd6f4", accent: "#89b4fa", warn: "#f9e2af", err: "#f38ba8", ok: "#a6e3a1", selBg: "#313244" };

export const TRUST: Record<Project["trustColor"], string> = { green: C.ok, yellow: C.warn, red: C.err, grey: C.dim };

const GLYPH: Record<SessionStatus, [string, string]> = {
  working: ["●", C.ok],
  "needs-approval": ["◐", C.warn],
  idle: ["○", C.text],
  error: ["✕", C.err],
  released: ["◌", C.dim],
};

// Workspace glyph: the most urgent of its chats.
const URGENCY: SessionStatus[] = ["needs-approval", "error", "working", "released", "idle"];

// Key of a workspace row; only chat-less workspaces are selectable as rows of their own.
export const wsKey = (host: string, id: string) => `ws:${host}/${id}`;

// Display order: host > project > workspace > chats.
function tree(h: HostState) {
  return h.projects.map((p) => ({
    p,
    wss: h.workspaces.filter((w) => w.projectId === p.id).map((w) => ({ w, ss: h.sessions.filter((s) => s.workspace.id === w.id) })),
  }));
}

// What up/down walks: chats, plus chat-less workspaces.
export const navKeys = () =>
  state.hosts.flatMap((h) => tree(h).flatMap(({ wss }) => wss.flatMap(({ w, ss }) => (ss.length ? ss.map((s) => key(h.name, s.id)) : [wsKey(h.name, w.id)]))));

export function SessionList({ keys, highlight }: { keys?: Key[]; highlight: string | null | undefined }) {
  const shown = keys ? new Set(keys) : null;
  return (
    <box flexDirection="column">
      {state.hosts.map((h) => {
        const on = h.connected;
        const projects = tree(h)
          .map(({ p, wss }) => ({ p, wss: wss.map(({ w, ss }) => ({ w, ss: ss.filter((s) => !shown || shown.has(key(h.name, s.id))) })).filter(({ ss }) => !shown || ss.length) }))
          .filter(({ wss }) => !shown || wss.length);
        if (shown && !projects.length) return null;
        return (
          <box key={h.name} flexDirection="column">
            <text fg={on ? C.accent : C.dim}>{h.name}{on ? "" : ` (${t("common.disconnected")})`}{h.outdated === "hostd" && <span fg={C.warn}> · {t("side.outdated")}</span>}{h.outdated === "client" && <span fg={C.dim}> · {t("side.clientOlder")}</span>}</text>
            {projects.map(({ p, wss }) => (
              <box key={p.id} flexDirection="column">
                <text fg={on ? C.text : C.dim} wrapMode="none"> <span fg={on ? TRUST[p.trustColor] : C.dim}>●</span> {p.name}{p.git ? "" : <span fg={C.dim}> · {t("common.folder")}</span>}</text>
                {wss.map(({ w, ss }) => {
                  const st = URGENCY.find((x) => ss.some((s) => s.status === x));
                  const [g, color] = st ? GLYPH[st] : ["·", C.dim];
                  return (
                    <box key={w.id} flexDirection="column">
                      <box backgroundColor={wsKey(h.name, w.id) === highlight ? C.selBg : undefined} flexDirection="row" height={1}>
                        <text fg={on ? color : C.dim} flexShrink={0}>  {g} </text>
                        <text fg={on ? C.text : C.dim} flexGrow={1} wrapMode="none">{w.name} <span fg={C.dim}>{w.branch ?? t("common.folder")}</span></text>
                        {w.setup?.state === "failed" ? <text fg={C.err} flexShrink={0}> {t("tui.setupFailed")}</text> : null}
                      </box>
                      {ss.map((s) => {
                        const k = key(h.name, s.id);
                        const [g, color] = GLYPH[s.status];
                        const unread = state.unread.get(k);
                        const fg = !on ? C.dim : s.status === "needs-approval" ? C.warn : C.text;
                        return (
                          <box key={k} backgroundColor={k === highlight ? C.selBg : undefined} flexDirection="row" height={1}>
                            <text fg={on ? color : C.dim} flexShrink={0}>    {g} </text>
                            <text fg={fg} flexGrow={1} wrapMode="none">{s.id} {s.title}</text>
                            {unread ? <text fg={C.accent}> {unread}</text> : null}
                          </box>
                        );
                      })}
                    </box>
                  );
                })}
              </box>
            ))}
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
      const more = lines.length > 1 ? ` (${tn("count.lines", lines.length - 1)})` : "";
      return <text fg={e.isError ? C.err : C.dim}>  ⎿ {lines[0] || t("ev.noOutput")}{more}</text>;
    }
    case "approval_request":
      return pending
        ? <text fg={C.warn} bg={C.selBg}>◐ {t("ev.allow")} {e.tool} {summary(e.input)} ?  {t("tui.approvalKeys")}</text>
        : <text fg={C.dim}>◐ {t("ev.approval")}: {e.tool} {summary(e.input)}</text>;
    case "approval_resolved":
      return <text fg={C.dim}>  ⎿ {t(`decision.${e.decision}`)}</text>;
    case "turn_start":
      return null;
    case "turn_end": {
      const stat = e.diffstat ?? [];
      const add = stat.reduce((n, d) => n + d.added, 0);
      const del = stat.reduce((n, d) => n + d.removed, 0);
      const parts = [t("ev.turnDone", { n: e.turn })];
      if (e.costUsd !== undefined) parts.push(usd(e.costUsd));
      if (stat.length) parts.push(`${tn("count.files", stat.length)} +${add} -${del}`);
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
      <text fg={C.dim}>{"\n"}{t("tui.formKeys")}</text>
    </box>
  );
}

const scriptState = (s: ScriptState) =>
  s.running ? t("script.running") : s.code === undefined ? t("script.idle") : s.code === null ? t("script.stopped") : t("script.exit", { code: s.code });

// setup first, then the run scripts; the selected one's log below.
export function Scripts({ w, list, err, idx, log }: { w: Workspace; list: ScriptState[] | null; err: string; idx: number; log?: string }) {
  const port = w.port === undefined ? "" : ` · ${t("tui.port", { port: w.port })}`;
  const row = (i: number, state: string, name: string, extra = "") => (
    <box key={name} flexDirection="row" height={1} flexShrink={0} backgroundColor={i === idx ? C.selBg : undefined}>
      <text fg={C.dim} width={16} flexShrink={0} wrapMode="none">{state}</text>
      <text fg={i === idx ? C.accent : C.text} wrapMode="none">{name}<span fg={C.dim}>{extra}</span></text>
    </box>
  );
  return (
    <box border title={t("tui.scripts", { name: w.name }) + port} flexDirection="column" flexGrow={1}>
      {row(0, setupText(w.setup), "setup")}
      {list === null ? <text flexShrink={0} fg={C.dim}>…</text> : null}
      {err ? <text flexShrink={0} fg={C.err}>{err}</text> : list && !list.length ? <text flexShrink={0} fg={C.dim}>{t("tui.noRun")}</text> : null}
      {(list ?? []).map((s, i) => row(i + 1, scriptState(s), s.name, `${s.default ? ` (${t("common.default")})` : ""}  ${s.command}`))}
      <box border flexGrow={1}>
        <scrollbox key={idx} stickyScroll stickyStart="bottom" flexGrow={1}>
          <text fg={log ? C.text : C.dim}>{log || t("panel.noOutput")}</text>
        </scrollbox>
      </box>
    </box>
  );
}

export function Trust({ p, v, ask }: { p: Project; v: SettingsView | null; ask?: string }) {
  const tr = v?.trust;
  return (
    <box border title={t("tui.trust", { name: p.name })} flexDirection="column" flexGrow={1}>
      <text flexShrink={0} fg={TRUST[p.trustColor]}>● {t(`trust.${p.trustColor}`)}</text>
      {(["trusted", "ask", "unsafe"] as const).map((m) => (
        <text key={m} flexShrink={0} fg={m === p.trustMode ? C.accent : C.dim} wrapMode="none">{m === p.trustMode ? "›" : " "} [{m[0]}] {t(`trust.mode.${m}`)} <span fg={C.dim}>{t(`settings.project.${m}`)}</span></text>
      ))}
      {v ? (
        <>
          <text flexShrink={0} marginTop={1} fg={C.text}>{v.source ?? t("settings.project.none")}{tr ? ` · ${t(`settings.project.state.${tr.state}`)}` : ""}{tr?.hash ? ` · ${tr.hash.slice(0, 12)}` : ""}</text>
          {v.error ? <text flexShrink={0} fg={C.err}>{v.error}</text> : null}
          {v.warning ? <text flexShrink={0} fg={C.warn}>{v.warning}</text> : null}
          {p.trustMode === "unsafe" && v.fileText !== undefined ? <text flexShrink={0} fg={C.err}>{t("settings.project.unsafeIgnored")}</text> : null}
          <box border flexGrow={1}>
            <scrollbox flexGrow={1}><text flexShrink={0} fg={v.fileText === undefined ? C.dim : C.text}>{v.fileText ?? t("settings.project.noFile")}</text></scrollbox>
          </box>
        </>
      ) : <text flexShrink={0} fg={C.dim}>…</text>}
      {ask ? <text flexShrink={0} fg={C.err}>{ask} y/n</text> : null}
    </box>
  );
}
