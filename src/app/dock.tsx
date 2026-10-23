/** @jsxImportSource react */
// The dock at the bottom of the right column, for the selected workspace: Setup (the setup and teardown scripts), Run
// (the run scripts) and terminal tabs, each a tmux session in the workspace dir. Its height and shown state are prefs
// (⌘J toggles).
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ANSI, key, notify, setupText, tail } from "../client/store.ts";
import type { Client } from "../client/types.ts";
import type { createWsClient } from "../client/ws.ts";
import { t } from "../i18n/index.ts";
import type { Result, ScriptState, Workspace } from "../protocol.ts";
import { prefs, setPrefs } from "./settings.tsx";
import { Term } from "./term.tsx";
import { IconButton, Resizer } from "./ui/ui.tsx";

type WsClient = ReturnType<typeof createWsClient>;
export type DockTab = "setup" | "run" | number; // number: a terminal's id
export interface DockWs { host: string; id: string; dir: string }
export interface DockTerm extends DockWs { tid: number; n: number } // n: its number in the workspace, the tmux name's

const tmuxName = (x: DockTerm) => `dd-${x.id}-${x.n}`;

// The dock's state. Terminals of every workspace stay open (and mounted) while another is shown; run and stop show the
// Run tab, refresh once hostd took them.
export function useDock(client: WsClient, ws: DockWs | null, refresh: () => void) {
  const [tab, setTab] = useState<DockTab>("setup");
  const [terms, setTerms] = useState<DockTerm[]>([]);
  const next = useRef(1);
  const show = (x: DockTab) => (setPrefs({ dockOpen: true }), setTab(x));
  const act = (p: Promise<unknown>) => p.then(refresh, (e) => notify(`✕ ${e?.message ?? e}`));
  const mine = terms.filter((x) => ws && key(x.host, x.id) === key(ws.host, ws.id));
  return {
    tab: typeof tab === "number" && !mine.some((x) => x.tid === tab) ? "setup" : tab, // another workspace's terminal
    mine, terms, show,
    toggle: () => setPrefs({ dockOpen: !prefs().dockOpen }),
    add(at = ws) {
      if (!at) return;
      const tid = next.current++;
      setTerms((ts) => {
        const used = new Set(ts.filter((x) => x.host === at.host && x.id === at.id).map((x) => x.n));
        let n = 1;
        while (used.has(n)) n++;
        return [...ts, { ...at, tid, n }];
      });
      show(tid);
    },
    // exited: the shell ended its tmux session; else closing the tab ends it
    close(x: DockTerm, exited = false) {
      setTerms((ts) => ts.filter((y) => y.tid !== x.tid));
      setTab((v) => (v === x.tid ? "run" : v));
      if (!exited) client.openPty(x.host, ["tmux", "kill-session", "-t", tmuxName(x)], 80, 24, () => {}, () => {}).catch(() => {});
    },
    run: (name: string) => ws && (show("run"), act(client.call(ws.host, "script.run", { workspace: ws.id, name }))),
    stop: (names: string[]) => ws && (show("run"), act(Promise.all(names.map((name) => client.call(ws.host, "script.stop", { workspace: ws.id, name }))))),
  };
}
export type Docked = ReturnType<typeof useDock>;

// A workspace's run scripts (the header's Run button, the running strip): on picking it, on tick (a run, stop or exit
// here) and as hostd's count of running ones changes (one started from another client). An untrusted file etc.: none.
export function useScripts(client: Pick<Client, "call">, ws: { host: string; id: string; running?: number } | null, tick: number) {
  const [scripts, setScripts] = useState<ScriptState[]>([]);
  const k = ws && key(ws.host, ws.id);
  useEffect(() => setScripts([]), [k]);
  useEffect(() => {
    if (!ws) return;
    let live = true;
    client.call(ws.host, "script.list", { workspace: ws.id }).then((r) => live && setScripts(r.run), () => {});
    return () => void (live = false);
  }, [k, tick, ws?.running]);
  return scripts;
}

type DockProps = { client: WsClient; d: Docked; host?: string; ws?: Workspace; tick: number };

// The right column: the panel (panel.tsx) over the dock, sharing one width. Alone, either takes the full height
// (style.css); with neither it hides, yet stays mounted for the terminals.
export function Side({ panel, inert, ...dock }: DockProps & { panel: ReactNode; inert?: boolean }) {
  const shown = !!panel || (prefs().dockOpen && !!dock.ws);
  return (
    <aside className="right" inert={inert} style={{ width: prefs().panelWidth, display: shown ? "flex" : "none" }}>
      <Resizer edge="left" set={(w) => setPrefs({ panelWidth: w })} min={280} max={() => innerWidth * 0.6} label={t("panel.resize")} />
      {panel}
      <Dock {...dock} />
    </aside>
  );
}

