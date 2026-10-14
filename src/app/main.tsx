/** @jsxImportSource react */
// Desktop app UI (Tauri webview, or a browser in dev). Talks only to `duckdock serve` through ws.ts;
// state lives in the TUI's store. Keys: ⌘/Ctrl outside a terminal, ⌘ only inside one.
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { connect, fuzzy, getVersion, key, notify, pendingApproval, rows, select, selectedRow, state, subscribe, summary, type Key } from "../client/store.ts";
import { createWsClient } from "../client/ws.ts";
import type { ApprovalDecision, Session, SessionEvent, SessionStatus } from "../protocol.ts";
import { Term } from "./term.tsx";

const DiffView = lazy(() => import("./diff.tsx"));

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

// Desktop notification for live approval requests / turn ends the user isn't looking at (no-op in a browser).
function onAttention(row: Row, kind: "approval_request" | "turn_end") {
  const title = `${row.session.id} · ${row.host.name}`;
  const body = kind === "approval_request" ? "needs approval" : "turn finished";
  (window as any).__TAURI_INTERNALS__?.invoke("notify", { title, body }).catch(() => {});
}

const GLYPH: Record<SessionStatus, string> = { working: "●", "needs-approval": "◐", idle: "○", error: "✕", released: "◌" };

interface Tab { id: number; k: Key; host: string; title: string; argv: string[]; note?: string; onExit?: (code: number) => void }
type Overlay =
  | { k: "fuzzy"; q: string; idx: number }
  | { k: "confirm"; text: string; act: () => Promise<unknown> }
  | { k: "host"; alias: string; log: string; busy: boolean };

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

