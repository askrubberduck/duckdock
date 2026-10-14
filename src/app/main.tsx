/** @jsxImportSource react */
// Desktop app UI (Tauri webview, or a browser in dev). Talks only to `duckdock serve` through ws.ts;
// state lives in the TUI's store. Layout: hosts > projects > workspaces | a workspace's chats | panel.
// Keys: ⌘/Ctrl outside a terminal, ⌘ only inside one.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { connect, fuzzy, getVersion, key, notify, pendingApproval, rows, select, selectedRow, state, subscribe, summary, type Key } from "../client/store.ts";
import { createWsClient } from "../client/ws.ts";
import type { AgentKind, ApprovalDecision, PermissionMode, Project, ScriptState, Session, SessionEvent, SessionStatus, WorkspaceMode } from "../protocol.ts";
import { Panel, setupText, type PanelTab } from "./panel.tsx";
import { LOGIN, prefs, setPrefs, Settings, TRUST_TIP, type Prefs, type SettingsTab } from "./settings.tsx";
import { Term } from "./term.tsx";

async function endpoint(): Promise<{ port: number; token: string }> {
  const tauri = (window as any).__TAURI_INTERNALS__;
  if (tauri) {
    const r = await tauri.invoke("endpoint");
    return typeof r === "string" ? JSON.parse(r) : r;
  }
  const q = new URLSearchParams(location.search); // dev: http://localhost:5199/?port=&token=
  return { port: Number(q.get("port")), token: q.get("token") ?? "" };
}

type Row = ReturnType<typeof rows>[number];
type Client = ReturnType<typeof createWsClient>;

// Desktop notification for live approval requests / turn ends / errors the user isn't looking at, as
// enabled in app prefs (no-op in a browser).
type Attention = "approval_request" | "turn_end" | "error";
const NOTIFY: Record<Attention, [keyof Prefs["notify"], string]> = { approval_request: ["approval", "needs approval"], turn_end: ["turn", "turn finished"], error: ["error", "error"] };
function onAttention(row: Row, kind: Attention) {
  const [pref, body] = NOTIFY[kind];
  if (!prefs().notify[pref]) return;
  const title = `${row.session.id} · ${row.host.name}`;
  (window as any).__TAURI_INTERNALS__?.invoke("notify", { title, body }).catch(() => {});
}

const GLYPH: Record<SessionStatus, string> = { working: "●", "needs-approval": "◐", idle: "○", error: "✕", released: "◌" };

// k null: not tied to a chat (agent login), shown in every workspace.
interface Tab { id: number; k: Key | null; host: string; title: string; argv: string[]; note?: string; onExit?: (code: number) => void }
type Overlay =
  | { k: "fuzzy"; q: string; idx: number }
  | { k: "confirm"; text: string; act: () => Promise<unknown> }
  | { k: "host"; alias: string; log: string; busy: boolean }
  | { k: "project" }
  | { k: "workspace"; host: string; project: Project; mode: WorkspaceMode }
  | { k: "chat" }
  | { k: "import" }
  | { k: "settings"; tab: SettingsTab; host?: string; project?: string };

const run = (p: Promise<unknown>) => p.catch((e) => notify(`✕ ${e?.message ?? e}`));

