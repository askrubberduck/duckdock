import { createCliRenderer, pathToFiletype, SyntaxStyle, type InputRenderable, type KeyEvent } from "@opentui/core";
import { createRoot, useKeyboard, useRenderer } from "@opentui/react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Client } from "../client/types.ts";
import { nativeCmd } from "../client/native.ts";
import { AGENTS, type AgentKind, type ApprovalDecision, type ScriptState, type SettingsView, type TrustMode } from "../protocol.ts";
import { ANSI, changed, connect, fuzzy, getVersion, newChat, notify, pendingApproval, rows, select, selectedRow, state, subscribe, tail } from "../client/store.ts";
import { langOf, setLang, t, tn } from "../i18n/index.ts";
import { C, EventLine, Form, navKeys, Scripts, SessionList, Trust, wsKey, type Field } from "./views.tsx";

const NEW = () => t("tui.new");

type Mode =
  | { k: "chat" }
  | { k: "fuzzy"; idx: number }
  | { k: "form"; kind: "new" | "import"; values: Record<string, string>; focus: number }
  | { k: "diff"; files: string[]; idx: number; turn: number | undefined }
  | { k: "confirm"; text: string; act: () => Promise<unknown> }
  // idx 0 is setup, then list[idx - 1].
  | { k: "scripts"; host: string; ws: string; list: ScriptState[] | null; err: string; idx: number }
  | { k: "trust"; host: string; project: string; v: SettingsView | null; ask?: { text: string; act: () => Promise<unknown> } };

