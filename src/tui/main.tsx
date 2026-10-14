import { createCliRenderer, type InputRenderable, type KeyEvent } from "@opentui/core";
import { createRoot, useKeyboard, useRenderer } from "@opentui/react";
import { useRef, useState, useSyncExternalStore } from "react";
import type { Client } from "../client/types.ts";
import type { ApprovalDecision } from "../protocol.ts";
import { changed, connect, fuzzy, getVersion, notify, pendingApproval, rows, select, selectedRow, state, subscribe } from "../client/store.ts";
import { C, EventLine, Form, SessionList, type Field } from "./views.tsx";

const KEYS = "↑↓ switch  ^k find  ^n new  ^g import  ^d diff  ^t shell  ^o native  ^c interrupt  ^x remove  ^q quit";

type Mode =
  | { k: "chat" }
  | { k: "fuzzy"; idx: number }
  | { k: "form"; kind: "new" | "import"; fields: Field[]; values: Record<string, string>; focus: number }
  | { k: "diff"; files: string[]; idx: number; turn: number | undefined }
  | { k: "confirm" };

function App({ client }: { client: Client }) {
  useSyncExternalStore(subscribe, getVersion);
  const r = useRenderer();
  const [mode, setMode] = useState<Mode>({ k: "chat" });
  const [text, setText] = useState("");
  const inputRef = useRef<InputRenderable>(null);
  const cur = selectedRow();
  const pending = cur && pendingApproval(cur.key);

  const run = (p: Promise<unknown>) => p.catch((e) => notify(`✕ ${e?.message ?? e}`));
  const call: Client["call"] = (host, m, p) => client.call(host, m, p);
  const matches = () => rows().filter((x) => fuzzy(text.toLowerCase(), `${x.host.name} ${x.session.id} ${x.session.title}`));
  const toChat = () => { setMode({ k: "chat" }); setText(""); };

  async function suspended(fn: () => Promise<unknown>) {
    r.suspend();
    try { await fn(); } finally { r.resume(); }
  }

  async function openDiff(turn: number | undefined, idx = 0) {
    if (!cur) return;
    const { patch } = await call(cur.host.name, "session.diff", { session: cur.session.id, turn });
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
      if (!rel.agentSessionId) throw new Error("agent has no session id yet");
      const cmd = s.agent === "claude" ? ["claude", "--resume", rel.agentSessionId] : ["codex", "resume", "--no-daemon", rel.agentSessionId];
      const name = `dd-${s.id}-native`;
      await suspended(async () => {
        await client.interactive(host, ["tmux", "new", "-A", "-s", name, "-c", rel.dir, ...cmd]);
        gone = (await client.interactive(host, ["tmux", "has-session", "-t", name])) === 1;
      });
    } finally {
      if (gone) await call(host, "session.reclaim", { session: s.id });
      else notify(`${s.id}: native detached; ^o to reattach`);
    }
  }

  function openForm(kind: "new" | "import") {
    const hosts = state.hosts.filter((h) => h.connected).map((h) => h.name);
    const host = cur && hosts.includes(cur.host.name) ? cur.host.name : hosts[0] ?? "";
    const fields: Field[] = kind === "new"
      ? [
          { key: "host", label: "host", choices: hosts },
          { key: "path", label: "path" },
          { key: "agent", label: "agent", choices: ["claude", "codex"] },
          { key: "mode", label: "workspace", choices: ["worktree", "folder"] },
          { key: "permission", label: "permission", choices: ["bypass", "ask"] },
          { key: "branch", label: "branch" },
          { key: "prompt", label: "prompt" },
        ]
      : [
          { key: "host", label: "host", choices: hosts },
          { key: "agent", label: "agent", choices: ["claude", "codex"] },
          { key: "id", label: "session id" },
          { key: "permission", label: "permission", choices: ["bypass", "ask"] },
        ];
    const values = { host, agent: cur?.session.agent ?? "claude", mode: "worktree", permission: "bypass", path: cur?.session.workspace.repoPath ?? "" };
    setMode({ k: "form", kind, fields, values, focus: fields.findIndex((f) => !f.choices) });
  }

  async function submitForm(m: Extract<Mode, { k: "form" }>, values: Record<string, string>) {
    const v = (k: string) => values[k]?.trim() ?? "";
    const agent = v("agent") as "claude" | "codex";
    const permission = v("permission") as "bypass" | "ask";
    const missing = m.kind === "new" ? !v("path") && "path" : !v("id") && "session id";
    if (missing) throw new Error(`${missing} is required`);
    const s = m.kind === "new"
      ? await call(v("host"), "session.create", {
          agent, permission, path: v("path"), mode: v("mode") as "worktree" | "folder",
          ...(v("branch") && { branch: v("branch") }), ...(v("prompt") && { prompt: v("prompt") }),
        })
      : await call(v("host"), "session.import", { agent, permission, agentSessionId: v("id") });
    toChat();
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
      const f = mode.fields[mode.focus]!;
      if (k.name === "escape") toChat();
      else if (k.name === "tab" || k.name === "up" || k.name === "down") {
        const d = k.name === "up" || (k.name === "tab" && k.shift) ? -1 : 1;
        setMode({ ...mode, focus: (mode.focus + d + mode.fields.length) % mode.fields.length });
      } else if (f.choices && (k.name === "left" || k.name === "right")) {
        const i = f.choices.indexOf(mode.values[f.key] ?? "") + (k.name === "left" ? -1 : 1);
        setMode({ ...mode, values: { ...mode.values, [f.key]: f.choices[(i + f.choices.length) % f.choices.length]! } });
      } else if (f.choices && (k.name === "return" || k.name === "enter")) run(submitForm(mode, mode.values));
      else return false;
      return true;
    }
    if (mode.k === "confirm") {
      if (k.name === "y" && cur) run(call(cur.host.name, "session.remove", { session: cur.session.id }));
      setMode({ k: "chat" });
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
      const all = rows();
      const i = all.findIndex((x) => x.key === state.selected) + (k.name === "up" ? -1 : 1);
      select(all[(i + all.length) % all.length]?.key);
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
      case "c": if (cur) run(call(cur.host.name, "session.interrupt", { session: cur.session.id })); break;
      case "x": if (cur) setMode({ k: "confirm" }); break;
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
          <box border title={`diff · ${mode.turn === undefined ? "branch" : `turn ${mode.turn}`}`} width={32} flexDirection="column">
            {mode.files.length ? mode.files.map((f, i) => (
              <text key={i} fg={i === mode.idx ? C.accent : C.text} bg={i === mode.idx ? C.selBg : undefined} wrapMode="none">
                {f.match(/^diff --git a\/\S+ b\/(\S+)/)?.[1] ?? "?"}
              </text>
            )) : <text fg={C.dim}>no changes</text>}
          </box>
          <box border flexGrow={1}>
            <diff key={`${mode.turn}-${mode.idx}`} diff={file} view="unified" showLineNumbers flexGrow={1} />
          </box>
        </box>
        <text fg={state.notice ? C.err : C.dim}>{state.notice || "↑↓ file  ←→ branch / turn N  esc close  ^q quit"}</text>
      </box>
    );
  }

  const fz = mode.k === "fuzzy" ? matches() : null;
  const ws = cur?.session.workspace;
  const header = cur ? `${cur.session.id} · ${cur.host.name} · ${cur.session.agent} · ${ws?.branch ?? ws?.dir}` : "no session";

  return (
    <box flexDirection="column" width="100%" height="100%">
      <box flexDirection="row" flexGrow={1}>
        <box border title={fz ? "find" : "sessions"} width={32}>
          <SessionList keys={fz?.map((x) => x.key)} highlight={fz && mode.k === "fuzzy" ? fz[Math.min(mode.idx, fz.length - 1)]?.key : state.selected} />
        </box>
        <box flexDirection="column" flexGrow={1}>
          {mode.k === "form" ? (
            <Form
              title={mode.kind === "new" ? "new session" : "import session"}
              fields={mode.fields} values={mode.values} focus={mode.focus}
              onInput={(k, v) => setMode((m) => (m.k === "form" ? { ...m, values: { ...m.values, [k]: v } } : m))}
              onSubmit={(k, v) => run(submitForm(mode, { ...mode.values, [k]: v }))}
            />
          ) : (
            <>
              <box border title={header} flexGrow={1}>
                <scrollbox key={state.selected ?? ""} stickyScroll stickyStart="bottom" flexGrow={1}>
                  {(cur ? state.events.get(cur.key) ?? [] : []).map((e) => <EventLine key={e.seq} e={e} pending={e === pending} />)}
                </scrollbox>
              </box>
              {mode.k === "confirm" && <text fg={C.err}>remove {cur?.session.id} ({cur?.session.title})? y/n</text>}
              <box border height={3} title={fz ? "filter" : pending ? "y/n/a to answer approval, or type" : "message"}>
                <input ref={inputRef} focused={mode.k === "chat" || mode.k === "fuzzy"} value={text} onInput={setText} onSubmit={(v: unknown) => submit(v as string)}
                  placeholder={fz ? "type to filter, enter to switch, esc cancel" : "message (enter to send)"} />
              </box>
            </>
          )}
        </box>
      </box>
      <text fg={state.notice ? C.err : C.dim}>{state.notice || KEYS}</text>
    </box>
  );
}

let client: Client;
if (process.env.DUCKDOCK_MOCK) client = (await import("../client/mock.ts")).createMockClient();
else client = (await import("../client/conn.ts")).createClient(["local", ...(await import("../client/hosts.ts")).readHosts()]);
connect(client);
const renderer = await createCliRenderer({ exitOnCtrlC: false });
// OpenTUI only destroys itself on SIGHUP/SIGTERM; host connections would keep an orphan TUI alive.
renderer.on("destroy", () => process.exit(0));
createRoot(renderer).render(<App client={client} />);