function EventLine({ e, pending, approve }: { e: SessionEvent; pending: boolean; approve: (d: ApprovalDecision) => void }) {
  switch (e.type) {
    case "user":
      return <div className="ev user">› {e.text}</div>;
    case "assistant_text":
      return <div className="ev text">{e.text}</div>;
    case "tool_call":
      return <div className="ev">⏺ {e.name} <span className="dim">{summary(e.input)}</span></div>;
    case "tool_result": {
      const [first, ...rest] = e.output.split("\n");
      const cls = `ev ${e.isError ? "err" : "dim"}`;
      if (!rest.length) return <div className={cls}>{"  ⎿ "}{first || "(no output)"}</div>;
      return (
        <details className={cls}>
          <summary>{"  ⎿ "}{first} (+{rest.length} lines)</summary>
          <pre>{rest.join("\n")}</pre>
        </details>
      );
    }
    case "approval_request":
      return pending ? (
        <div className="ev approval">
          ◐ allow {e.tool} <span className="mono-strong">{summary(e.input)}</span> ?
          <button onClick={() => approve("allow")}>Allow <kbd>y</kbd></button>
          <button onClick={() => approve("deny")}>Deny <kbd>n</kbd></button>
          <button onClick={() => approve("always")}>Always <kbd>a</kbd></button>
        </div>
      ) : <div className="ev dim">◐ approval: {e.tool} {summary(e.input)}</div>;
    case "approval_resolved":
      return <div className="ev dim">{"  ⎿ "}{e.decision}</div>;
    case "turn_end": {
      const stat = e.diffstat ?? [];
      const parts = [`turn ${e.turn} done`];
      if (e.costUsd !== undefined) parts.push(`$${e.costUsd.toFixed(4)}`);
      if (stat.length) parts.push(`${stat.length} file${stat.length > 1 ? "s" : ""} +${stat.reduce((n, d) => n + d.added, 0)} -${stat.reduce((n, d) => n + d.removed, 0)}`);
      return <div className="ev dim turn">── {parts.join(" · ")}</div>;
    }
    case "error":
      return <div className="ev err">✕ {e.message}</div>;
    default: // turn_start, status
      return null;
  }
}

// Modal form; FormData values arrive trimmed. On success shows the overlay submit returns (or none);
// on failure toasts and stays open.
function FormModal({ title, label, submit, close, children }: {
  title: string;
  label: string;
  submit: (v: Record<string, string>) => Promise<Overlay | void>;
  close: (next?: Overlay | null) => void;
  children: React.ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="modal-bg">
      <form className="modal form-modal" onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        const v = Object.fromEntries([...new FormData(e.currentTarget)].map(([k, x]) => [k, String(x).trim()]));
        submit(v).then((next) => close(next ?? null), (err) => (notify(`✕ ${err?.message ?? err}`), setBusy(false)));
      }}>
        <h3>{title}</h3>
        {children}
        <div className="actions">
          <button type="submit" disabled={busy}>{busy ? "…" : label}</button>
          <button type="button" disabled={busy} onClick={() => close()}>Cancel</button>
        </div>
      </form>
    </div>
  );
}

const sel = (name: string, choices: string[], def?: string) => (
  <select name={name} defaultValue={def}>{choices.map((c) => <option key={c}>{c}</option>)}</select>
);

// Workspace status for the sidebar: the most urgent of its chats.
const URGENCY: SessionStatus[] = ["needs-approval", "error", "working", "released", "idle"];
const aggregate = (ss: Session[]) => URGENCY.find((s) => ss.some((x) => x.status === s)) ?? "idle";

function TrustDot({ p, open }: { p: Project; open: () => void }) {
  return <span className={`trust t-${p.trustColor}`} title={`${TRUST_TIP[p.trustColor]} · ${p.trustMode} mode — project settings`}
    onClick={(e) => (e.stopPropagation(), open())} />;
}

