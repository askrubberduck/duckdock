/** @jsxImportSource react */
// The dock at the bottom of the right column, for the selected workspace: Run (setup and teardown, then the run
// scripts) and terminal tabs, each a tmux session in the workspace dir. Its height and shown state are prefs
// (⌘J toggles).
import { memo, type ReactNode, useEffect, useRef, useState } from "react";
import { ago, ANSI, fmtDuration, key, notify, setupText, tail } from "../client/store.ts";
import type { Client } from "../client/types.ts";
import type { createWsClient } from "../client/ws.ts";
import { t } from "../i18n/index.ts";
import type { Result, ScriptState, Workspace } from "../protocol.ts";
import { links } from "./markdown.tsx";
import { msg, prefs, setPrefs } from "./settings.tsx";
import { copy } from "./tauri.ts";
import { Term } from "./term.tsx";
import { IconButton, Resizer } from "./ui/ui.tsx";

type WsClient = ReturnType<typeof createWsClient>;
type DockTab = "run" | number; // number: a terminal's id
export interface DockWs { host: string; id: string; dir: string }
interface DockTerm extends DockWs { tid: number; n: number } // n: its number in the workspace, the tmux name's

const tmuxName = (x: DockTerm) => `dd-${x.id}-${x.n}`;

// The dock's state. Terminals of every workspace stay open (and mounted) while another is shown; run and stop show the
// Run tab, refresh once hostd took them.
export function useDock(client: WsClient, ws: DockWs | null, refresh: () => void) {
  const [tab, setTab] = useState<DockTab>("run");
  const [terms, setTerms] = useState<DockTerm[]>([]);
  const next = useRef(1);
  const show = (x: DockTab) => (setPrefs({ dockOpen: true }), setTab(x));
  const act = (p: Promise<unknown>) => p.then(refresh, (e) => notify(msg(e), "error"));
  const mine = terms.filter((x) => ws && key(x.host, x.id) === key(ws.host, ws.id));
  return {
    tab: typeof tab === "number" && !mine.some((x) => x.tid === tab) ? "run" : tab, // another workspace's terminal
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

type DockProps = { client: WsClient; d: Docked; host?: string; ws?: Workspace; tick: number; acts?: ReactNode }; // acts: the bar's end (main.tsx: run)

// The right column: the panel (panel.tsx) over the dock, sharing one width. Alone, either takes the full height
// (style.css); with neither it hides, yet stays mounted for the terminals.
export function Side({ panel, inert, ...dock }: DockProps & { panel: ReactNode; inert?: boolean }) {
  const shown = !!panel || (prefs().dockOpen && !!dock.ws);
  return (
    <aside className="right" inert={inert} style={{ width: prefs().panelWidth, display: shown ? "flex" : "none" }}>
      <Resizer edge="left" set={(w) => setPrefs({ panelWidth: w })} min={280} max={() => innerWidth * 0.6} label={t("panel.resize")} />
      {panel}
      <Dock {...dock} alone={!panel} />
    </aside>
  );
}

// Always rendered, hidden without a workspace or while closed: the terminals in it stay mounted.
// Under the panel it folds down to its tab row (an accordion; a tab unfolds it); alone, folding hides it.
export function Dock({ client, d, host, ws, tick, acts, alone }: DockProps & { alone?: boolean }) {
  const open = prefs().dockOpen && !!ws, min = !alone && !!prefs().dockMin;
  const show = (x: DockTab) => (setPrefs({ dockMin: false }), d.show(x));
  return (
    <div className={`dock${min ? " min" : ""}`} style={{ height: min ? undefined : prefs().dockHeight, display: open ? "flex" : "none" }}>
      <Resizer edge="top" set={(h) => setPrefs({ dockHeight: h })} min={120} max={() => innerHeight - 200} label={t("dock.resize")} />
      <div className="bar">
        <IconButton icon="chevronDown" className="fold" label={t(min ? "dock.unfold" : "dock.fold")} onClick={() => alone ? d.toggle() : setPrefs({ dockMin: !min })} />
        <div className="tabs" role="tablist" onWheel={(e) => !e.deltaX && (e.currentTarget.scrollLeft += e.deltaY)}>
          <button role="tab" aria-selected={d.tab === "run"} className={d.tab === "run" ? "on" : ""} onClick={() => show("run")}>{t("dock.run")}</button>
          {d.mine.map((x) => (
            <span key={x.tid} className={`tab${d.tab === x.tid ? " on" : ""}`}>
              <button role="tab" aria-selected={d.tab === x.tid} onClick={() => show(x.tid)}>{t("tab.shell", { id: x.n })}</button>
              <IconButton icon="x" className="rm" label={t("tab.close")} onClick={() => d.close(x)} />
            </span>
          ))}
          <IconButton icon="plus" label={t("dock.newTerm")} onClick={() => (setPrefs({ dockMin: false }), d.add())} />
        </div>
        {acts && <div className="acts">{acts}</div>}
      </div>
      {host && ws && d.tab === "run" && <Scripts client={client} host={host} ws={ws} tick={tick} run={d.run} stop={d.stop} />}
      {d.terms.map((x) => (
        <Term key={x.tid} client={client} host={x.host} argv={["tmux", "new", "-A", "-s", tmuxName(x), "-c", x.dir]} active={open && !min && d.tab === x.tid && d.mine.includes(x)}
          onExit={(code) => code === 0 && d.close(x, true)} />
      ))}
    </div>
  );
}

const SETUP: Record<string, string> = { running: "accent pulse", ok: "ok", failed: "err" };
const LINK = /https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]}]/g;
// The log's http(s) URLs as links, opened as a chat's are (markdown.tsx); host: a remote dev server's goes through it.
function linked(text: string, host: string) {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(LINK)) {
    const url = m[0];
    out.push(text.slice(at, m.index), <a key={m.index} href={url} rel="noreferrer" onClick={(e) => (e.preventDefault(), links.open(url, host))}>{url}</a>);
    at = m.index + url.length;
  }
  return [...out, text.slice(at)];
}

