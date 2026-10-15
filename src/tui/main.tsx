import { createCliRenderer, decodePasteBytes, pathToFiletype, stripAnsiSequences, SyntaxStyle, type InputRenderable, type KeyEvent, type ScrollBoxRenderable } from "@opentui/core";
import { createRoot, useKeyboard, usePaste, useRenderer, useTerminalDimensions } from "@opentui/react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Client } from "../client/types.ts";
import { nativeCmd } from "../client/native.ts";
import { AGENTS, type AgentKind, type AgentUsage, type ApprovalDecision, type ScriptState, type SettingsView, type TrustMode } from "../protocol.ts";
import { ANSI, changed, connect, fuzzy, getVersion, key, newChat, notify, pendingApproval, rows, select, selectedRow, setupText, state, subscribe, tail, type Key } from "../client/store.ts";
import { langOf, setLang, t, tn } from "../i18n/index.ts";
import { answer, BURST, burst, cut, dispatch, fit, forCtx, keyId, keyOf, KEYS, layout, matches, SEP, shownKeys, showKey, SIDES, statusSegs, type Binding, type Screen, type Side } from "./keys.ts";
import { procStats } from "../hostd/proc.ts";
import { C, chatNear, chatRow, EventLine, Form, MenuList, Panel, Popup, scriptState, textRow, Trust, WsInfo, wsRows, type Field, type Row } from "./views.tsx";

procStats.onLost = () => {}; // stderr would garble the screen; procStats.polled still counts
const NEW = () => t("tui.new");

type Focus = Side | "main" | "composer";
// at: when the question opened (a y needs CONFIRM_DELAY after it).
type Ask = { text: string; act: () => Promise<unknown>; at: number };
type Pop =
  | { k: "menu"; kind: "help" | "log"; q: string; idx: number }
  | { k: "confirm"; text: string; act: () => Promise<unknown>; at: number }
  | { k: "form"; kind: "new" | "import"; values: Record<string, string>; focus: number }
  | { k: "trust"; host: string; project: string; ask?: Ask };
type DiffFile = { path: string; patch: string; added?: number; removed?: number };

// Activity log (@): every RPC this TUI made, with its host and outcome, and script exits.
const activity: string[] = [];
function logActivity(line: string) {
  activity.push(`${new Date().toTimeString().slice(0, 8)} ${line}`);
  if (activity.length > 500) activity.shift();
  changed();
}

// "p:host/projectId" or "w:host/workspaceId" (a workspaces panel row) -> what it points at.
function place(id: string | undefined) {
  if (!id) return;
  const i = id.lastIndexOf("/");
  const h = state.hosts.find((x) => x.name === id.slice(2, i));
  const w = id[0] === "w" ? h?.workspaces.find((x) => x.id === id.slice(i + 1)) : undefined;
  const p = h?.projects.find((x) => x.id === (w ? w.projectId : id.slice(i + 1)));
  return h && p ? { h, p, w } : undefined;
}
const wsId = (host: string, id: string) => `w:${host}/${id}`;
// Diff and script loads wait this long after the selection last changed.
const LOAD_DELAY = 150;
const ctxOf = (f: Focus) => (f === "composer" ? "chats" : f);