function App({ client }: { client: Client }) {
  useSyncExternalStore(subscribe, getVersion);
  const r = useRenderer();
  const [mode, setMode] = useState<Mode>({ k: "chat" });
  const [text, setText] = useState("");
  const inputRef = useRef<InputRenderable>(null);
  // A chat-less workspace row (wsKey) when one is selected; otherwise the selected chat.
  const [pick, setPick] = useState<string | null>(null);
  const picked = pick ? state.hosts.flatMap((h) => h.workspaces.filter((w) => wsKey(h.name, w.id) === pick).map((w) => ({ host: h.name, w })))[0] : undefined;
  const cur = picked ? undefined : selectedRow();
  const curWs = picked ?? (cur && { host: cur.host.name, w: cur.session.workspace });
  const pending = cur && pendingApproval(cur.key);
  const [logs, setLogs] = useState<Record<string, string>>({});
  // Diff highlighting: OpenTUI's bundled tree-sitter grammars (js/ts/tsx/markdown/zig); other files get +/- colors only.
  const syntax = useMemo(() => SyntaxStyle.fromStyles({
    default: { fg: C.text }, keyword: { fg: "#cba6f7" }, string: { fg: C.ok }, comment: { fg: C.dim, italic: true }, number: { fg: "#fab387" },
    boolean: { fg: "#fab387" }, constant: { fg: "#fab387" }, function: { fg: C.accent }, type: { fg: C.warn }, operator: { fg: "#89dceb" },
  }, r.nativeScene), [r]);

  const run = (p: Promise<unknown>) => p.catch((e) => notify(`✕ ${e?.message ?? e}`));
  const call: Client["call"] = (host, m, p) => client.call(host, m, p);
  const matches = () => rows().filter((x) => fuzzy(text.toLowerCase(), `${x.host.name} ${x.session.id} ${x.session.title}`));
  const toChat = () => { setMode({ k: "chat" }); setText(""); };
  const findWs = (host: string, id: string) => state.hosts.find((h) => h.name === host)?.workspaces.find((w) => w.id === id);
  const findProject = (host: string, id: string) => state.hosts.find((h) => h.name === host)?.projects.find((p) => p.id === id);

  // An untrusted project file etc. lists nothing; the error is shown in place of the run scripts.
  const loadScripts = (host: string, ws: string) => call(host, "script.list", { workspace: ws }).then(
    (r) => setMode((m) => (m.k === "scripts" && m.ws === ws ? { ...m, list: r.run, err: "" } : m)),
    (e) => setMode((m) => (m.k === "scripts" && m.ws === ws ? { ...m, list: [], err: String(e?.message ?? e) } : m)));
  const loadTrust = (host: string, project: string) => call(host, "settings.get", { project })
    .then((v) => setMode((m) => (m.k === "trust" && m.project === project ? { ...m, v, ask: undefined } : m)));

  // Live script output; the log fetched on selecting a script replaces what streamed in before it.
  const sw = mode.k === "scripts" ? `${mode.host}/${mode.ws}` : "";
  const scriptName = mode.k === "scripts" ? (mode.idx ? mode.list?.[mode.idx - 1]?.name : "setup") : undefined;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  useEffect(() => {
    if (mode.k !== "scripts") return;
    const { host, ws } = mode;
    setLogs({});
    return client.on((u) => {
      if ((u.type !== "script" && u.type !== "scriptExit") || u.host !== host || u.workspace !== ws) return;
      if (u.type === "scriptExit") return void loadScripts(host, ws);
      setLogs((l) => ({ ...l, [u.name]: tail((l[u.name] ?? "") + u.chunk.replace(ANSI, "")) }));
      // Started elsewhere (web app, another TUI): re-list so it shows as running and can be stopped.
      const m = modeRef.current;
      if (m.k === "scripts" && m.list && u.name !== "setup" && u.name !== "teardown" && !m.list.some((x) => x.name === u.name && x.running)) void loadScripts(host, ws);
    });
  }, [sw]);
  // The workspace or project went away (removed, host disconnected): back to the chat.
  useEffect(() => {
    if ((mode.k === "scripts" && !findWs(mode.host, mode.ws)) || (mode.k === "trust" && !findProject(mode.host, mode.project))) toChat();
  });
  useEffect(() => {
    if (mode.k !== "scripts" || !scriptName) return;
    let live = true;
    call(mode.host, "script.log", { workspace: mode.ws, name: scriptName })
      .then((x) => live && setLogs((l) => ({ ...l, [scriptName]: tail(x.text.replace(ANSI, "")) })), () => {});
    return () => void (live = false);
  }, [sw, scriptName]);

  async function suspended(fn: () => Promise<unknown>) {
    r.suspend();
    try { await fn(); } finally { r.resume(); }
  }

  async function openDiff(turn: number | undefined, idx = 0) {
    if (!cur) return;
    const { patch } = await call(cur.host.name, "workspace.diff", { id: cur.session.workspace.id, sessionId: cur.session.id, turn });
    const files = patch.split(/^(?=diff --git )/m).filter((f) => f.trim());
    setMode({ k: "diff", files, idx: Math.min(idx, Math.max(files.length - 1, 0)), turn });
  }

  async function native() {
    if (!cur) return;
    const { host: { name: host }, session: s } = cur;
    const rel = await call(host, "session.release", { session: s.id });
    // Reclaim only once the native tmux session is gone; a detach keeps it released (^o reattaches).
    let gone = true;
    try {
      if (!rel.agentSessionId) throw new Error(t("err.noAgentSession"));
      const cmd = nativeCmd(s.agent, rel.agentSessionId);
      const name = `dd-${s.id}-native`;
      await suspended(async () => {
        await client.interactive(host, ["tmux", "new", "-A", "-s", name, "-c", rel.dir, ...cmd]);
        gone = (await client.interactive(host, ["tmux", "has-session", "-t", name])) === 1;
      });
    } finally {
      if (gone) await call(host, "session.reclaim", { session: s.id });
      else notify(t("tui.nativeDetached", { id: s.id }));
    }
  }

  const connectedHosts = () => state.hosts.filter((h) => h.connected).map((h) => h.name);
  function wsChoices(host: string) {
    const h = state.hosts.find((x) => x.name === host);
    return (h?.workspaces ?? []).map((w) => ({ id: w.id, label: `${h!.projects.find((p) => p.id === w.projectId)?.name ?? "?"}/${w.name}` }));
  }
  const defaultWs = (host: string) =>
    wsChoices(host).find((c) => curWs?.host === host && c.id === curWs.w.id)?.label ?? wsChoices(host)[0]?.label ?? NEW();

  function formFields(m: Extract<Mode, { k: "form" }>): Field[] {
    const host = { key: "host", label: t("common.host"), choices: connectedHosts() };
    const agent = { key: "agent", label: t("common.agent"), choices: [...AGENTS] };
    const permission = { key: "permission", label: t("common.permission"), choices: [t("common.default"), "bypass", "ask"] }; // default: omitted, hostd decides
    if (m.kind === "import") return [host, agent, { key: "id", label: t("common.sessionId") }, permission];
    const fresh = m.values.workspace === NEW()
      ? [{ key: "path", label: t("common.path") }, { key: "mode", label: t("common.mode"), choices: ["worktree", "folder"] }, { key: "branch", label: t("common.branch") }]
      : [];
    return [host, { key: "workspace", label: t("common.workspace"), choices: [...wsChoices(m.values.host ?? "").map((c) => c.label), NEW()] }, ...fresh, agent, permission, { key: "prompt", label: t("common.prompt") }];
  }

  function openForm(kind: "new" | "import") {
    const hosts = connectedHosts();
    const host = curWs && hosts.includes(curWs.host) ? curWs.host : hosts[0] ?? "";
    const values = { host, workspace: defaultWs(host), agent: cur?.session.agent ?? "claude", mode: "worktree", permission: t("common.default"), path: curWs?.w.repoPath ?? "" };
    const m = { k: "form" as const, kind, values, focus: 0 };
    setMode({ ...m, focus: formFields(m).findIndex((f) => !f.choices) });
  }

  async function submitForm(m: Extract<Mode, { k: "form" }>, values: Record<string, string>) {
    const v = (k: string) => values[k]?.trim() ?? "";
    const agent = v("agent") as AgentKind;
    const permission = v("permission") === "bypass" || v("permission") === "ask" ? { permission: v("permission") as "bypass" | "ask" } : {};
    const prompt = v("prompt") ? { prompt: v("prompt") } : {};
    let s;
    if (m.kind === "import") {
      if (!v("id")) throw new Error(t("tui.idRequired"));
      s = await call(v("host"), "session.import", { agent, ...permission, agentSessionId: v("id") });
    } else if (v("workspace") === NEW()) {
      if (!v("path")) throw new Error(t("tui.pathRequired"));
      s = await newChat(client, v("host"), { agent, ...permission, path: v("path"), mode: v("mode") as "worktree" | "folder", ...(v("branch") && { branch: v("branch") }), ...prompt });
    } else {
      const ws = wsChoices(v("host")).find((c) => c.label === v("workspace"));
      if (!ws) throw new Error(t("tui.pickWs"));
      s = await call(v("host"), "session.create", { workspace: ws.id, agent, ...permission, ...prompt });
    }
    toChat();
    setPick(null);
    select(`${v("host")}/${s.id}`);
  }

  function handle(k: KeyEvent): boolean {
    if (k.ctrl && k.name === "q") { r.destroy(); process.exit(0); }
    if (mode.k === "diff") {
      if (k.name === "escape") setMode({ k: "chat" });
      else if (k.name === "up" || k.name === "down") setMode({ ...mode, idx: (mode.idx + (k.name === "up" ? -1 : 1) + mode.files.length) % Math.max(mode.files.length, 1) });
      else if ((k.name === "left" || k.name === "right") && cur) {
        // Cycle: branch, turn 1..N (N = last finished turn).
        const last = state.events.get(cur.key)?.findLast((e) => e.type === "turn_end");
        const opts = [undefined, ...Array.from({ length: last?.type === "turn_end" ? last.turn : 0 }, (_, i) => i + 1)];
        const i = opts.indexOf(mode.turn) + (k.name === "left" ? -1 : 1);
        run(openDiff(opts[(i + opts.length) % opts.length], mode.idx));
      } else return false;
      return true;
    }
    if (mode.k === "form") {
      const fields = formFields(mode);
      const f = fields[Math.min(mode.focus, fields.length - 1)]!;
      if (k.name === "escape") toChat();
      else if (k.name === "tab" || k.name === "up" || k.name === "down") {
        const d = k.name === "up" || (k.name === "tab" && k.shift) ? -1 : 1;
        setMode({ ...mode, focus: (mode.focus + d + fields.length) % fields.length });
      } else if (f.choices && (k.name === "left" || k.name === "right")) {
        const i = f.choices.indexOf(mode.values[f.key] ?? "") + (k.name === "left" ? -1 : 1);
        const c = f.choices[(i + f.choices.length) % f.choices.length]!;
        setMode({ ...mode, values: { ...mode.values, [f.key]: c, ...(f.key === "host" && { workspace: defaultWs(c) }) } });
      } else if (f.choices && (k.name === "return" || k.name === "enter")) run(submitForm(mode, mode.values));
      else return false;
      return true;
    }
    if (mode.k === "confirm") {
      if (k.name === "y") run(mode.act());
      setMode({ k: "chat" });
      return true;
    }
    if (mode.k === "scripts") {
      const s = mode.idx ? mode.list?.[mode.idx - 1] : undefined;
      const n = 1 + (mode.list?.length ?? 0);
      const { host, ws } = mode;
      if (k.ctrl || k.meta) return false;
      if (k.name === "escape") toChat();
      else if (k.name === "up" || k.name === "down") setMode({ ...mode, idx: (mode.idx + (k.name === "up" ? -1 : 1) + n) % n });
      else if ((k.name === "return" || k.name === "enter") && s) run(call(host, "script.run", { workspace: ws, name: s.name }).then(() => loadScripts(host, ws)));
      else if (k.name === "s" && s?.running) run(call(host, "script.stop", { workspace: ws, name: s.name }).then(() => loadScripts(host, ws)));
      else return false;
      return true;
    }
    if (mode.k === "trust") {
      const { host, project, v, ask } = mode;
      const p = findProject(host, project);
      const setTrust = (m: TrustMode) => () => call(host, "project.setTrust", { project, mode: m });
      if (k.ctrl || k.meta) return false;
      if (ask) {
        setMode({ ...mode, ask: undefined });
        // Reload either way: a refusal (file changed since shown) must show the current file, not the stale hash.
        if (k.name === "y") run(ask.act().finally(() => loadTrust(host, project)));
      } else if (k.name === "escape") toChat();
      else if (k.name === "a" || k.name === "u") run(setTrust(k.name === "a" ? "ask" : "unsafe")().then(() => loadTrust(host, project)));
      else if (k.name === "t" && p?.trustMode !== "trusted") setMode({ ...mode, ask: { text: t("tui.setTrusted", { name: p?.name ?? "" }), act: setTrust("trusted") } });
      else if (k.name === "return" || k.name === "enter") {
        const tr = v?.trust;
        if (p?.trustMode !== "ask" || !tr?.hash || tr.state === "trusted" || v?.error) notify(t("tui.nothingToApprove"));
        else setMode({ ...mode, ask: { text: t("tui.approveFile", { name: p.name, hash: tr.hash.slice(0, 12) }), act: () => call(host, "settings.trust", { project, hash: tr.hash! }) } });
      } else return false;
      return true;
    }
    if (mode.k === "fuzzy") {
      if (k.name === "escape") toChat();
      else if (k.name === "up" || k.name === "down") setMode({ k: "fuzzy", idx: Math.max(0, mode.idx + (k.name === "up" ? -1 : 1)) });
      else return false;
      return true;
    }
    // chat
    if (k.name === "up" || k.name === "down") {
      const all = navKeys();
      const i = all.indexOf((picked ? pick : state.selected) ?? "") + (k.name === "up" ? -1 : 1);
      const next = all[(i + all.length) % all.length];
      setPick(next?.startsWith("ws:") ? next : null);
      if (!next?.startsWith("ws:")) select(next);
      return true;
    }
    if (pending && cur && text === "" && !k.ctrl && !k.meta && ["y", "n", "a"].includes(k.name)) {
      const decision: ApprovalDecision = k.name === "y" ? "allow" : k.name === "n" ? "deny" : "always";
      run(call(cur.host.name, "session.approve", { session: cur.session.id, id: pending.id, decision }));
      return true;
    }
    if (!k.ctrl) return false;
    switch (k.name) {
      case "k": setMode({ k: "fuzzy", idx: 0 }); setText(""); break;
      case "n": openForm("new"); break;
      case "g": openForm("import"); break;
      case "d": run(openDiff(undefined)); break;
      case "t":
        if (cur) run(suspended(() => client.interactive(cur.host.name, ["tmux", "new", "-A", "-s", `dd-${cur.session.id}`, "-c", cur.session.workspace.dir])));
        break;
      case "o": run(native()); break;
      case "s":
        if (!curWs) break;
        setMode({ k: "scripts", host: curWs.host, ws: curWs.w.id, list: null, err: "", idx: 0 });
        run(loadScripts(curWs.host, curWs.w.id));
        break;
      case "p":
        if (!curWs) break;
        setMode({ k: "trust", host: curWs.host, project: curWs.w.projectId, v: null });
        run(loadTrust(curWs.host, curWs.w.projectId));
        break;
      case "c": if (cur) run(call(cur.host.name, "session.interrupt", { session: cur.session.id })); break;
      case "x": {
        if (!cur) break;
        const { host, session: s } = cur;
        setMode({ k: "confirm", text: t("tui.removeChat", { id: s.id, title: s.title }), act: () => call(host.name, "session.remove", { session: s.id }) });
        break;
      }
      case "r": {
        if (!curWs) break;
        const { host, w } = curWs;
        const n = state.hosts.find((h) => h.name === host)?.sessions.filter((s) => s.workspace.id === w.id).length ?? 0;
        const text = (n ? tn("tui.removeWsChats", n, { name: w.name }) : t("tui.removeWs", { name: w.name })) + (w.mode === "worktree" ? t("tui.removeWsTree", { dir: w.dir }) : "");
        setMode({ k: "confirm", text, act: () => call(host, "workspace.remove", { id: w.id }).then(() => setPick(null)) });
        break;
      }
      default: return false;
    }
    return true;
  }

  useKeyboard((k) => {
    if (state.notice) { state.notice = ""; changed(); }
    if (handle(k)) k.preventDefault();
  });

  function submit(value: string) {
    if (mode.k === "fuzzy") {
      const m = matches();
      setPick(null);
      select(m[Math.min(mode.idx, m.length - 1)]?.key);
      return toChat();
    }
    if (!value.trim() || !cur) return;
    setText("");
    if (inputRef.current) inputRef.current.value = ""; // pasted text never reached onInput, so setText("") alone may not re-render
    run(call(cur.host.name, "session.send", { session: cur.session.id, text: value }));
  }

  if (mode.k === "diff") {
    const file = mode.files[mode.idx] ?? "";
    return (
      <box flexDirection="column" width="100%" height="100%">
        <box flexDirection="row" flexGrow={1}>
          <box border title={mode.turn === undefined ? t("tui.diffBranch") : t("tui.diffTurn", { n: mode.turn })} width={32} flexDirection="column">
            {mode.files.length ? mode.files.map((f, i) => (
              <text key={i} fg={i === mode.idx ? C.accent : C.text} bg={i === mode.idx ? C.selBg : undefined} wrapMode="none">
                {f.match(/^diff --git a\/\S+ b\/(\S+)/)?.[1] ?? "?"}
              </text>
            )) : <text fg={C.dim}>{t("diff.noChanges")}</text>}
          </box>
          <box border flexGrow={1}>
            <diff key={`${mode.turn}-${mode.idx}`} diff={file} view="unified" showLineNumbers flexGrow={1}
              filetype={pathToFiletype(file.match(/^diff --git a\/\S+ b\/(\S+)/)?.[1] ?? "")} syntaxStyle={syntax} />
          </box>
        </box>
        <text fg={state.notice ? C.err : C.dim}>{state.notice || t("tui.diffKeys")}</text>
      </box>
    );
  }

  const fz = mode.k === "fuzzy" ? matches() : null;
  const ws = cur?.session.workspace;
  // the chat's own choice, else what its last turn reported
  const model = cur && (cur.session.model ?? state.events.get(cur.key)?.flatMap((e) => (e.type === "turn_end" && e.model ? [e.model] : [])).at(-1));
  const port = curWs?.w.port === undefined ? "" : ` · ${t("tui.port", { port: curWs.w.port })}`;
  const header = cur ? `${cur.session.id} · ${cur.host.name} · ${cur.session.agent}${model ? ` · ${model}` : ""} · ${ws?.branch ?? ws?.dir}${port}`
    : picked ? `${picked.w.name} · ${picked.host} · ${picked.w.branch ?? picked.w.dir}${port} · ${t("tui.noChats")}` : t("tui.noSession");
  const scriptsWs = mode.k === "scripts" ? findWs(mode.host, mode.ws) : undefined;
  const trustProject = mode.k === "trust" ? findProject(mode.host, mode.project) : undefined;
  const keys = mode.k === "scripts" ? t("tui.scriptsKeys") : mode.k === "trust" ? t("tui.trustKeys") : t("tui.keys");

  return (
    <box flexDirection="column" width="100%" height="100%">
      <box flexDirection="row" flexGrow={1}>
        <box border title={fz ? t("tui.find") : t("tui.sessions")} width={32}>
          <SessionList keys={fz?.map((x) => x.key)} highlight={fz && mode.k === "fuzzy" ? fz[Math.min(mode.idx, fz.length - 1)]?.key : picked ? pick : state.selected} />
        </box>
        <box flexDirection="column" flexGrow={1}>
          {mode.k === "form" ? (
            <Form
              title={mode.kind === "new" ? t("tui.newSession") : t("tui.importSession")}
              fields={formFields(mode)} values={mode.values} focus={mode.focus}
              onInput={(k, v) => setMode((m) => (m.k === "form" ? { ...m, values: { ...m.values, [k]: v } } : m))}
              onSubmit={(k, v) => run(submitForm(mode, { ...mode.values, [k]: v }))}
            />
          ) : mode.k === "scripts" && scriptsWs ? (
            <Scripts w={scriptsWs} list={mode.list} err={mode.err} idx={mode.idx} log={scriptName && logs[scriptName]} />
          ) : mode.k === "trust" && trustProject ? (
            <Trust p={trustProject} v={mode.v} ask={mode.ask?.text} />
          ) : (
            <>
              <box border title={header} flexGrow={1}>
                <scrollbox key={state.selected ?? ""} stickyScroll stickyStart="bottom" flexGrow={1}>
                  {(cur ? state.events.get(cur.key) ?? [] : []).map((e) => <EventLine key={e.seq} e={e} pending={e === pending} />)}
                </scrollbox>
              </box>
              {mode.k === "confirm" && <text fg={C.err}>{mode.text} y/n</text>}
              <box border height={3} title={fz ? t("tui.filter") : pending ? t("tui.approvalTitle") : t("tui.message")}>
                <input ref={inputRef} focused={mode.k === "chat" || mode.k === "fuzzy"} value={text} onInput={setText} onSubmit={(v: unknown) => submit(v as string)}
                  placeholder={fz ? t("tui.filterPlaceholder") : t("tui.messagePlaceholder")} />
              </box>
            </>
          )}
        </box>
      </box>
      <text fg={state.notice ? C.err : C.dim}>{state.notice || keys}</text>
    </box>
  );
}

// POSIX order: LC_ALL, then LC_MESSAGES, then LANG; DUCKDOCK_LANG overrides.
const env = process.env;
setLang(langOf(env.DUCKDOCK_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG));
let client: Client;
if (process.env.DUCKDOCK_MOCK) client = (await import("../client/mock.ts")).createMockClient();
else client = (await import("../client/conn.ts")).createClient(["local", ...(await import("../client/hosts.ts")).readHosts()]);
connect(client);
const renderer = await createCliRenderer({ exitOnCtrlC: false });
// OpenTUI only destroys itself on SIGHUP/SIGTERM; host connections would keep an orphan TUI alive.
renderer.on("destroy", () => process.exit(0));
createRoot(renderer).render(<App client={client} />);