// memo: the row's ticking clock neither re-links the log nor scrolls it back down.
const Log = memo(function Log({ text, host }: { text?: string; host: string }) {
  return text ? <pre className="log" ref={(el) => void (el && (el.scrollTop = el.scrollHeight))}>{linked(text, host)}</pre> : <div className="dim small">{t("panel.noOutput")}</div>;
});

// The last non-empty line of a log (already ANSI-stripped).
const lastLine = (s = "") => (s = s.trimEnd(), s.slice(s.lastIndexOf("\n") + 1).trim());

// Rows expanded this session, by host/workspace/script; collapsed by default.
const opened = new Set<string>();
type RowProps = {
  id: string; name: string; dot: string; state: string; host: string; changed: () => void;
  note?: ReactNode; time?: string; log?: string; command?: string; actions?: ReactNode;
};
// One script: status dot, name, time and last output line; a click shows its command and log.
export function ScriptRow({ id, name, dot, state, host, changed, note, time, log, command, actions }: RowProps) {
  const open = opened.has(id);
  const toggle = () => (open ? opened.delete(id) : opened.add(id), changed());
  const last = lastLine(log);
  return (
    <section className={open ? "open" : ""}>
      <div className="script-head" onClick={toggle}>
        <IconButton icon={open ? "chevronDown" : "chevronRight"} label={t("script.details")} aria-expanded={open} />
        <span className={`dot ${dot}`} role="img" title={state} aria-label={state} />
        <b className="title">{name}</b>
        {note}
        {time && <span className="dim time">{time}</span>}
        <span className="mono dim last" title={last}>{last}</span>
        {actions && <span className="acts" onClick={(e) => e.stopPropagation()}>{actions}</span>}
      </div>
      {open && (
        <>
          {command && (
            <div className="script-cmd">
              <code className="mono">{command}</code>
              <IconButton icon="copy" label={t("script.copyCmd")} onClick={() => copy(command)} />
            </div>
          )}
          <Log text={log} host={host} />
        </>
      )}
    </section>
  );
}