// Always rendered, hidden without a workspace or while closed: the terminals in it stay mounted.
export function Dock({ client, d, host, ws, tick }: DockProps) {
  const open = prefs().dockOpen && !!ws;
  return (
    <div className="dock" style={{ height: prefs().dockHeight, display: open ? "flex" : "none" }}>
      <Resizer edge="top" set={(h) => setPrefs({ dockHeight: h })} min={120} max={() => innerHeight - 200} label={t("dock.resize")} />
      <div className="bar">
        <div className="tabs">
          {(["setup", "run"] as const).map((x) => <button key={x} className={d.tab === x ? "on" : ""} onClick={() => d.show(x)}>{t(`dock.${x}`)}</button>)}
          {d.mine.map((x) => (
            <span key={x.tid} className={`tab${d.tab === x.tid ? " on" : ""}`}>
              <button onClick={() => d.show(x.tid)}>{t("tab.shell", { id: x.n })}</button>
              <IconButton icon="x" className="rm" label={t("tab.close")} onClick={() => d.close(x)} />
            </span>
          ))}
          <IconButton icon="plus" label={t("dock.newTerm")} onClick={() => d.add()} />
        </div>
        <div className="acts"><IconButton icon="x" label={t("dock.hide")} onClick={d.toggle} /></div>
      </div>
      {host && ws && (d.tab === "setup" || d.tab === "run") && <Scripts client={client} host={host} ws={ws} tick={tick} part={d.tab} run={d.run} stop={d.stop} />}
      {d.terms.map((x) => (
        <Term key={x.tid} client={client} host={x.host} argv={["tmux", "new", "-A", "-s", tmuxName(x), "-c", x.dir]} active={open && d.tab === x.tid && d.mine.includes(x)}
          onExit={(code) => code === 0 && d.close(x, true)} />
      ))}
    </div>
  );
}

const SETUP: Record<string, string> = { running: "accent", ok: "ok", failed: "err" };

function Log({ text }: { text?: string }) {
  return text ? <pre className="log" ref={(el) => void (el && (el.scrollTop = el.scrollHeight))}>{text}</pre> : <div className="dim small">{t("panel.noOutput")}</div>;
}

// part: setup shows the setup and teardown scripts, run the run scripts. The log fetched via script.log replaces what
// streamed in before it: one socket keeps order, so later chunks arrive after the reply and append.
function Scripts({ client, host, ws, tick, part, run, stop }: {
  client: Client; host: string; ws: Workspace; tick: number; part: "setup" | "run"; run: (name: string) => void; stop: (names: string[]) => void;
}) {
  const [list, setList] = useState<Result<"script.list"> | null>(null);
  const [err, setErr] = useState("");
  const [logs, setLogs] = useState<Record<string, string>>({});
  useEffect(() => {
    setList(null);
    setLogs({});
    return client.on((u) => {
      if (u.type === "script" && u.host === host && u.workspace === ws.id) setLogs((l) => ({ ...l, [u.name]: tail((l[u.name] ?? "") + u.chunk.replace(ANSI, "")) }));
    });
  }, [host, ws.id]);
  useEffect(() => {
    let live = true;
    client.call(host, "script.list", { workspace: ws.id }).then((r) => live && (setList(r), setErr("")), (e) => live && setErr(String(e?.message ?? e)));
    return () => void (live = false);
  }, [host, ws.id, tick, ws.running]); // running: a script another client started
  const names = list ? ["setup", "teardown", ...list.run.map((r) => r.name)] : [];
  useEffect(() => {
    let live = true;
    for (const name of names) {
      client.call(host, "script.log", { workspace: ws.id, name }).then((r) => live && setLogs((l) => ({ ...l, [name]: tail(r.text.replace(ANSI, "")) })), () => {});
    }
    return () => void (live = false);
  }, [host, ws.id, tick, names.join("\0")]);
  const setup = ws.setup;

  if (err) return <div className="pad err">{err}</div>;
  if (!list) return <div className="dim pad">{t("common.loading")}</div>;
  if (part === "setup") {
    return (
      <div className="scripts">
        <section>
          <div className="script-head">
            <span className={`badge ${SETUP[setup?.state ?? "none"] ?? ""}`}>{setupText(setup)}</span>
            <b>setup</b>
          </div>
          <Log text={logs.setup} />
        </section>
        <section>
          <div className="script-head"><b>teardown</b> <span className="dim small">{t("panel.teardownNote")}</span></div>
          <Log text={logs.teardown} />
        </section>
      </div>
    );
  }
  return (
    <div className="scripts">
      {!list.run.length && <div className="dim pad">{t("panel.noRun")}</div>}
      {list.run.map((s) => (
        <section key={s.name}>
          <div className="script-head">
            <span className={`badge ${s.running ? "accent" : s.code == null ? "" : s.code === 0 ? "ok" : "err"}`}>
              {s.running ? t("script.running") : s.code === undefined ? t("script.idle") : s.code === null ? t("script.stopped") : t("script.exit", { code: s.code })}
            </span>
            <b>{s.name}</b>{s.default && <span className="dim small">{t("common.default")}</span>}
            <span className="mono dim name" title={s.command}>{s.command}</span>
            <button onClick={() => run(s.name)}>{s.running ? t("panel.restart") : t("panel.run")}</button>
            {s.running && <button onClick={() => stop([s.name])}>{t("panel.stop")}</button>}
          </div>
          <Log text={logs[s.name]} />
        </section>
      ))}
    </div>
  );
}
