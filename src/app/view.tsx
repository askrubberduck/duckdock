/** @jsxImportSource react */
// A view inside the app (factory-views, 06): its page in an iframe over the workspace area, as Factory and Work. A remote
// host's port is forwarded here first (url.forward); Open in browser is links.open, the old way and the TUI's.
import { useEffect, useState } from "react";
import { t } from "../i18n/index.ts";
import { links } from "./markdown.tsx";
import type { Client } from "./modals.tsx";
import { msg } from "./settings.tsx";
import { Empty, IconButton } from "./ui/ui.tsx";

// Which view: at is view.open's and view.run's params besides its name; target, the item's key or the workspace's name.
export type ViewAt = { workspace: string } | { project: string; key: string };
export type ShownView = { host: string; port: number; name: string; target: string; at: ViewAt };

export function ViewPane({ client, v, close }: { client: Pick<Client, "call" | "forwardPort">; v: ShownView; close: () => void }) {
  const [port, setPort] = useState(v.port); // the host's; a rebuild may move it
  const [local, setLocal] = useState<number | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "building" | "failed">("loading");
  const [err, setErr] = useState("");
  const [n, setN] = useState(0); // a reload: the iframe anew
  const fail = (e: unknown) => (setErr(msg(e)), setState("failed"));
  useEffect(() => {
    let live = true;
    setLocal(null);
    client.forwardPort(v.host, port).then((r) => live && setLocal(r.port), (e) => live && fail(e));
    return () => void (live = false);
  }, [v.host, port, n]); // a reload forwards again: serve reuses a forward that is up
  // Its own Esc (main.tsx's leaves it): back to what it opened over. An iframe with the focus keeps its keys.
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === "Escape" && !(e.target as Element | null)?.closest?.(".menu, .open-ask, .modal") && (e.preventDefault(), close());
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [close]);
  const reload = () => (setErr(""), setState("loading"), setN((x) => x + 1));
  const rebuild = () => (setErr(""), setState("building"), void client.call(v.host, "view.run", { ...v.at, name: v.name })
    .then((s) => (s.state === "failed" ? Promise.reject(new Error(s.log ?? "")) : client.call(v.host, "view.open", { ...v.at, name: v.name })))
    .then((r) => (setPort(r.port), reload()), fail));
  const browser = () => links.open(`http://localhost:${port}`, v.host);
  const tag = state === "building" ? "building" : state === "failed" ? "failed" : "ready";
  return (
    <section className="work view-pane" aria-label={v.name}>
      <div className="bar work-bar" data-tauri-drag-region>
        <span className="crumb"><b className="mono">{v.name}</b> <span className="dim">{v.target} · {v.host}</span></span>
        <span className={`fac-vtag ${tag === "ready" ? "ok" : tag === "failed" ? "err" : ""}`}>{t(`view.${tag}`)}</span>
        <span className="grow" />
        <button className="ghost sm" title={t("view.rebuildTip")} disabled={state === "building"} onClick={rebuild}>↻ {t("view.rebuildBtn")}</button>
        <IconButton icon="refresh" label={t("view.reload")} disabled={!local || state === "building"} onClick={reload} />
        <button className="sm" title={t("view.browserTip")} onClick={browser}>{t("view.browser")}</button>
        <IconButton icon="x" label={`${t("settings.close")} (esc)`} onClick={close} />
      </div>
      {err ? <div className="view-err"><Empty>{err}</Empty><button className="sm" onClick={browser}>{t("view.browser")}</button></div>
        : <div className="view-body">
          {(state !== "ready" || !local) && <span className="spin" aria-label={t("view.loading")} />}
          {local && state !== "building" && <iframe key={n} title={v.name} className={state === "ready" ? "on" : ""} src={`http://127.0.0.1:${local}/`} onLoad={() => setState("ready")}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads" />}
        </div>}
    </section>
  );
}