function SessionForm({ kind, cur, onCancel, onSubmit }: {
  kind: "new" | "import";
  cur: Row | undefined;
  onCancel: () => void;
  onSubmit: (v: Record<string, string>) => Promise<void>;
}) {
  const hosts = state.hosts.filter((h) => h.connected).map((h) => h.name);
  const [busy, setBusy] = useState(false);
  const sel = (name: string, choices: string[], def?: string) => (
    <select name={name} defaultValue={def}>{choices.map((c) => <option key={c}>{c}</option>)}</select>
  );
  const host = sel("host", hosts, cur && hosts.includes(cur.host.name) ? cur.host.name : hosts[0]);
  const agent = sel("agent", ["claude", "codex"], cur?.session.agent ?? "claude");
  const permission = sel("permission", ["bypass", "ask"], "bypass");
  return (
    <form className="form" onSubmit={(e) => {
      e.preventDefault();
      setBusy(true);
      run(onSubmit(Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>)).finally(() => setBusy(false));
    }}>
      <h2>{kind === "new" ? "New session" : "Import session"}</h2>
      <label>host {host}</label>
      {kind === "new" ? (
        <>
          <label>path <input name="path" required autoFocus defaultValue={cur?.session.workspace.repoPath ?? ""} placeholder="/path/to/repo" /></label>
          <label>agent {agent}</label>
          <label>workspace {sel("mode", ["worktree", "folder"])}</label>
          <label>permission {permission}</label>
          <label>branch <input name="branch" placeholder="dd/<id> by default" /></label>
          <label>prompt <textarea name="prompt" rows={3} /></label>
        </>
      ) : (
        <>
          <label>agent {agent}</label>
          <label>session id <input name="id" required autoFocus placeholder="agent session id" /></label>
          <label>permission {permission}</label>
        </>
      )}
      <div className="actions">
        <button type="submit" disabled={busy || !hosts.length}>{busy ? "…" : kind === "new" ? "Create" : "Import"}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function App({ client }: { client: Client }) {
  useSyncExternalStore(subscribe, getVersion);
  const [view, setView] = useState<string>("chat"); // chat | diff | new | import | t<id>
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [text, setText] = useState("");
  const nextTab = useRef(1);
  const chat = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const cur = selectedRow();
  const pending = cur && pendingApproval(cur.key);
  const events = cur ? state.events.get(cur.key) ?? [] : [];
  const call: Client["call"] = (h, m, p) => client.call(h, m, p);
  const toChat = () => setView("chat");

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
      if (u.type !== "event" || (u.event.type !== "approval_request" && u.event.type !== "turn_end")) return;
      const k = key(u.host, u.event.session);
      const row = rows().find((r) => r.key === k);
      if (row && (k !== state.selected || !document.hasFocus())) onAttention(row, u.event.type);
    });
    return () => void off();
  }, []);

  const approve = (d: ApprovalDecision) => cur && pending && run(call(cur.host.name, "session.approve", { session: cur.session.id, id: pending.id, decision: d }));
  const matches = (q: string) => rows().filter((x) => fuzzy(q.toLowerCase(), `${x.host.name} ${x.session.id} ${x.session.title}`));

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

  async function submitForm(kind: "new" | "import", v: Record<string, string>) {
    const g = (k: string) => v[k]?.trim() ?? "";
    const agent = g("agent") as "claude" | "codex";
    const permission = g("permission") as "bypass" | "ask";
    const s: Session = kind === "new"
      ? await call(g("host"), "session.create", {
          agent, permission, path: g("path"), mode: g("mode") as "worktree" | "folder",
          ...(g("branch") && { branch: g("branch") }), ...(g("prompt") && { prompt: g("prompt") }),
        })
      : await call(g("host"), "session.import", { agent, permission, agentSessionId: g("id") });
    toChat();
    select(key(g("host"), s.id));
  }

  function remove() {
    if (!cur) return;
    const { host, session: s } = cur;
    setOverlay({ k: "confirm", text: `Remove session ${s.id} (${s.title})?`, act: () => call(host.name, "session.remove", { session: s.id }) });
  }

  function send() {
    if (!cur || !text.trim()) return;
    run(call(cur.host.name, "session.send", { session: cur.session.id, text }));
    setText("");
  }

  const actions: Record<string, () => void> = {
    k: () => setOverlay({ k: "fuzzy", q: "", idx: 0 }),
    n: () => setView("new"),
    i: () => setView("import"),
    d: () => cur && setView("diff"),
    t: shell,
    o: () => run(native()),
    ".": () => cur && run(call(cur.host.name, "session.interrupt", { session: cur.session.id })),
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
        select(all[(i + all.length) % all.length]?.key);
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

  const ws = cur?.session.workspace;
  const activeTab = tabs.find((t) => view === `t${t.id}`);

  return (
    <div className="app">
      <aside className="side">
        <div className="side-head">
          <b>duckdock</b>
          <button title="New session (⌘N)" onClick={() => setView("new")}>+ new</button>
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
              {h.sessions.map((s) => {
                const k = key(h.name, s.id);
                const unread = state.unread.get(k);
                return (
                  <div key={k} className={`row st-${s.status}${k === state.selected ? " sel" : ""}`} onClick={() => select(k)} title={`${s.status} · ${s.workspace.dir}`}>
                    <span className="glyph">{GLYPH[s.status]}</span>
                    <span className="name"><span className="sid">{s.id}</span> {s.title}</span>
                    {unread ? <span className="badge">{unread}</span> : null}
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
            <button className={view === "chat" ? "on" : ""} onClick={toChat}>{cur ? `${cur.session.id} · ${cur.host.name} · ${cur.session.agent}` : "no session"}</button>
            <button className={view === "diff" ? "on" : ""} disabled={!cur} onClick={() => setView("diff")}>diff</button>
            {tabs.map((t) => (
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
            <button title="Import (⌘I)" onClick={() => setView("import")}>import</button>
            <button disabled={!cur} title="Remove session (⌘⌫)" onClick={remove}>remove</button>
          </div>
        </div>
        {!client.connected() && <div className="banner">serve disconnected — reconnecting…</div>}

        {(view === "new" || view === "import") && (
          <SessionForm key={view} kind={view} cur={cur} onCancel={toChat} onSubmit={(v) => submitForm(view as "new", v)} />
        )}
        {view === "diff" && cur && (
          <Suspense fallback={<div className="dim pad">loading diff…</div>}>
            <DiffView key={cur.key} client={client} host={cur.host.name} session={cur.session.id} k={cur.key} />
          </Suspense>
        )}
        {view === "chat" && (
          <>
            <div className="sub dim">{ws ? `${ws.branch ?? ws.mode} · ${ws.dir} · ${cur!.session.permission}` : ""}</div>
            <div className="chat" ref={chat} onScroll={(e) => {
              const c = e.currentTarget;
              stick.current = c.scrollHeight - c.scrollTop - c.clientHeight < 40;
            }}>
              {events.map((e) => <EventLine key={e.seq} e={e} pending={e === pending} approve={approve} />)}
            </div>
            <textarea ref={input} className="input" rows={Math.min(8, text.split("\n").length)} value={text} disabled={!cur}
              placeholder={pending ? "y / n / a to answer the approval, or type a message" : "message (Enter send, Shift+Enter newline)"}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }} />
          </>
        )}
        <div className="terms" style={{ display: activeTab ? "flex" : "none" }}>
          {tabs.map((t) => (
            <Term key={t.id} client={client} host={t.host} argv={t.argv} active={t === activeTab}
              onExit={(code) => (patchTab(t.id, { note: t.note ?? `exited ${code}` }), t.onExit?.(code))} />
          ))}
          {activeTab?.note && <div className="note">{activeTab.note}</div>}
        </div>
        <div className="keys dim">⌘K find · ⌘N new · ⌘I import · ⌘D diff · ⌘T shell · ⌘O native · ⌘. interrupt · ⌘⌫ remove · ⌥↑↓ switch · esc back</div>
      </main>

      {overlay?.k === "fuzzy" && (() => {
        const m = matches(overlay.q);
        const idx = Math.min(overlay.idx, m.length - 1);
        const pick = (r?: Row) => (r && select(r.key), setOverlay(null), toChat());
        return (
          <div className="modal-bg" onClick={() => setOverlay(null)}>
            <div className="modal" onClick={(e) => e.stopPropagation()}>
              <input autoFocus value={overlay.q} placeholder="find session" onChange={(e) => setOverlay({ ...overlay, q: e.target.value, idx: 0 })}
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
                  <span className="name"><span className="dim">{r.host.name}/</span>{r.session.id} {r.session.title}</span>
                </div>
              ))}
            </div>
          </div>
        );
      })()}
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
