/** @jsxImportSource react */
// The phone's side of pairing (serve --remote, remote.ts): the page has no device token, or its token no longer
// pairs. GET /pair names the node and the tailnet login the request came with; POST /pair spends the code the Mac
// shows (Settings › Devices, devices.tsx) for a token, kept in localStorage. One refusal for a wrong, expired or used
// code: the server says no more.
import { type ReactNode, useState } from "react";
import { t } from "../i18n/index.ts";
import { Icon } from "./ui/icons.tsx";

export const TOKEN = "duckdock.device";
// moved: the panel left this machine for that origin (remote-cli.ts give: tailscale serves a static /pair here).
export type Who = { node: string | null; login: string; owner: boolean; paired: boolean; moved?: string };
// code: type it; done: paired; error: the code was refused; revoked: the token no longer pairs; foreign: this login
// (or none: a guest, a tagged node) may not pair; offline: the Mac does not answer (asleep, serve --remote down).
export type PairState = "code" | "done" | "error" | "revoked" | "foreign" | "offline";
const ALPHABET = /[^A-HJKMNP-Z2-9]/g; // devices.ts's: no 0/O, 1/I/L
export const typed = (s: string) => s.toUpperCase().replace(ALPHABET, "").slice(0, 8);

// null: refused (403: no tailnet login came with the request); anything else that fails throws (tailscale serve
// answers 502 while serve --remote is down).
export async function who(token?: string | null): Promise<Who | null> {
  const r = await fetch("/pair", { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (r.status === 403) return null;
  if (!r.ok) throw new Error(`GET /pair: ${r.status}`);
  return r.json();
}
// Where a device goes when the panel moved (ws.ts moved): the new origin, its token in the fragment (never sent to a
// server); none for an origin that is not https.
export const movedUrl = (origin: string, token: string) => (/^https:\/\/[\w.-]+(:\d+)?$/.test(origin) ? `${origin}/#token=${token}` : undefined);
// The page goes to where the panel moved, its token along; false: not an https origin, or this one.
export const goMoved = (origin: string, token: string | null) => {
  const u = movedUrl(origin, token ?? "");
  if (!u || origin === location.origin) return false;
  location.replace(token ? u : `${origin}/`);
  return true;
};
// ws.ts's question after a failed connect: false only when the server says this token no longer pairs here. Moved: the
// app goes there (true: the socket keeps trying until the page is replaced).
export const stillPairs = (token: string) => who(token).then((w) => (w?.moved && goMoved(w.moved, token)) || !!w?.paired, () => true);

// The remote app's start: a token that still pairs goes on to the app (start); else the pairing screen. A code in the
// fragment (the Mac's QR) is taken and dropped from the address; so is a token (the panel moved here from another
// machine: movedUrl), kept only if it pairs here. revoked: the app's socket was closed by a revoke (ws.ts).
export async function remoteBoot(render: (el: ReactNode) => void, start: (token: string) => void, revoked = false) {
  const code = /^#pair=([\w-]+)$/.exec(location.hash)?.[1], carried = /^#token=([0-9a-f]{64})$/.exec(location.hash)?.[1];
  if (code || carried) history.replaceState(null, "", location.pathname + location.search);
  if (carried) localStorage.setItem(TOKEN, carried);
  if (revoked) localStorage.removeItem(TOKEN);
  const token = localStorage.getItem(TOKEN);
  let w: Who | null;
  try { w = await who(token); } catch { return token ? start(token) : render(<Pair who={null} init="offline" />); } // the Mac is away: the app says offline
  if (w?.moved && goMoved(w.moved, token)) return;
  if (token && w?.paired) return start(token);
  if (token && w) localStorage.removeItem(TOKEN);
  render(<Pair who={w} init={!w?.owner ? "foreign" : token || revoked ? "revoked" : "code"} code={code} />);
}

export function Pair({ who: w, init, code: initCode = "", post = (code) => fetch("/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) }), open = () => location.reload() }: {
  who: Who | null;
  init: PairState;
  code?: string;
  post?: (code: string) => Promise<Response>;
  open?: () => void; // done: on to the app; offline: try again
}) {
  const [st, setSt] = useState(init);
  const [code, setCode] = useState(typed(initCode));
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const r = await post(code);
      if (!r.ok) return setSt(r.status === 403 ? "error" : "offline"); // 403: the code was spent; else it never got there
      const p = (await r.json()) as { token: string; name: string };
      localStorage.setItem(TOKEN, p.token);
      setName(p.name);
      setSt("done");
    } catch {
      setSt("offline");
    } finally {
      setBusy(false);
    }
  };
  const cells = (c: string, cur = false) => (
    <div className="pair-cells" aria-hidden="true">
      {[...Array(8)].map((_, i) => [i === 4 && <i key="gap" />, <b key={i} className={cur && i === c.length ? "cur" : undefined}>{c[i] ?? ""}</b>])}
    </div>
  );
  const kv = (rows: [string, string | undefined][]) => (
    <dl className="pair-kv">{rows.filter(([, v]) => v).map(([k, v]) => [<dt key={`${k}t`}>{k}</dt>, <dd key={`${k}d`}>{v}</dd>])}</dl>
  );
  const mac = w?.node ?? undefined;
  const hero = (icon: "check" | "x" | "key" | null, title: string, note: string) => (
    <div className="pair-hero">
      {icon ? <span className={`pair-badge ${icon === "check" ? "ok" : "err"}`}><Icon name={icon} /></span> : <span className="logo" role="img" aria-label="duckdock" />}
      <h2>{title}</h2>
      <p className="dim">{note}</p>
    </div>
  );
  return (
    <div className="pair-screen" data-state={st}>
      <main>
        {st === "code" && <>
          {hero(null, t("pair.title"), t("pair.note"))}
          <label className="pair-entry">
            {cells(code, true)}
            <input name="pair-code" aria-label={t("devices.code")} value={code} autoFocus autoCapitalize="characters" autoComplete="one-time-code" autoCorrect="off" spellCheck={false}
              onChange={(e) => setCode(typed(e.target.value))} onKeyDown={(e) => e.key === "Enter" && code.length === 8 && !busy && void submit()} />
          </label>
          {kv([[t("pair.mac"), mac], [t("pair.login"), w?.login && `${w.login} ✓`]])}
        </>}
        {st === "done" && <>
          {hero("check", t("pair.okTitle"), t("pair.okNote"))}
          {kv([[t("pair.device"), name], [t("pair.mac"), mac], [t("pair.login"), w?.login]])}
        </>}
        {st === "error" && <>
          {hero("x", t("pair.errTitle"), t("pair.errNote"))}
          <div className="pair-dim">{cells(code)}</div>
        </>}
        {st === "revoked" && hero("key", t("pair.revTitle"), t("pair.revNote"))}
        {st === "foreign" && hero("key", t("pair.tailTitle"), t("pair.tailNote"))}
        {st === "offline" && hero("x", t("pair.offTitle"), t("pair.offNote"))}
      </main>
      <div className="pair-dock">
        {st === "code" && <><div className="dim small">{t("pair.hint")}</div>
          <button className="primary" disabled={code.length !== 8 || busy} onClick={() => void submit()}>{busy && <span className="spin" />}{t("pair.pair")}</button></>}
        {st === "done" && <button className="primary" onClick={open}>{t("pair.open")}</button>}
        {st === "error" && <button className="primary" onClick={() => (setCode(""), setSt("code"))}>{t("pair.again")}</button>}
        {st === "revoked" && <button className="primary" onClick={() => (setCode(""), setSt("code"))}>{t("pair.pairAgain")}</button>}
        {st === "offline" && <button className="primary" onClick={open}>{t("pair.retry")}</button>}
      </div>
    </div>
  );
}