function App({ client }: { client: Client }) {
  useSyncExternalStore(subscribe, getVersion);
  const r = useRenderer();
  const { width: cols, height: lines } = useTerminalDimensions();
  // Refs mirror focus and pop at once, so keys arriving in one burst (before a render) see the latest.
  const [focus, setFocusState] = useState<Focus>("chats");
  const focusRef = useRef(focus);
  const setFocus = (f: Focus) => setFocusState((focusRef.current = f));
  // The side panel the main view follows (the focused one, or the last one before 0 or the composer).
  const [side, setSide] = useState<Side>("chats");
  const [screen, setScreen] = useState<Screen>(0);
  const [pop, setPopState] = useState<Pop | null>(null);
  const popRef = useRef(pop);
  const setPop = (p: Pop | null | ((m: Pop | null) => Pop | null)) => setPopState((popRef.current = typeof p === "function" ? p(popRef.current) : p));
  const [filter, setFilter] = useState<{ side: "ws" | "chats"; q: string; typing: boolean } | null>(null);
  // Composer text lives outside React state: typing must not re-render the transcript.
  const textRef = useRef("");
  const inputRef = useRef<InputRenderable>(null);
  const mainRef = useRef<ScrollBoxRenderable>(null);
  const [wsPick, setWsPickState] = useState<string | null>(null);
  const wsPickRef = useRef(wsPick);
  const setWsPick = (id: string | null) => setWsPickState((wsPickRef.current = id));
  const [turn, setTurn] = useState<number | undefined>();
  const [fileIdx, setFileIdx] = useState(0);
  const [diff, setDiff] = useState<{ for: string; files: DiffFile[] } | null>(null);
  // Index 0 is setup, then list[i - 1].
  const [scriptIdx, setScriptIdx] = useState(0);
  const [scripts, setScripts] = useState<{ for: string; list: ScriptState[] | null; err: string } | null>(null);
  const [logs, setLogs] = useState<Record<string, string>>({});
  const [trust, setTrust] = useState<{ for: string; v: SettingsView } | null>(null);
  // Diff highlighting: OpenTUI's bundled tree-sitter grammars (js/ts/tsx/markdown/zig); other files get +/- colors only.
  const syntax = useMemo(() => SyntaxStyle.fromStyles({
    default: { fg: C.text }, keyword: { fg: "#cba6f7" }, string: { fg: C.ok }, comment: { fg: C.dim, italic: true }, number: { fg: "#fab387" },
    boolean: { fg: "#fab387" }, constant: { fg: "#fab387" }, function: { fg: C.accent }, type: { fg: C.warn }, operator: { fg: "#89dceb" },
  }, r.nativeScene), [r]);

  const run = (p: Promise<unknown>) => p.catch((e) => notify(`✕ ${e?.message ?? e}`));
  const call: Client["call"] = (host, m, p) => client.call(host, m, p);
  const L = layout(cols, lines, screen, side);
  const view: Side = focus === "composer" ? "chats" : focus === "main" ? side : focus;
  // Changes and scripts load while their panel or the main view shows them.
  const visible = (s: Side) => s === view || (L.side > 0 && L.heights[SIDES.indexOf(s)]! > 1);

  // Selection: the workspaces row (picked, else the selected chat's workspace, else the first row) scopes
  // the chats panel; a chats filter searches every chat instead.
  const q = filter?.q.toLowerCase() ?? "";
  const wsList = wsRows(filter?.side === "ws" ? q : "");
  const wsIds = wsList.flatMap((x) => (x.id ? [x.id] : []));
  const sel = selectedRow();
  const selWs = sel && wsId(sel.host.name, sel.session.workspace.id);
  const wsCur = wsPick && wsIds.includes(wsPick) ? wsPick : selWs && wsIds.includes(selWs) ? selWs : wsIds[0];
  const at = place(wsCur);
  const chatKeys = (k: string | undefined): Key[] => {
    if (filter?.side === "chats") return rows().filter((x) => fuzzy(q, `${x.host.name} ${x.session.id} ${x.session.title}`)).map((x) => x.key);
    const p = place(k);
    return p ? p.h.sessions.filter((s) => (p.w ? s.workspace.id === p.w.id : s.workspace.projectId === p.p.id)).map((s) => key(p.h.name, s.id)) : [];
  };
  const chats = chatKeys(wsCur);
  const cur = sel && chats.includes(sel.key) ? sel : undefined;
  const pending = cur && pendingApproval(cur.key);
  // Plan limits of the chat's agent ("host/agent"), for the status bar: fetched on switching chats (hostd
  // caches 60 s), kept live by usage notifications.
  const [usage, setUsage] = useState<Record<string, AgentUsage>>({});
  const uKey = cur && `${cur.host.name}/${cur.session.agent}`;
  useEffect(() => {
    if (!cur) return;
    let live = true;
    call(cur.host.name, "agent.usage", { agent: cur.session.agent }).then((u) => live && setUsage((m) => ({ ...m, [uKey!]: u })), () => {});
    return () => void (live = false);
  }, [uKey]);
  useEffect(() => client.on((u) => void (u.type === "usage" && setUsage((m) => ({ ...m, [`${u.host}/${u.agent}`]: u.usage })))), []);
  const w = at?.w;
  // y/a/x answer it only while the main view shows the chat it waits in.
  const asking = !!pending && (view === "chats" || !at);

  // Changes: the workspace's branch diff, or the selected chat's turn N.
  const diffKey = w && visible("changes") ? `${at.h.name}/${w.id}/${turn === undefined || !cur ? "" : `${cur.session.id}#${turn}`}` : "";
  useEffect(() => {
    setFileIdx(0);
    if (!diffKey || !at || !w) return;
    let live = true;
    // Debounced: arrowing through rows loads only the one it stops on.
    const timer = setTimeout(() => run(call(at.h.name, "workspace.diff", { id: w.id, ...(turn !== undefined && cur && { sessionId: cur.session.id, turn }) }).then(({ patch, stat }) => {
      const files = patch.split(/^(?=diff --git )/m).filter((f) => f.trim()).map((patch) => {
        const path = patch.match(/^diff --git a\/\S+ b\/(\S+)/)?.[1] ?? "?";
        const st = stat.find((s) => s.path === path);
        return { path, patch, added: st?.added, removed: st?.removed };
      });
      if (live) setDiff({ for: diffKey, files });
    })), LOAD_DELAY);
    return () => { live = false; clearTimeout(timer); };
  }, [diffKey]);
  useEffect(() => setTurn(undefined), [cur?.key]);
  const files = diff?.for === diffKey ? diff.files : null;
  const file = files?.[Math.min(fileIdx, files.length - 1)];

  // Scripts of the selected workspace. An untrusted project file etc. lists nothing; the error shows instead.
  const scriptsKey = w && visible("scripts") ? `${at.h.name}/${w.id}` : "";
  const loadScripts = (host: string, ws: string) => call(host, "script.list", { workspace: ws }).then(
    (x) => setScripts({ for: `${host}/${ws}`, list: x.run, err: "" }),
    (e) => setScripts({ for: `${host}/${ws}`, list: [], err: String(e?.message ?? e) }));
  const list = scripts?.for === scriptsKey ? scripts.list : null;
  const scriptName = scriptIdx ? list?.[scriptIdx - 1]?.name : "setup";
  const listRef = useRef(list);
  listRef.current = list;
  // Live script output; the log fetched on selecting a script replaces what streamed in before it.
  useEffect(() => {
    setLogs({});
    setScriptIdx(0);
    if (!scriptsKey || !at || !w) return;
    const host = at.h.name, ws = w.id;
    const timer = setTimeout(() => void loadScripts(host, ws), LOAD_DELAY);
    const off = client.on((u) => {
      if ((u.type !== "script" && u.type !== "scriptExit") || u.host !== host || u.workspace !== ws) return;
      if (u.type === "scriptExit") return void loadScripts(host, ws);
      setLogs((l) => ({ ...l, [u.name]: tail((l[u.name] ?? "") + u.chunk.replace(ANSI, "")) }));
      // Started elsewhere (web app, another TUI): re-list so it shows as running and can be stopped.
      const l = listRef.current;
      if (l && u.name !== "setup" && u.name !== "teardown" && !l.some((x) => x.name === u.name && x.running)) void loadScripts(host, ws);
    });
    return () => { clearTimeout(timer); off(); };
  }, [scriptsKey]);
  useEffect(() => {
    if (!scriptsKey || !scriptName || view !== "scripts" || !at || !w) return;
    let live = true;
    const timer = setTimeout(() => call(at.h.name, "script.log", { workspace: w.id, name: scriptName })
      .then((x) => live && setLogs((l) => ({ ...l, [scriptName]: tail(x.text.replace(ANSI, "")) })), () => {}), LOAD_DELAY);
    return () => { live = false; clearTimeout(timer); };
  }, [scriptsKey, scriptName, view]);

  // Trust: for the popup, or the main view on a project row.
  const trustKey = pop?.k === "trust" ? `${pop.host}/${pop.project}` : view === "ws" && at && !w ? `${at.h.name}/${at.p.id}` : "";
  const loadTrust = (host: string, project: string) => call(host, "settings.get", { project }).then((v) => setTrust({ for: `${host}/${project}`, v }));
  useEffect(() => {
    if (!trustKey) return;
    const i = trustKey.lastIndexOf("/");
    run(loadTrust(trustKey.slice(0, i), trustKey.slice(i + 1)));
  }, [trustKey]);
  const trustV = trust?.for === trustKey ? trust.v : null;
  const findProject = (host: string, id: string) => state.hosts.find((h) => h.name === host)?.projects.find((p) => p.id === id);
  // The project went away (removed, host disconnected): close its popup.
  useEffect(() => {
    if (pop?.k === "trust" && !findProject(pop.host, pop.project)) setPop(null);
  });

  async function suspended(fn: () => Promise<unknown>) {
    r.suspend();
    try { await fn(); } finally { r.resume(); }
  }

  async function native() {
    if (!cur) return;
    const { host: { name: host }, session: s } = cur;
    const rel = await call(host, "session.release", { session: s.id });
    // Reclaim only once the native tmux session is gone; a detach keeps it released (o reattaches).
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
    wsChoices(host).find((c) => at?.h.name === host && c.id === w?.id)?.label ?? wsChoices(host)[0]?.label ?? NEW();

  function formFields(m: Extract<Pop, { k: "form" }>): Field[] {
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
    const host = at && hosts.includes(at.h.name) ? at.h.name : hosts[0] ?? "";
    const values = { host, workspace: defaultWs(host), agent: cur?.session.agent ?? "claude", mode: "worktree", permission: t("common.default"), path: w?.repoPath ?? at?.p.path ?? "" };
    const m = { k: "form" as const, kind, values, focus: 0 };
    setPop({ ...m, focus: formFields(m).findIndex((f) => !f.choices) });
  }

  async function submitForm(m: Extract<Pop, { k: "form" }>, values: Record<string, string>) {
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
    setPop(null);
    setFilter(null);
    setWsPick(wsId(v("host"), s.workspace.id));
    select(key(v("host"), s.id));
    focusOn("chats");
  }

  function focusOn(f: Focus) {
    setFocus(f);
    if (f !== "main" && f !== "composer") setSide(f);
    if (f === "composer") setSide("chats");
  }
  // Chats in the scope of a workspaces row; picking a row selects its first chat.
  function pickWs(id: string | undefined) {
    if (!id) return;
    setWsPick(id);
    const first = chatKeys(id)[0];
    if (first) select(first);
  }
  function pickChat(k: Key | undefined) {
    if (!k) return;
    select(k);
    const x = selectedRow();
    if (x) setWsPick(wsId(x.host.name, x.session.workspace.id));
  }
  const scrollMain = (d: number) => mainRef.current?.scrollBy(d);
  const step = <T,>(arr: T[], cur: T | undefined, d: number) => arr[Math.max(0, Math.min(arr.length - 1, (cur === undefined ? -1 : arr.indexOf(cur)) + d))];
  // From live state (refs, the store): several keys in one stdin chunk run before the next render.
  function move(d: number) {
    const focus = focusRef.current;
    const pick = wsPickRef.current;
    if (focus === "ws") pickWs(step(wsIds, pick && wsIds.includes(pick) ? pick : wsCur, d));
    else if (focus === "chats") pickChat(step(chats, selectedRow()?.key, d));
    else if (focus === "changes") setFileIdx((i) => Math.max(0, Math.min((files?.length ?? 1) - 1, i + d)));
    else if (focus === "scripts") setScriptIdx((i) => Math.max(0, Math.min(list?.length ?? 0, i + d)));
    else scrollMain(d);
  }
  const approve = (decision: ApprovalDecision) => {
    if (!asking || !pending || !cur) return false;
    run(call(cur.host.name, "session.approve", { session: cur.session.id, id: pending.id, decision }));
  };
  function removeWs() {
    if (!at || !w) return false;
    const n = at.h.sessions.filter((s) => s.workspace.id === w.id).length;
    const text = (n ? tn("tui.removeWsChats", n, { name: w.name }) : t("tui.removeWs", { name: w.name })) + (w.mode === "worktree" ? t("tui.removeWsTree", { dir: w.dir }) : "");
    const host = at.h.name;
    setPop({ k: "confirm", text, act: () => call(host, "workspace.remove", { id: w.id }).then(() => setWsPick(null)), at: Date.now() });
  }
  function turnStep(d: number) {
    if (!cur) return false;
    // Cycle: branch, turn 1..N (N = last finished turn).
    const last = state.events.get(cur.key)?.findLast((e) => e.type === "turn_end");
    const opts = [undefined, ...Array.from({ length: last?.type === "turn_end" ? last.turn : 0 }, (_, i) => i + 1)];
    setTurn(opts[(opts.indexOf(turn) + d + opts.length) % opts.length]);
  }
  function script(restart: boolean) {
    const s = scriptIdx ? list?.[scriptIdx - 1] : undefined;
    if (!s || !at || !w) return false;
    const host = at.h.name, ws = w.id;
    const m = s.running && !restart ? "script.stop" : "script.run";
    run(call(host, m, { workspace: ws, name: s.name }).then(() => loadScripts(host, ws)));
  }
  function trustAct(id: string) {
    const pop = popRef.current;
    if (pop?.k !== "trust") return false;
    const { host, project } = pop;
    const p = findProject(host, project);
    const setMode = (m: TrustMode) => () => call(host, "project.setTrust", { project, mode: m });
    const ask = (text: string, act: () => Promise<unknown>) => setPop({ ...pop, ask: { text, act, at: Date.now() } });
    if (id === "setTrusted") return p?.trustMode !== "trusted" && ask(t("tui.setTrusted", { name: p?.name ?? "" }), setMode("trusted"));
    if (id === "setUnsafe") return p?.trustMode !== "unsafe" && ask(t("tui.setUnsafe", { name: p?.name ?? "" }), setMode("unsafe"));
    if (id === "setAsk") return void run(setMode("ask")().then(() => loadTrust(host, project)));
    if (id !== "approve") return false;
    const tr = trustV?.trust;
    if (p?.trustMode !== "ask" || !tr?.hash || tr.state === "trusted" || trustV?.error) return void notify(t("tui.nothingToApprove"));
    ask(t("tui.approveFile", { name: p.name, hash: tr.hash.slice(0, 12) }), () => call(host, "settings.trust", { project, hash: tr.hash! }));
  }

  // Actions by binding id; returning false passes the key on (to the next binding, or the input).
  const ACT: Record<string, () => unknown> = {
    allow: () => approve("allow"),
    deny: () => approve("deny"),
    always: () => approve("always"),
    open: () => (w ? focusOn("chats") : at ? setFocus("main") : false),
    trust: () => {
      if (!at) return false;
      setPop({ k: "trust", host: at.h.name, project: at.p.id });
    },
    removeWs,
    compose: () => (cur ? focusOn("composer") : false),
    newChat: () => openForm("new"),
    import: () => openForm("import"),
    removeChat: () => {
      if (!cur) return false;
      const { host, session: s } = cur;
      setPop({ k: "confirm", text: t("tui.removeChat", { id: s.id, title: s.title }), act: () => call(host.name, "session.remove", { session: s.id }), at: Date.now() });
    },
    interrupt: () => cur && void run(call(cur.host.name, "session.interrupt", { session: cur.session.id })),
    native: () => void run(native()),
    shell: () => cur && void run(suspended(() => client.interactive(cur.host.name, ["tmux", "new", "-A", "-s", `dd-${cur.session.id}`, "-c", cur.session.workspace.dir]))),
    showMain: () => setFocus("main"),
    turnPrev: () => turnStep(-1),
    turnNext: () => turnStep(1),
    toggle: () => script(false),
    restart: () => script(true),
    "focus.ws": () => focusOn("ws"),
    "focus.chats": () => focusOn("chats"),
    "focus.changes": () => focusOn("changes"),
    "focus.scripts": () => focusOn("scripts"),
    "focus.main": () => setFocus("main"),
    next: () => cycle(1),
    prev: () => cycle(-1),
    down: () => move(1),
    up: () => move(-1),
    scrollDown: () => scrollMain(Math.max(1, lines >> 1)),
    scrollUp: () => scrollMain(-Math.max(1, lines >> 1)),
    filter: () => {
      const f = focusRef.current;
      return f === "ws" || f === "chats" ? setFilter({ side: f, q: "", typing: true }) : false;
    },
    find: () => { focusOn("chats"); setFilter({ side: "chats", q: "", typing: true }); },
    back: () => (filter ? setFilter(null) : focusRef.current === "main" ? setFocus(side) : false),
    bigger: () => setScreen((s) => Math.min(2, s + 1) as Screen),
    smaller: () => setScreen((s) => Math.max(0, s - 1) as Screen),
    log: () => setPop({ k: "menu", kind: "log", q: "", idx: Math.max(0, activity.length - 1) }),
    help: () => setPop({ k: "menu", kind: "help", q: "", idx: 0 }),
    quit: () => { r.destroy(); process.exit(0); },
  };
  const order: Focus[] = [...SIDES, "main"];
  const cycle = (d: number) => focusOn(order[(order.indexOf(focusRef.current) + d + order.length) % order.length]!);
  const ctx = ctxOf(focus);

  const helpItems = () => forCtx(KEYS, ctx).map((b) => ({ left: `${shownKeys(b).padEnd(7)} ${t(b.label)}`, right: "", b }));
  const menuItems = (m: Extract<Pop, { k: "menu" }>): { left: string; right: string; b?: Binding }[] =>
    (m.kind === "help" ? helpItems() : activity.map((a) => ({ left: a, right: "" })))
      .filter((x) => fuzzy(m.q.toLowerCase(), `${x.left} ${x.right}`.toLowerCase()));

  function popKey(id: string, k: KeyEvent): boolean {
    const pop = popRef.current;
    if (!pop) return false;
    if (pop.k === "menu") {
      const items = menuItems(pop);
      if (id === "escape") setPop(null);
      else if (id === "down" || id === "up") setPop({ ...pop, idx: Math.max(0, Math.min(items.length - 1, pop.idx + (id === "up" ? -1 : 1))) });
      else if (id === "return") {
        setPop(null);
        const b = items[pop.idx]?.b;
        if (b) ACT[b.id]?.();
      } else if (id === "backspace") setPop((m) => m?.k === "menu" ? { ...m, q: m.q.slice(0, -1), idx: 0 } : m);
      // Functional: keys typed in one burst arrive before the next render.
      else if (k.sequence.length === 1 && k.sequence >= " " && !k.ctrl && !k.meta) setPop((m) => m?.k === "menu" ? { ...m, q: m.q + k.sequence, idx: 0 } : m);
      return true;
    }
    // Confirm and trust take their letters through flush(); enter never confirms.
    if (pop.k === "confirm" || pop.k === "trust") {
      if (id === "escape") setPop(pop.k === "trust" && pop.ask ? { ...pop, ask: undefined } : null);
      return true;
    }
    const fields = formFields(pop);
    const f = fields[Math.min(pop.focus, fields.length - 1)]!;
    if (id === "escape") setPop(null);
    else if (id === "tab" || id === "shift+tab" || id === "up" || id === "down") {
      const d = id === "up" || id === "shift+tab" ? -1 : 1;
      setPop({ ...pop, focus: (pop.focus + d + fields.length) % fields.length });
    } else if (f.choices && (id === "left" || id === "right")) {
      const i = f.choices.indexOf(pop.values[f.key] ?? "") + (id === "left" ? -1 : 1);
      const c = f.choices[(i + f.choices.length) % f.choices.length]!;
      setPop({ ...pop, values: { ...pop.values, [f.key]: c, ...(f.key === "host" && { workspace: defaultWs(c) }) } });
    } else if (f.choices && id === "return") run(submitForm(pop, pop.values));
    else return false;
    return true;
  }

  // Type-ahead (burst in keys.ts): printable keys wait here while no input has focus, and in confirms.
  const ahead = useRef<{ buf: string; start: number; timer?: ReturnType<typeof setTimeout> }>({ buf: "", start: 0 });
  const flushRef = useRef(() => {});
  flushRef.current = flush;
  function flush() {
    const a = ahead.current;
    const { buf, start } = a;
    clearTimeout(a.timer);
    a.buf = "";
    if (!buf) return;
    const pop = popRef.current;
    if (pop?.k === "confirm" || (pop?.k === "trust" && pop.ask)) {
      const q = pop.k === "confirm" ? pop : pop.ask!;
      const r = answer(buf, start, q.at);
      if (r === "yes") {
        if (pop.k === "confirm") run(pop.act());
        // Reload after: a refusal (file changed since shown) must show the current file, not the stale hash.
        else run(q.act().finally(() => loadTrust(pop.host, pop.project)));
      }
      if (r !== "wait") setPop(pop.k === "trust" ? { ...pop, ask: undefined } : null);
      // A letter that cancels a confirm means the user was typing: it and the rest of the word go to the message.
      if (r === "no" && pop.k === "confirm" && buf !== "n" && /^[\p{L}\p{N}]/u.test(buf)) compose(buf);
      return;
    }
    // The trust popup's own keys only: j, 1 or q do nothing over it.
    if (pop?.k === "trust") return void (buf.length === 1 && matches(KEYS, "trust", keyOf(buf)).some((b) => b.ctx.includes("trust") && trustAct(b.id) !== false));
    if (pop) return;
    if (pending && !asking && ["y", "a", "x"].includes(buf)) return void notify(t("tui.approvalElsewhere"));
    const ctx = ctxOf(focusRef.current);
    if (burst(buf, ctx) === "compose") return compose(buf);
    dispatch(KEYS, ctx, keyOf(buf), (b) => ACT[b.id]?.() as boolean);
  }
  // Typed or pasted while no input had focus: into the composer of the selected chat.
  function compose(s: string) {
    if (!cur) return;
    if (inputRef.current) inputRef.current.value = textRef.current + s; // emits input, which updates textRef
    else textRef.current += s;
    focusOn("composer");
  }
  const printable = (k: KeyEvent) => (!k.ctrl && !k.meta && k.sequence.length === 1 && k.sequence >= " " && k.sequence !== "\x7f" ? k.sequence : "");

  function handle(id: string, k: KeyEvent): boolean {
    if (id === "ctrl+q") ACT.quit!();
    const pop = popRef.current, focus = focusRef.current, c = printable(k);
    if (c && (pop?.k === "confirm" || pop?.k === "trust" || (!pop && !filter?.typing && focus !== "composer"))) {
      const a = ahead.current;
      // A held movement key: run the one before, keep this one waiting.
      if (a.buf && !pop && burst(a.buf + c, ctxOf(focus)) === "dispatch") flush();
      if (!a.buf) a.start = Date.now();
      a.buf += c;
      clearTimeout(a.timer);
      a.timer = setTimeout(() => flushRef.current(), BURST);
      return true;
    }
    flush();
    if (popRef.current) return popKey(id, k);
    if (filter?.typing) {
      if (id === "escape") setFilter(null);
      else if (id === "return") setFilter({ ...filter, typing: false });
      else if (id === "down" || id === "up") move(id === "up" ? -1 : 1);
      else return false;
      return true;
    }
    if (focusRef.current === "composer") {
      if (id === "escape") return setFocus(side), true;
      return id.startsWith("ctrl+") && dispatch(KEYS, "chats", id, (b) => ACT[b.id]?.() as boolean);
    }
    return dispatch(KEYS, ctxOf(focusRef.current), id, (b) => ACT[b.id]?.() as boolean);
  }

  useKeyboard((k) => {
    if (state.notice) { state.notice = ""; changed(); }
    if (handle(keyId(k), k)) k.preventDefault();
  });
  // Bracketed paste while no input has focus opens the composer with it; a focused input takes its own.
  usePaste((e) => {
    if (popRef.current || filter?.typing || focusRef.current === "composer") return;
    flush();
    compose(stripAnsiSequences(decodePasteBytes(e.bytes)));
    e.preventDefault();
  });

  function onInput(v: string) {
    if (!filter?.typing) return void (textRef.current = v);
    setFilter({ ...filter, q: v });
    const lq = v.toLowerCase();
    if (filter.side === "chats") pickChat(rows().find((x) => fuzzy(lq, `${x.host.name} ${x.session.id} ${x.session.title}`))?.key);
    else pickWs(wsRows(lq).find((x) => x.id)?.id);
  }
  function submit(value: string) {
    if (filter?.typing) return setFilter({ ...filter, typing: false });
    if (!value.trim() || !cur) return;
    textRef.current = "";
    if (inputRef.current) inputRef.current.value = "";
    run(call(cur.host.name, "session.send", { session: cur.session.id, text: value }));
  }

  // Side panels.
  const sideW = L.side;
  const fileRows: Row[] = !w ? [] : files === null ? [{ node: () => <text key="…" fg={C.dim}>…</text> }]
    : files.length ? files.map((f, i) => textRow(String(i), f.path, f.added === undefined ? "" : `+${f.added} -${f.removed}`))
    : [{ node: () => <text key="none" fg={C.dim}>{t("diff.noChanges")}</text> }];
  const scriptRows: Row[] = !w ? [] : [
    textRow("0", "setup", setupText(w.setup)),
    ...(list === null ? [{ node: () => <text key="…" fg={C.dim}>…</text> }] : []),
    ...(scripts?.for === scriptsKey && scripts.err ? [{ node: () => <text key="err" fg={C.err}>{scripts.err}</text> }]
      : list && !list.length ? [{ node: () => <text key="none" fg={C.dim}>{t("tui.noRun")}</text> }] : []),
    ...(list ?? []).map((s, i) => textRow(String(i + 1), `${s.name}${s.default ? ` (${t("common.default")})` : ""}  ${s.command}`, scriptState(s), s.running ? C.ok : C.text)),
  ];
  const filterNote = (s: "ws" | "chats") => (filter?.side === s ? ` · /${filter.q}` : "");
  const port = w?.port === undefined ? "" : ` · ${t("tui.port", { port: w.port })}`;
  const panels: Record<Side, { title: string; rows: Row[]; sel: string | undefined }> = {
    ws: { title: t("tui.p.ws") + filterNote("ws"), rows: wsList, sel: wsCur },
    chats: { title: t("tui.p.chats") + (filter?.side === "chats" ? filterNote("chats") : at ? ` · ${w?.name ?? at.p.name}` : ""), rows: chats.map((k) => chatRow(state.hosts.find((h) => k.startsWith(`${h.name}/`))!, k)), sel: cur?.key },
    changes: { title: t("tui.p.changes") + (turn === undefined ? "" : ` · ${t("tui.diffTurn", { n: turn })}`) + (files?.length ? ` · ${files.length}` : ""), rows: fileRows, sel: file && String(files!.indexOf(file)) },
    scripts: { title: t("tui.p.scripts") + port, rows: scriptRows, sel: String(scriptIdx) },
  };

  // Main view: follows the side panel.
  const mainW = cols - sideW;
  let title: string;
  let body: ReactNode;
  if (view === "chats" || !at) {
    const ws = cur?.session.workspace;
    // the chat's own choice, else what its last turn reported
    const model = cur && (cur.session.model ?? state.events.get(cur.key)?.flatMap((e) => (e.type === "turn_end" && e.model ? [e.model] : [])).at(-1));
    const from = cur?.session.handoffFrom; // this chat continues that one (session.handoff)
    const src = from ? chatNear(cur!.session.id, from) : undefined;
    title = cur ? `${cur.session.id} ${cur.session.title} · ${cur.host.name} · ${cur.session.agent}${model ? ` · ${model}` : ""} · ${ws?.branch ?? ws?.dir}${port}` : w ? `${w.name} · ${t("tui.noChats")}` : t("tui.noSession");
    body = (
      <scrollbox ref={mainRef} key={cur?.key ?? ""} stickyScroll stickyStart="bottom" flexGrow={1}>
        {from && <text fg={C.dim}>↩ {t("handoff.from", { title: src?.title || from, agent: src?.agent ?? "?" })}</text>}
        {(cur ? state.events.get(cur.key) ?? [] : []).map((e) => <EventLine key={e.seq} e={e} pending={e === pending} />)}
      </scrollbox>
    );
    if (cur) {
      const segs = statusSegs({ model: model ?? cur.session.agent, effort: cur.session.effort, windows: usage[uKey!]?.windows ?? [], createdAt: cur.session.createdAt, context: cur.session.context, now: Date.now() }, mainW - 2);
      body = <>{body}<text height={1} flexShrink={0} wrapMode="none">{segs.flatMap((x, i) => [...(i ? [<span key={`s${i}`} fg={C.dim}>{SEP}</span>] : []), <span key={i} fg={x.level === "err" ? C.err : x.level === "warn" ? C.warn : C.dim}>{x.text}</span>])}</text></>;
    }
  } else if (view === "ws") {
    title = w ? `${w.name} · ${at.h.name} · ${w.branch ?? w.dir}${port}` : t("tui.trust", { name: at.p.name });
    body = w ? <scrollbox ref={mainRef} key={wsCur} flexGrow={1}><WsInfo h={at.h} w={w} /></scrollbox>
      : <Trust p={at.p} v={trustV} />;
  } else if (view === "changes") {
    title = `${turn === undefined ? t("tui.diffBranch") : t("tui.diffTurn", { n: turn })}${file ? ` · ${file.path}` : ""}`;
    body = file ? (
      <scrollbox ref={mainRef} key={`${diffKey}-${file.path}`} flexGrow={1}>
        <diff diff={file.patch} view="unified" showLineNumbers filetype={pathToFiletype(file.path)} syntaxStyle={syntax} />
      </scrollbox>
    ) : <text fg={C.dim}>{files ? t("diff.noChanges") : "…"}</text>;
  } else {
    const log = scriptName && logs[scriptName];
    title = `${t("tui.scripts", { name: w?.name ?? at.p.name })}${port}${scriptName ? ` · ${scriptName}` : ""}`;
    body = (
      <scrollbox ref={mainRef} key={`${scriptsKey}-${scriptIdx}`} stickyScroll stickyStart="bottom" flexGrow={1}>
        <text fg={log ? C.text : C.dim}>{log || t("panel.noOutput")}</text>
      </scrollbox>
    );
  }
  title = `${focus === "main" ? "» " : ""}[0] ${title}`;

  // Popup.
  let popup: ReactNode = null;
  let keysHint: string | null = null;
  if (pop?.k === "menu") {
    const items = menuItems(pop);
    const h = Math.min(lines - 2, Math.max(items.length, 1) + 4);
    popup = (
      <Popup title={pop.kind === "help" ? t("tui.helpTitle", { panel: t(`tui.p.${ctx === "main" ? "main" : ctx}`) }) : t("tui.k.log")} cols={cols} rows={lines} height={h} width={pop.kind === "help" ? 64 : 100} hint={t("tui.menuKeys")}>
        <MenuList q={pop.q} items={items} idx={pop.idx} height={h - 4} />
      </Popup>
    );
    keysHint = t("tui.menuKeys");
  } else if (pop?.k === "confirm") {
    popup = <Popup title={t("tui.confirm")} cols={cols} rows={lines} height={3 + Math.ceil(pop.text.length / (Math.min(cols - 4, 72) - 2))} width={72} hint={t("tui.confirmKeys")}><text fg={C.err}>{pop.text}</text></Popup>;
    keysHint = t("tui.confirmKeys");
  } else if (pop?.k === "form") {
    const fields = formFields(pop);
    popup = (
      <Popup title={pop.kind === "new" ? t("tui.newSession") : t("tui.importSession")} cols={cols} rows={lines} height={fields.length + 3} hint={t("tui.formKeys")}>
        <Form fields={fields} values={pop.values} focus={pop.focus}
          onInput={(k, v) => setPop((m) => (m?.k === "form" ? { ...m, values: { ...m.values, [k]: v } } : m))}
          onSubmit={(k, v) => run(submitForm(pop, { ...pop.values, [k]: v }))} />
      </Popup>
    );
    keysHint = t("tui.formKeys");
  } else if (pop?.k === "trust") {
    const p = findProject(pop.host, pop.project);
    const trustKeys = fit(KEYS.filter((b) => b.ctx.includes("trust")).map((b) => `${showKey(b.keys[0]!)} ${t(b.label)}`), cols, `esc ${t("tui.close")}`);
    keysHint = pop.ask ? t("tui.confirmKeys") : trustKeys;
    popup = p ? <Popup title={t("tui.trust", { name: p.name })} cols={cols} rows={lines} height={lines} hint={keysHint}><Trust p={p} v={trustV} ask={pop.ask?.text} /></Popup> : null;
  }

  // Status line: notice, else INSERT / waiting approvals; then the focused context's keys, cut to fit.
  const waiting = rows().filter((x) => x.session.status === "needs-approval").length;
  const left = state.notice || (focus === "composer" ? t("tui.insert") : waiting ? `◐ ${tn("tui.waiting", waiting)}` : "");
  const shown = (b: Binding) =>
    b.footer && (["allow", "deny", "always"].includes(b.id) ? asking : true);
  const keys = keysHint ?? (filter?.typing ? t("tui.filterKeys") : focus === "composer" ? t("tui.composerKeys")
    : fit(KEYS.filter((b) => b.ctx.includes(ctx) && shown(b)).map((b) => `${showKey(b.keys[0]!)} ${t(b.label)}`), cols - left.length - 3, `? ${t("tui.k.help")}`));
  const status = cut(left ? `${left} │ ${keys}` : keys, cols);

  const typing = !pop && (focus === "composer" || !!filter?.typing);
  const composerTitle = filter?.typing ? t("tui.filterTitle", { panel: t(`tui.p.${filter.side}`) })
    : focus === "composer" ? (asking ? t("tui.approvalTitle") : t("tui.composeFocused")) : t("tui.composeHint");
  const input = (
    // Separate inputs (key): switching one input's value would emit an input event into the other's state.
    <input key={filter?.typing ? "filter" : "message"} ref={inputRef} focused={typing} value={filter?.typing ? filter.q : textRef.current} onInput={onInput} onSubmit={(v: unknown) => submit(v as string)}
      placeholder={typing ? (filter?.typing ? t("tui.filterPlaceholder") : t("tui.messagePlaceholder")) : ""} flexGrow={1} />
  );

  return (
    <box flexDirection="column" width="100%" height="100%">
      <box flexDirection="row" flexGrow={1}>
        {sideW ? (
          <box flexDirection="column" width={sideW} flexShrink={0}>
            {SIDES.map((s, i) => (
              <Panel key={s} n={i + 1} title={panels[s].title} focused={focus === s} height={L.heights[i]!} width={sideW} rows={panels[s].rows} sel={panels[s].sel} />
            ))}
          </box>
        ) : null}
        <box border borderColor={focus === "main" ? C.accent : C.dim} title={cut(title, mainW - 4)} titleColor={focus === "main" ? C.accent : C.text} flexGrow={1} flexDirection="column">
          {body}
        </box>
      </box>
      {L.composer > 1 ? (
        <box border borderColor={typing ? C.accent : C.dim} height={L.composer} flexShrink={0} title={cut(composerTitle, cols - 4)}>{input}</box>
      ) : (
        <box flexDirection="row" height={1} flexShrink={0}><text fg={typing ? C.accent : C.dim} flexShrink={0}>› </text>{input}</box>
      )}
      <text fg={state.notice ? C.err : C.dim} height={1} flexShrink={0} wrapMode="none">{status}</text>
      {popup}
    </box>
  );
}

// POSIX order: LC_ALL, then LC_MESSAGES, then LANG; DUCKDOCK_LANG overrides.
const env = process.env;
setLang(langOf(env.DUCKDOCK_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG));
let client: Client;
if (process.env.DUCKDOCK_MOCK) client = (await import("../client/mock.ts")).createMockClient();
else client = (await import("../client/conn.ts")).createClient(["local", ...(await import("../client/hosts.ts")).readHosts()]);
const rpc = client.call.bind(client);
client.call = ((host, m, p) => {
  const x = rpc(host, m, p);
  x.then(() => logActivity(`${host} ${m}`), (e) => logActivity(`${host} ${m} ✕ ${e?.message ?? e}`));
  return x;
}) as Client["call"];
client.on((u) => u.type === "scriptExit" && logActivity(`${u.host} ${u.workspace} ${u.name} ${t("script.exit", { code: String(u.code) })}`));
connect(client);
// Mouse stays off: it would take over the terminal's own text selection (ssh, tmux).
const renderer = await createCliRenderer({ exitOnCtrlC: false, useMouse: false });
// OpenTUI only destroys itself on SIGHUP/SIGTERM; host connections would keep an orphan TUI alive.
renderer.on("destroy", () => process.exit(0));
createRoot(renderer).render(<App client={client} />);
