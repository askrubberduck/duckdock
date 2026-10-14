/** @jsxImportSource react */
// Right panel for the selected workspace: Changes (diff.tsx), Files, Status. Refetches when `tick` moves
// (manual refresh or a turn_end in this workspace).
import { lazy, Suspense, useEffect, useState } from "react";
import { notify, type Key } from "../client/store.ts";
import type { Client } from "../client/types.ts";
import type { FileContent, Workspace, WorkspaceStatus } from "../protocol.ts";

const DiffView = lazy(() => import("./diff.tsx"));
export type PanelTab = "changes" | "files" | "status";

// Fetch on deps change; null while loading or after an error (toasted).
function useCall<T>(fn: () => Promise<T>, deps: unknown[]): T | null {
  const [v, setV] = useState<T | null>(null);
  useEffect(() => {
    let live = true;
    setV(null);
    fn().then((r) => live && setV(r), (e) => live && notify(`✕ ${e?.message ?? e}`));
    return () => void (live = false);
  }, deps);
  return v;
}

type Tree = Map<string, Tree | null>; // null = file
function tree(files: string[]): Tree {
  const root: Tree = new Map();
  for (const f of files) {
    const parts = f.split("/");
    let t = root;
    for (const dir of parts.slice(0, -1)) {
      if (!t.get(dir)) t.set(dir, new Map());
      t = t.get(dir)!;
    }
    t.set(parts.at(-1)!, null);
  }
  return root;
}

function TreeView({ t, prefix, open }: { t: Tree; prefix: string; open: (path: string) => void }) {
  const entries = [...t].sort(([a, x], [b, y]) => Number(!x) - Number(!y) || a.localeCompare(b)); // dirs first
  return (
    <>
      {entries.map(([name, sub]) => sub ? (
        <details key={name} className="dir">
          <summary>{name}/</summary>
          <TreeView t={sub} prefix={`${prefix}${name}/`} open={open} />
        </details>
      ) : (
        <div key={name} className="row file" onClick={() => open(prefix + name)}>{name}</div>
      ))}
    </>
  );
}

function Files({ client, host, ws, tick, editor }: { client: Client; host: string; ws: Workspace; tick: number; editor: (file?: string) => void }) {
  const list = useCall(() => client.call(host, "workspace.files", { id: ws.id }), [host, ws.id, tick]);
  const [path, setPath] = useState<string | null>(null);
  const [file, setFile] = useState<FileContent | null>(null);
  useEffect(() => setPath(null), [ws.id]);
  useEffect(() => {
    if (!path) return;
    let live = true;
    setFile(null);
    client.call(host, "workspace.read", { id: ws.id, path }).then(
      (r) => live && setFile(r),
      (e) => live && (setPath(null), notify(`✕ ${e?.message ?? e}`)),
    );
    return () => void (live = false);
  }, [host, ws.id, path, tick]);

  if (path) {
    return (
      <div className="fileview">
        <div className="panel-tools">
          <button onClick={() => setPath(null)}>← files</button>
          <span className="name mono" title={path}>{path}</span>
          <button title="Open file in editor" onClick={() => editor(path)}>open</button>
        </div>
        {!file ? <div className="dim pad">loading…</div>
          : file.binary ? <div className="dim pad">binary file, {file.size} bytes</div>
          : <>
              {file.truncated && <div className="note">showing the first 1 MB of {file.size} bytes</div>}
              <pre className="code">{file.text}</pre>
            </>}
      </div>
    );
  }
  return (
    <div className="files">
      {!list ? <div className="dim pad">loading…</div> : !list.files.length ? <div className="dim pad">no files</div> : <TreeView t={tree(list.files)} prefix="" open={setPath} />}
      {list?.truncated && <div className="dim pad">list truncated</div>}
    </div>
  );
}

function Status({ client, host, ws, tick }: { client: Client; host: string; ws: Workspace; tick: number }) {
  const st = useCall<WorkspaceStatus>(() => client.call(host, "workspace.status", { id: ws.id }), [host, ws.id, tick]);
  if (!st) return <div className="dim pad">loading…</div>;
  const n = (x: number | null) => (x === null ? "—" : String(x));
  return (
    <div className="status pad">
      <dl>
        <dt>mode</dt><dd>{ws.mode}</dd>
        <dt>dir</dt><dd className="mono">{ws.dir}</dd>
        <dt>branch</dt><dd>{st.branch ?? "—"}</dd>
        <dt>base</dt><dd>{st.baseBranch ?? "—"} <span className="dim mono">{st.baseSha?.slice(0, 8)}</span></dd>
        <dt>ahead / behind</dt><dd>{n(st.ahead)} / {n(st.behind)}</dd>
        <dt>dirty</dt><dd>{n(st.dirty)}</dd>
      </dl>
      <h4>chats</h4>
      {!st.sessions.length && <div className="dim">none</div>}
      {st.sessions.map((s) => (
        <div key={s.id} className={`row st-${s.status}`}>
          <span className="name"><span className="sid">{s.id}</span> {s.title}</span>
          <span className="dim small">{s.agent} · {s.status} · ${s.costUsd.toFixed(4)}</span>
        </div>
      ))}
    </div>
  );
}

export function Panel({ client, host, ws, chat, tick, tab, setTab, refresh, editor, close }: {
  client: Client;
  host: string;
  ws: Workspace;
  chat?: { id: string; k: Key };
  tick: number;
  tab: PanelTab;
  setTab: (t: PanelTab) => void;
  refresh: () => void;
  editor: (file?: string) => void;
  close: () => void;
}) {
  return (
    <aside className="panel">
      <div className="bar">
        <div className="tabs">
          {(["changes", "files", "status"] as const).map((t) => (
            <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>{t}</button>
          ))}
        </div>
        <div className="acts">
          <button title="Refresh" onClick={refresh}>↻</button>
          <button className="x" title="Hide panel (⌘D)" onClick={close}>×</button>
        </div>
      </div>
      {tab === "changes" && (
        <Suspense fallback={<div className="dim pad">loading diff…</div>}>
          <DiffView client={client} host={host} ws={ws.id} chat={chat} tick={tick} />
        </Suspense>
      )}
      {tab === "files" && <Files client={client} host={host} ws={ws} tick={tick} editor={editor} />}
      {tab === "status" && <Status client={client} host={host} ws={ws} tick={tick} />}
    </aside>
  );
}