function App({ client }: { client: Client }) {
  useSyncExternalStore(subscribe, getVersion);
  const [view, setView] = useState<string>("chat"); // chat | t<id>
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [text, setText] = useState("");
  const [wsSel, setWsSel] = useState<string | null>(null); // "host/workspaceId"
  const [panel, setPanel] = useState<PanelTab | null>("changes");
  const [tick, setTick] = useState(0);
  const [scripts, setScripts] = useState<ScriptState[]>([]);
  const nextTab = useRef(1);
  const chat = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);

  const picked = selectedRow();
  const wsKey = wsSel ?? (picked ? key(picked.host.name, picked.session.workspace.id) : null);
  const wsRow = state.hosts.flatMap((host) => host.workspaces.map((ws) => ({ host, ws }))).find((r) => key(r.host.name, r.ws.id) === wsKey);
  const project = wsRow?.host.projects.find((p) => p.id === wsRow.ws.projectId);
  const chats = rows().filter((r) => wsRow && r.host.name === wsRow.host.name && r.session.workspace.id === wsRow.ws.id);
  const cur = chats.find((r) => r.key === state.selected);
  const pending = cur && pendingApproval(cur.key);
  const events = cur ? state.events.get(cur.key) ?? [] : [];
  const call: Client["call"] = (h, m, p) => client.call(h, m, p);
  const toChat = () => setView("chat");
  const wsRef = useRef(wsKey);
  wsRef.current = wsKey;

  function pickWs(host: string, wsId: string) {
    setWsSel(key(host, wsId));
    const first = rows().find((r) => r.host.name === host && r.session.workspace.id === wsId);
    if (first) select(first.key);
    toChat();
  }
  function pickChat(host: string, s: Session) {
    setWsSel(key(host, s.workspace.id));
    select(key(host, s.id));
    toChat();
  }

  // Autoscroll unless the user scrolled up; switching sessions re-sticks.
  useLayoutEffect(() => void (stick.current = true), [state.selected]);
  useLayoutEffect(() => {
    if (stick.current && chat.current) chat.current.scrollTop = chat.current.scrollHeight;
  });
  useEffect(() => {
    if (!state.notice) return;
    const t = setTimeout(() => notify(""), 6000);
    return () => clearTimeout(t);
  }, [state.notice]);
  useEffect(() => {
    if (view === "chat") input.current?.focus();
  }, [view, state.selected]);
  useEffect(() => {
    const off = client.on((u) => {
      if (u.type === "scriptExit" && key(u.host, u.workspace) === wsRef.current) return setTick((n) => n + 1);
      if (u.type !== "event" || (u.event.type !== "approval_request" && u.event.type !== "turn_end" && u.event.type !== "error")) return;
      const k = key(u.host, u.event.session);
      const row = rows().find((r) => r.key === k);
      if (u.event.type === "turn_end" && row && key(u.host, row.session.workspace.id) === wsRef.current) setTick((n) => n + 1);
      if (row && (k !== state.selected || !document.hasFocus())) onAttention(row, u.event.type);
    });
    return () => void off();
  }, []);
  // Run scripts for the header; tick also moves on a script exit here and after run/stop.
  const wsHost = wsRow?.host.connected ? wsRow.host.name : null;
  useEffect(() => {
    setScripts([]);
    if (!wsHost || !wsRow) return;
    let live = true;
    call(wsHost, "script.list", { workspace: wsRow.ws.id }).then((r) => live && setScripts(r.run), () => {}); // untrusted file etc.: no Run button
    return () => void (live = false);
  }, [wsKey, wsHost, tick]);

  const approve = (d: ApprovalDecision) => cur && pending && run(call(cur.host.name, "session.approve", { session: cur.session.id, id: pending.id, decision: d }));
  const matches = (q: string) => rows().filter((x) => fuzzy(q.toLowerCase(), `${x.host.name} ${x.session.workspace.name} ${x.session.id} ${x.session.title}`));

  function openTab(t: Omit<Tab, "id">) {
    const id = nextTab.current++;
    setTabs((ts) => [...ts, { ...t, id }]);
    setView(`t${id}`);
    return id;
  }
  const patchTab = (id: number, p: Partial<Tab>) => setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)));
  function closeTab(id: number) {
    setTabs((ts) => ts.filter((t) => t.id !== id));
    if (view === `t${id}`) toChat();
  }

  function shell() {
    if (!cur) return;
    const { host, session: s } = cur;
    openTab({ k: cur.key, host: host.name, title: `shell ${s.id}`, argv: ["tmux", "new", "-A", "-s", `dd-${s.id}`, "-c", s.workspace.dir] });
  }

  // Native agent TUI in tmux `dd-<id>-native`. Reclaim only when that tmux session is gone; a detach
  // (or closing the tab) leaves the session released and reopening reattaches.
  async function native() {
    if (!cur) return;
    const { host: { name: host }, session: s, key: k } = cur;
    const rel = await call(host, "session.release", { session: s.id });
    if (!rel.agentSessionId) {
      await call(host, "session.reclaim", { session: s.id });
      throw new Error("agent has no session id yet");
    }
    const name = `dd-${s.id}-native`;
    const cmd = s.agent === "claude" ? ["claude", "--resume", rel.agentSessionId] : ["codex", "resume", "--no-daemon", rel.agentSessionId];
    const id = openTab({
      k, host, title: `native ${s.id}`, argv: ["tmux", "new", "-A", "-s", name, "-c", rel.dir, ...cmd],
      onExit: () => run((async () => {
        const code = await new Promise<number>((res, rej) => client.openPty(host, ["tmux", "has-session", "-t", name], 80, 24, () => {}, res).catch(rej));
        if (code === 1) {
          await call(host, "session.reclaim", { session: s.id });
          patchTab(id, { note: "native exited; session reclaimed" });
        } else {
          patchTab(id, { note: "detached — reopen native (⌘O) to attach" });
          notify(`${s.id}: native detached — reopen to attach`);
        }
      })()),
    });
  }

  function remove() {
    if (!cur) return;
    const { host, session: s } = cur;
    setOverlay({ k: "confirm", text: `Remove chat ${s.id} (${s.title})?`, act: () => call(host.name, "session.remove", { session: s.id }) });
  }

  function send() {
    if (!cur || !text.trim()) return;
    run(call(cur.host.name, "session.send", { session: cur.session.id, text }));
    setText("");
  }

  const { editor, editorTemplate } = prefs();
  const openEditor = (file?: string) => {
    if (!wsRow) return;
    const { host, ws } = wsRow;
    run(client.openEditor(host.name, ws.dir, file, editor, editorTemplate).then((r) =>
      notify(r.fallback ? `${editor} not found; opened ${ws.dir}` : `opened: ${r.argv.join(" ")}`)));
  };

  const settings = (tab: SettingsTab = "hosts", extra: { host?: string; project?: string } = {}) =>
    setOverlay({ k: "settings", tab, host: extra.host ?? wsRow?.host.name, ...extra });
  const projectSettings = (host: string, p: Project) => settings("project", { host, project: key(host, p.id) });
  function login(host: string, agent: AgentKind) {
    setOverlay(null);
    openTab({ k: null, host, title: `${agent} login · ${host}`, argv: LOGIN[agent](host !== "local") });
  }
  function runScript(name: string) {
    if (!wsRow) return;
    run(call(wsRow.host.name, "script.run", { workspace: wsRow.ws.id, name }).then(() => (setTick((n) => n + 1), setPanel("scripts"))));
  }
  function stopScripts() {
    if (!wsRow) return;
    const { host, ws } = wsRow;
    run(Promise.all(scripts.filter((s) => s.running).map((s) => call(host.name, "script.stop", { workspace: ws.id, name: s.name }))).then(() => setTick((n) => n + 1)));
  }

  const newChat = () => (wsRow ? setOverlay({ k: "chat" }) : setOverlay({ k: "project" }));
  const actions: Record<string, () => void> = {
    k: () => setOverlay({ k: "fuzzy", q: "", idx: 0 }),
    n: newChat,
    i: () => setOverlay({ k: "import" }),
    d: () => setPanel((p) => (p ? null : "changes")),
    t: shell,
    o: () => run(native()),
    ".": () => cur && run(call(cur.host.name, "session.interrupt", { session: cur.session.id })),
    ",": () => settings(),
    Backspace: remove,
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const inTerm = !!t.closest?.(".xterm");
      const mod = e.metaKey || (e.ctrlKey && !inTerm); // Ctrl in a terminal belongs to the terminal
      const typing = t !== input.current && t.matches?.("input, textarea, select");
      if (e.key === "Backspace" && (typing || (t === input.current && text))) return; // ⌘⌫ edits text there
      if (mod && !e.altKey && actions[e.key]) {
        e.preventDefault();
        e.stopPropagation();
        if (!overlay) actions[e.key]!();
        return;
      }
      if (e.key === "Escape" && overlay && !(overlay.k === "host" && overlay.busy)) return setOverlay(null);
      if (overlay || inTerm) return;
      if (e.key === "Escape" && view !== "chat") return toChat();
      if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        const all = rows();
        const i = all.findIndex((x) => x.key === state.selected) + (e.key === "ArrowUp" ? -1 : 1);
        const r = all[(i + all.length) % all.length];
        if (r) pickChat(r.host.name, r.session);
        return e.preventDefault();
      }
      if (view === "chat" && pending && text === "" && !typing && !mod && !e.altKey && ["y", "n", "a"].includes(e.key)) {
        e.preventDefault();
        approve(e.key === "y" ? "allow" : e.key === "n" ? "deny" : "always");
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const chatKeys = new Set(chats.map((c) => c.key));
  const wsTabs = tabs.filter((t) => !t.k || chatKeys.has(t.k));
  const activeTab = wsTabs.find((t) => view === `t${t.id}`);
  const hostNames = state.hosts.filter((h) => h.connected).map((h) => h.name);
  const close = (next?: Overlay | null) => setOverlay(next ?? null);

  return (
    <div className="app">
      <aside className="side">
        <div className="side-head">
          <b>duckdock</b>
          <span className="grow" />
          <button title="Add a project" onClick={() => setOverlay({ k: "project" })}>+ project</button>
          <button className="gear" title="Settings (⌘,)" onClick={() => settings()}>⚙</button>
        </div>
        <div className="side-list">
          {state.hosts.map((h) => (
            <div key={h.name} className={`host${h.connected ? "" : " off"}`}>
              <div className="host-name">
                {h.name}{h.connected ? "" : " · disconnected"}
                {h.name !== "local" && (
                  <button className="x" title="Remove host" onClick={() => setOverlay({ k: "confirm", text: `Remove host ${h.name}?`, act: () => client.removeHost(h.name) })}>×</button>
                )}
              </div>
              {h.projects.map((p) => {
                const wss = h.workspaces.filter((w) => w.projectId === p.id);
                const canAdd = p.git || !wss.some((w) => w.mode === "folder");
                return (
                  <div key={p.id} className="project">
                    <div className="proj-name" title={p.path}>
                      <TrustDot p={p} open={() => projectSettings(h.name, p)} />
                      <span className="name">{p.name}{p.git ? "" : <span className="dim"> · folder</span>}</span>
                      {canAdd && <button className="x" title="New workspace" onClick={() => setOverlay({ k: "workspace", host: h.name, project: p, mode: p.git ? "worktree" : "folder" })}>+</button>}
                      <button className="x" title="Remove project" onClick={() => setOverlay({
                        k: "confirm",
                        text: wss.length ? `Remove project ${p.name} and its ${wss.length} workspace(s) with their chats (worktrees and duckdock branches are deleted)?` : `Remove project ${p.name}?`,
                        act: () => call(h.name, "project.remove", { id: p.id, force: true }),
                      })}>×</button>
                    </div>
                    {wss.map((w) => {
                      const ss = h.sessions.filter((s) => s.workspace.id === w.id);
                      const st = aggregate(ss);
                      const unread = ss.reduce((n, s) => n + (state.unread.get(key(h.name, s.id)) ?? 0), 0);
                      return (
                        <div key={w.id} className={`row ws st-${st}${key(h.name, w.id) === wsKey ? " sel" : ""}`} onClick={() => pickWs(h.name, w.id)}
                          title={`${w.dir} · ${ss.length} chat(s) · ${st}`}>
                          <span className="glyph">{ss.length ? GLYPH[st] : "·"}</span>
                          <span className="name">{w.name} <span className="dim small">{w.branch ?? "folder"}</span></span>
                          {w.setup?.state === "failed" && (
                            <span className="setup-bad" title={`setup ${setupText(w.setup)} — see Scripts`}
                              onClick={(e) => (e.stopPropagation(), pickWs(h.name, w.id), setPanel("scripts"))}>setup ✕</span>
                          )}
                          {w.setup?.state === "running" && <span className="dim small" title="setup running">setup…</span>}
                          {unread ? <span className="badge">{unread}</span> : null}
                          <button className="x" title="Remove workspace" onClick={(e) => {
                            e.stopPropagation();
                            setOverlay({
                              k: "confirm",
                              text: `Remove workspace ${w.name}${ss.length ? ` and its ${ss.length} chat(s)` : ""}?${w.mode === "worktree" ? ` Deletes the worktree ${w.dir}.` : ""}`,
                              act: () => call(h.name, "workspace.remove", { id: w.id }),
                            });
                          }}>×</button>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <button className="side-foot" onClick={() => setOverlay({ k: "host", alias: "", log: "", busy: false })}>+ host</button>
      </aside>

      <main className="main">
        <div className="bar">
          <div className="tabs">
            {chats.map((c) => {
              const unread = state.unread.get(c.key);
              return (
                <button key={c.key} className={`chat-tab st-${c.session.status}${view === "chat" && c === cur ? " on" : ""}`} title={`${c.session.agent} · ${c.session.status}`}
                  onClick={() => pickChat(c.host.name, c.session)}>
                  <span className="glyph">{GLYPH[c.session.status]}</span> {c.session.title || c.session.id}
                  {unread ? <span className="badge">{unread}</span> : null}
                </button>
              );
            })}
            <button disabled={!wsRow} title="New chat (⌘N)" onClick={newChat}>+ chat</button>
            {wsTabs.map((t) => (
              <span key={t.id} className={`tab${view === `t${t.id}` ? " on" : ""}`}>
                <button onClick={() => setView(`t${t.id}`)}>{t.title}</button>
                <button className="x" title="Close tab" onClick={() => closeTab(t.id)}>×</button>
              </span>
            ))}
          </div>
          <div className="acts">
            <button disabled={!cur} title="Shell in the workspace (⌘T)" onClick={shell}>shell</button>
            <button disabled={!cur} title="Native agent TUI (⌘O)" onClick={() => run(native())}>native</button>
            <button disabled={!cur} title="Interrupt (⌘.)" onClick={actions["."]}>interrupt</button>
            <button title="Import (⌘I)" onClick={actions.i}>import</button>
            <button disabled={!cur} title="Remove chat (⌘⌫)" onClick={remove}>remove</button>
            <button className={panel ? "on" : ""} disabled={!wsRow} title="Side panel (⌘D)" onClick={actions.d}>panel</button>
          </div>
        </div>
        {!client.connected() && <div className="banner">serve disconnected — reconnecting…</div>}

        {wsRow && (
          <div className="sub">
            {project && <TrustDot p={project} open={() => projectSettings(wsRow.host.name, project)} />}
            <span className="path dim">
              {project?.name ?? "?"} / {wsRow.ws.name} · {wsRow.ws.branch ?? "folder"} · {wsRow.ws.dir}{cur ? ` · ${cur.session.agent} · ${cur.session.permission}` : ""}
            </span>
            {wsRow.ws.port !== undefined && <span className="dim" title={`DUCKDOCK_PORT=${wsRow.ws.port} (…+9 reserved for this workspace's scripts)`}>:{wsRow.ws.port}</span>}
            {scripts.length > 0 && (() => {
              const def = scripts.find((s) => s.default) ?? scripts[0]!;
              const live = scripts.filter((s) => s.running);
              return (
                <span className="runbar">
                  {live.length > 0 && <span className="run-dot" title={`running: ${live.map((s) => s.name).join(", ")}`}>●</span>}
                  <button title={`Run ${def.name}: ${def.command}`} onClick={() => runScript(def.name)}>▶ {def.name}</button>
                  {scripts.length > 1 && (
                    <select value="" title="Run a script" onChange={(e) => e.target.value && runScript(e.target.value)}>
                      <option value="">run…</option>
                      {scripts.map((s) => <option key={s.name} value={s.name}>{s.name}{s.running ? " (running)" : ""}</option>)}
                    </select>
                  )}
                  <button disabled={!live.length} title="Stop running scripts" onClick={stopScripts}>■ stop</button>
                </span>
              );
            })()}
            <select value={editor} title="Editor" onChange={(e) => setPrefs({ editor: e.target.value as Prefs["editor"] })}>
              <option value="code">VS Code</option>
              <option value="zed">Zed</option>
              <option value="custom">custom</option>
            </select>
            <button title="Open the workspace in the editor" onClick={() => openEditor()}>open in editor</button>
          </div>
        )}
        {view === "chat" && (cur ? (
          <>
            <div className="chat" ref={chat} onScroll={(e) => {
              const c = e.currentTarget;
              stick.current = c.scrollHeight - c.scrollTop - c.clientHeight < 40;
            }}>
              {events.map((e) => <EventLine key={e.seq} e={e} pending={e === pending} approve={approve} />)}
            </div>
            <textarea ref={input} className="input" rows={Math.min(8, text.split("\n").length)} value={text}
              placeholder={pending ? "y / n / a to answer the approval, or type a message" : "message (Enter send, Shift+Enter newline)"}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }} />
          </>
        ) : (
          <div className="empty dim">
            {wsRow
              ? <>No chat in {wsRow.ws.name}. <button onClick={newChat}>+ chat</button> <kbd>⌘N</kbd></>
              : <>Pick a workspace, or <button onClick={() => setOverlay({ k: "project" })}>+ project</button></>}
          </div>
        ))}
        <div className="terms" style={{ display: activeTab ? "flex" : "none" }}>
          {tabs.map((t) => (
            <Term key={t.id} client={client} host={t.host} argv={t.argv} active={t === activeTab}
              onExit={(code) => (patchTab(t.id, { note: t.note ?? `exited ${code}` }), t.onExit?.(code))} />
          ))}
          {activeTab?.note && <div className="note">{activeTab.note}</div>}
        </div>
        <div className="keys dim">⌘, settings · ⌘K find · ⌘N new chat · ⌘I import · ⌘D panel · ⌘T shell · ⌘O native · ⌘. interrupt · ⌘⌫ remove · ⌥↑↓ switch · esc back</div>
      </main>

      {panel && wsRow && (
        <Panel client={client} host={wsRow.host.name} ws={wsRow.ws} chat={cur && { id: cur.session.id, k: cur.key }} tick={tick}
          tab={panel} setTab={setPanel} refresh={() => setTick((n) => n + 1)} editor={openEditor} close={() => setPanel(null)} />
      )}

      {overlay?.k === "fuzzy" && (() => {
        const m = matches(overlay.q);
        const idx = Math.min(overlay.idx, m.length - 1);
        const pick = (r?: Row) => (r && pickChat(r.host.name, r.session), setOverlay(null));
        return (
          <div className="modal-bg" onClick={() => setOverlay(null)}>
            <div className="modal" onClick={(e) => e.stopPropagation()}>
              <input autoFocus value={overlay.q} placeholder="find chat" onChange={(e) => setOverlay({ ...overlay, q: e.target.value, idx: 0 })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") pick(m[idx]);
                  else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                    e.preventDefault();
                    setOverlay({ ...overlay, idx: Math.max(0, idx + (e.key === "ArrowUp" ? -1 : 1)) });
                  }
                }} />
              {m.map((r, i) => (
                <div key={r.key} className={`row st-${r.session.status}${i === idx ? " sel" : ""}`} onClick={() => pick(r)}>
                  <span className="glyph">{GLYPH[r.session.status]}</span>
                  <span className="name"><span className="dim">{r.host.name}/{r.session.workspace.name}/</span>{r.session.id} {r.session.title}</span>
                </div>
              ))}
            </div>
          </div>
        );
      })()}
      {overlay?.k === "settings" && (
        <Settings client={client} init={overlay} close={() => setOverlay(null)} login={login}
          addHost={() => setOverlay({ k: "host", alias: "", log: "", busy: false })} />
      )}
      {overlay?.k === "confirm" && (
        <div className="modal-bg">
          <div className="modal" tabIndex={-1} ref={(el) => el?.focus()} onKeyDown={(e) => {
            if (e.key === "y" || e.key === "Enter") (run(overlay.act()), setOverlay(null));
            else if (e.key === "n") setOverlay(null);
          }}>
            <p>{overlay.text}</p>
            <div className="actions">
              <button className="danger" onClick={() => (run(overlay.act()), setOverlay(null))}>Remove <kbd>y</kbd></button>
              <button onClick={() => setOverlay(null)}>Cancel <kbd>n</kbd></button>
            </div>
          </div>
        </div>
      )}
      {overlay?.k === "project" && (
        <FormModal title="Add project" label="Add" close={close} submit={async (v) => {
          const p = await call(v.host!, "project.add", { path: v.path! });
          let ws = (await call(v.host!, "workspace.list", { project: p.id }))[0];
          // A plain folder has exactly one workspace: the folder itself.
          if (!ws && !p.git) ws = await call(v.host!, "workspace.create", { project: p.id, mode: "folder" });
          if (ws) pickWs(v.host!, ws.id);
          else return { k: "workspace", host: v.host!, project: p, mode: "worktree" };
        }}>
          <label>host {sel("host", hostNames, wsRow && hostNames.includes(wsRow.host.name) ? wsRow.host.name : hostNames[0])}</label>
          <label>path <input name="path" required autoFocus placeholder="/path/to/repo or folder" /></label>
        </FormModal>
      )}
      {overlay?.k === "workspace" && (() => {
        const { host, project: p, mode } = overlay;
        const hasFolder = state.hosts.find((h) => h.name === host)?.workspaces.some((w) => w.projectId === p.id && w.mode === "folder");
        return (
          <FormModal title={`New workspace in ${p.name}`} label="Create" close={close} submit={async (v) => {
            const w = await call(host, "workspace.create", { project: p.id, mode, ...(v.name && { name: v.name }), ...(mode === "worktree" && v.branch && { branch: v.branch }) });
            pickWs(host, w.id);
          }}>
            <label>mode
              <select value={mode} onChange={(e) => setOverlay({ ...overlay, mode: e.target.value as WorkspaceMode })}>
                {p.git && <option value="worktree">worktree (own branch)</option>}
                <option value="folder" disabled={hasFolder}>folder (project dir){hasFolder ? " — exists" : ""}</option>
              </select>
            </label>
            <label>name <input name="name" autoFocus placeholder={mode === "folder" ? p.name : "optional"} /></label>
            {mode === "worktree" && <label>branch <input name="branch" placeholder="duckdock/<name>" /></label>}
          </FormModal>
        );
      })()}
      {overlay?.k === "chat" && wsRow && (
        <FormModal title={`New chat in ${wsRow.ws.name}`} label="Start" close={close} submit={async (v) => {
          const s = await call(wsRow.host.name, "session.create", {
            workspace: wsRow.ws.id, agent: v.agent as AgentKind, permission: v.permission as PermissionMode, ...(v.prompt && { prompt: v.prompt }),
          });
          pickChat(wsRow.host.name, s);
        }}>
          <label>agent {sel("agent", ["claude", "codex"], cur?.session.agent ?? "claude")}</label>
          <label>permission {sel("permission", ["bypass", "ask"], "bypass")}</label>
          <label>prompt <textarea name="prompt" rows={3} autoFocus placeholder="optional first message" /></label>
        </FormModal>
      )}
      {overlay?.k === "import" && (
        <FormModal title="Import agent session" label="Import" close={close} submit={async (v) => {
          const s = await call(v.host!, "session.import", { agent: v.agent as AgentKind, permission: v.permission as PermissionMode, agentSessionId: v.id! });
          pickChat(v.host!, s);
        }}>
          <label>host {sel("host", hostNames, wsRow && hostNames.includes(wsRow.host.name) ? wsRow.host.name : hostNames[0])}</label>
          <label>agent {sel("agent", ["claude", "codex"], "claude")}</label>
          <label>session id <input name="id" required autoFocus placeholder="agent session id" /></label>
          <label>permission {sel("permission", ["bypass", "ask"], "bypass")}</label>
        </FormModal>
      )}
      {overlay?.k === "host" && (
        <div className="modal-bg">
          <form className="modal" onSubmit={(e) => {
            e.preventDefault();
            const o = { ...overlay, busy: true, log: "" };
            setOverlay(o);
            const log = (s: string) => setOverlay((x) => (x?.k === "host" ? { ...x, log: x.log + s + (s.endsWith("\n") ? "" : "\n") } : x));
            client.addHost(o.alias.trim(), log).then(
              () => setOverlay(null),
              (err) => (log(`✕ ${err?.message ?? err}`), setOverlay((x) => (x?.k === "host" ? { ...x, busy: false } : x))),
            );
          }}>
            <label>ssh alias <input autoFocus value={overlay.alias} disabled={overlay.busy} onChange={(e) => setOverlay({ ...overlay, alias: e.target.value })} /></label>
            {overlay.log && <pre className="log">{overlay.log}</pre>}
            <div className="actions">
              <button type="submit" disabled={overlay.busy || !overlay.alias.trim()}>{overlay.busy ? "deploying…" : "Add host"}</button>
              <button type="button" disabled={overlay.busy} onClick={() => setOverlay(null)}>Cancel</button>
            </div>
          </form>
        </div>
      )}
      {state.notice && <div className={`toast${state.notice.startsWith("✕") ? " bad" : ""}`} onClick={() => notify("")}>{state.notice}</div>}
    </div>
  );
}

const root = createRoot(document.getElementById("root")!);
endpoint().then(
  ({ port, token }) => {
    const client = createWsClient(`ws://127.0.0.1:${port}/?token=${token}`);
    client.ready.catch(() => client.reconnect()); // serve not up yet: keep retrying
    connect(client);
    root.render(<App client={client} />);
  },
  (e) => root.render(<div className="pad err">cannot find duckdock serve: {String(e?.message ?? e)}</div>),
);