// The notification for a run script that ended after 10 s or more, as enabled in app prefs; none for setup, teardown
// or a stopped one (code null).
export function scriptDone(u: { name: string; code: number | null; startedAt?: number; endedAt?: number }, title: string) {
  if (!prefs().notify.script || u.code === null || u.name === "setup" || u.name === "teardown" || u.startedAt === undefined || u.endedAt === undefined || u.endedAt - u.startedAt < 10_000) return null;
  return u.code === 0 ? t("script.done", { title }) : t("script.doneFailed", { title, code: u.code });
}

// A run script's row: its title, status, and time (running: for how long; ended: how long ago, and how long it ran).
export const runRow = (s: ScriptState, now: number) => ({
  name: s.title ?? s.name,
  command: s.command,
  dot: s.running ? "accent pulse" : s.code == null ? "" : s.code === 0 ? "ok" : "err",
  state: s.running ? t("script.running") : s.code === undefined ? t("script.idle") : s.code === null ? t("script.stopped") : t("script.exit", { code: s.code }),
  time: !s.startedAt ? undefined
    : s.running || !s.endedAt ? fmtDuration(now - s.startedAt)
    : t("script.ago", { ago: ago(now - s.endedAt), took: fmtDuration(s.endedAt - s.startedAt) }),
});

// Two groups: setup and teardown, then the run scripts. The log fetched via script.log replaces what
// streamed in before it: one socket keeps order, so later chunks arrive after the reply and append.
function Scripts({ client, host, ws, tick, run, stop }: {
  client: Client; host: string; ws: Workspace; tick: number; run: (name: string) => void; stop: (names: string[]) => void;
}) {
  const [list, setList] = useState<Result<"script.list"> | null>(null);
  const [err, setErr] = useState("");
  const [logs, setLogs] = useState<Record<string, string>>({});
  const [now, setNow] = useState(Date.now);
  const [, bump] = useState(0);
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
  const ticking = !!list?.run.some((s) => s.running);
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), ticking ? 1000 : 30_000);
    return () => clearInterval(i);
  }, [ticking]);
  const setup = ws.setup;
  const row = (name: string) => ({ id: `${host}/${ws.id}/${name}`, host, changed: () => bump((n) => n + 1), log: logs[name] });

  if (err) return <div className="pad err">{err}</div>;
  if (!list) return <div className="dim pad">{t("common.loading")}</div>;
  return (
    <div className="scripts">
      <h4 className="group">{t("dock.setup")}</h4>
      <ScriptRow {...row("setup")} name="setup" dot={SETUP[setup?.state ?? ""] ?? ""} state={setupText(setup)}
        actions={<>
          <IconButton icon={setup?.state === "running" ? "refresh" : "play"} label={setup?.state === "running" ? t("panel.restart") : t("panel.run")} onClick={() => run("setup")} />
          {setup?.state === "running" && <IconButton icon="stop" label={t("panel.stop")} onClick={() => stop(["setup"])} />}
        </>} />
      <ScriptRow {...row("teardown")} name="teardown" dot="" state={t("script.notRun")} note={<span className="dim small">{t("panel.teardownNote")}</span>} />
      <h4 className="group">{t("dock.scripts")}</h4>
      {!list.run.length && <div className="dim pad">{t("panel.noRun")}</div>}
      {list.run.map((s) => (
        <ScriptRow key={s.name} {...row(s.name)} {...runRow(s, now)}
          note={s.default && <span className="dim small">{t("common.default")}</span>}
          actions={<>
            <IconButton icon={s.running ? "refresh" : "play"} label={s.running ? t("panel.restart") : t("panel.run")} onClick={() => run(s.name)} />
            {s.running && <IconButton icon="stop" label={t("panel.stop")} onClick={() => stop([s.name])} />}
          </>} />
      ))}
    </div>
  );
}
