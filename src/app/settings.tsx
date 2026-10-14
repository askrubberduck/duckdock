/** @jsxImportSource react */
// Settings screen (⌘,): full screen, left navigation App / Hosts → host / Projects → host / project, each
// a page of sections. Atomic values (segments, radios, one-line fields on blur/Enter) save at once with a
// small saved/failed mark; composite edits (env tables, scripts, local overrides) collect in a draft
// with a dirty footer (⌘S / Discard). Saves send a JSON merge patch from the loaded copy to the edited
// one; hostd validates and its error shows inline. App prefs live in this browser only.
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { changed, getVersion, key, notify, state, subscribe } from "../client/store.ts";
import type { Client, HostState } from "../client/types.ts";
import { langOf, locale, setLang, t, tn } from "../i18n/index.ts";
import { AGENTS, type AgentAuth, type AgentKind, type AgentSettings, type HostSettings, type Project, type ProjectSettings, type TrustMode } from "../protocol.ts";
import { load, ModelPicker, peek } from "./models.tsx";
import { Icon } from "./ui/icons.tsx";
import { Chip, Seg } from "./ui/menu.tsx";
import { Confirm, IconButton } from "./ui/ui.tsx";

export interface Prefs {
  fontSize: number;
  fontFamily: string;
  scrollback: number;
  editor: "code" | "zed" | "custom";
  editorTemplate: string; // custom: argv words, {dir} {file} {host} substituted by serve
  notify: { approval: boolean; turn: boolean; error: boolean };
  lang: "auto" | "en" | "ru"; // auto: the browser's language
  theme: "system" | "light" | "dark"; // system: the OS scheme
  showCost: boolean; // turn cost in chat and the Status panel (an API-equivalent estimate)
  recent: string[]; // "host/workspaceId", last picked first (palette)
  recentDirs: Record<string, string[]>; // host -> parents of the last added project paths (folder picker)
}
const PREFS_KEY = "duckdock.prefs"; // index.html reads its theme before the first paint
const DEFAULTS: Prefs = {
  fontSize: 12, fontFamily: "Menlo, Monaco, monospace", scrollback: 5000, editor: "code", editorTemplate: "subl {file}",
  notify: { approval: true, turn: true, error: true }, lang: "auto", theme: "system", showCost: false, recent: [], recentDirs: {},
};
let cached: Prefs | null = null;
export function prefs(): Prefs {
  if (cached) return cached;
  let saved: Partial<Prefs> = {};
  try {
    saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") ?? {};
  } catch {}
  return apply(cached = { ...DEFAULTS, ...saved, notify: { ...DEFAULTS.notify, ...saved.notify } });
}
export function setPrefs(p: Partial<Prefs>) {
  cached = { ...prefs(), ...p };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(cached));
  } catch {}
  apply(cached);
  changed();
}
function apply(p: Prefs) {
  const l = p.lang === "auto" ? langOf(globalThis.navigator?.language) : p.lang;
  setLang(l);
  if (typeof document !== "undefined") {
    const el = document.documentElement;
    el.lang = l;
    if (p.theme === "system") delete el.dataset.theme;
    else el.dataset.theme = p.theme;
  }
  return p;
}
prefs(); // the language and theme are set before the first render

export const trustTip = (c: Project["trustColor"]) => t(`trust.${c}`);

export const LOGIN: Record<AgentKind, (remote: boolean) => string[]> = {
  claude: () => ["claude", "auth", "login"],
  codex: (remote) => (remote ? ["codex", "login", "--device-auth"] : ["codex", "login"]),
  opencode: () => ["opencode", "auth", "login"],
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
// Merge patch turning a into b: keys gone from b become null; arrays and scalars replace.
export function diffPatch(a: unknown, b: unknown): unknown {
  if (!isObj(a) || !isObj(b)) return b;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(a)) if (!(k in b)) out[k] = null;
  for (const [k, v] of Object.entries(b)) if (JSON.stringify(a[k]) !== JSON.stringify(v)) out[k] = diffPatch(a[k], v);
  return out;
}
// Drops empty strings and the objects they leave empty, so a cleared field deletes its setting.
export function prune(v: unknown): any {
  if (!isObj(v)) return v === "" ? undefined : v;
  const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, prune(x)]).filter(([, x]) => x !== undefined));
  return Object.keys(o).length ? o : undefined;
}
const patch = (a: unknown, b: unknown) => diffPatch(prune(a) ?? {}, prune(b) ?? {});
const empty = (p: unknown) => JSON.stringify(p) === "{}";

const msg = (e: any) => String(e?.message ?? e);
// Fetches on deps change; reload fetches again and resolves once the new value is in. The value is
// null until it lands only when `reset` changes; otherwise the old value (and any form built on it)
// stays meanwhile. err: the failure's message; the value is null then.
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[], reset = deps): [T | null, string, () => Promise<void>] {
  const [v, setV] = useState<T | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => setV(null), reset);
  const get = (live = () => true) => fn().then((r) => live() && (setErr(""), setV(r)), (e) => live() && (setV(null), setErr(msg(e))));
  useEffect(() => {
    let live = true;
    get(() => live);
    return () => void (live = false);
  }, deps);
  return [v, err, () => get().then(() => {})];
}

// Runs a save or an action: "saving…", then "saved ✓" for a moment, or hostd's error inline.
function useSave() {
  const [st, setSt] = useState<"" | "busy" | "ok">("");
  const [err, setErr] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const go = (p: () => Promise<unknown>) => {
    clearTimeout(timer.current);
    setSt("busy");
    setErr("");
    return p().then(
      () => (setSt("ok"), (timer.current = setTimeout(() => setSt(""), 2000)), true),
      (e) => (setSt(""), setErr(msg(e)), false),
    );
  };
  return { st, err, busy: st === "busy", go, reset: () => (clearTimeout(timer.current), setSt(""), setErr("")) };
}
type Save = ReturnType<typeof useSave>;
const Mark = ({ s }: { s: Save }) =>
  s.st === "busy" ? <span className="mark dim">{t("settings.saving")}</span>
  : s.st === "ok" ? <span className="mark ok">{t("settings.saved")}</span>
  : s.err ? <span className="mark err">{t("settings.failed")}</span> : null;

const Field = ({ label, value, set, hint, area, ...rest }: { label: string; value: string; set: (v: string) => void; hint?: string; area?: boolean } & React.InputHTMLAttributes<HTMLInputElement>) => (
  <label className="field">
    <span>{label}</span>
    {area ? <textarea rows={3} value={value} onChange={(e) => set(e.target.value)} placeholder={rest.placeholder} /> : <input value={value} onChange={(e) => set(e.target.value)} {...rest} />}
    {hint && <small className="dim">{hint}</small>}
  </label>
);

// One-line field saved on blur or Enter when its trimmed text differs from the saved value. A failed
// save leaves the text unsaved (marked; blur, Enter or unmount try again); an edit still pending when
// the screen closes or the page changes is saved on unmount, with a toast if that fails too.
function AutoField({ label, value, save, hint, className = "", ...rest }: { label: string; value: string; save: (v: string) => Promise<boolean>; hint?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  const [v, setV] = useState(value);
  const [bad, setBad] = useState(false);
  useEffect(() => setV(value), [value]);
  const sent = useRef<string | null>(null); // in flight or saved, so blur and unmount do not send it twice
  const commit = () => {
    const x = v.trim();
    if (x === value || x === sent.current) return;
    sent.current = x;
    save(x).then((ok) => (setBad(!ok), ok || (sent.current = null)));
  };
  const flush = useRef(() => {});
  flush.current = () => {
    const x = v.trim();
    if (x !== value && x !== sent.current) save(x).then((ok) => ok || notify(`✕ ${label}: ${t("settings.failed")}`));
  };
  useEffect(() => () => flush.current(), []);
  return <Field label={label} value={v} set={setV} hint={hint} className={`${className}${bad ? " bad" : ""}`} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} {...rest} />;
}

type Rows = [string, string][];
const rowsOf = (o?: Record<string, string>): Rows => Object.entries(o ?? {});
const objOf = (r: Rows) => Object.fromEntries(r.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v]));
// at: where hostd's errors put this table ("local.env"), so a row its error names is marked.
function KV({ rows, set, err = "", at = "" }: { rows: Rows; set: (r: Rows) => void; err?: string; at?: string }) {
  const edit = (i: number, j: 0 | 1, v: string) => set(rows.map((r, n) => (n === i ? (j ? [r[0], v] : [v, r[1]]) : r)));
  return (
    <div className="kv">
      {rows.map(([k, v], i) => (
        <div key={i} className={`kv-row${at && k.trim() && err.includes(`${at}.${k.trim()} `) ? " bad" : ""}`}>
          <input className="mono" value={k} placeholder="NAME" spellCheck={false} onChange={(e) => edit(i, 0, e.target.value)} />
          <input className="mono" value={v} placeholder={t("settings.kvValue")} spellCheck={false} onChange={(e) => edit(i, 1, e.target.value)} />
          <IconButton icon="x" className="rm" label={t("common.remove")} onClick={() => set(rows.filter((_, n) => n !== i))} />
        </div>
      ))}
      <button className="add-row" onClick={() => set([...rows, ["", ""]])}>{t("settings.addVar")}</button>
    </div>
  );
}

// Text with a "\0" where ${secret:NAME} goes, shown as code.
const withRef = (s: string) => s.split("\0").flatMap((x, i) => (i ? [<code key={i}>${"{secret:NAME}"}</code>, x] : [x]));

const Err = ({ e }: { e: string }) => (e ? <div className="banner err">{e}</div> : null);

// The open page's section to scroll to, and the dirty-draft hookup between a page and the screen.
// foot: the screen's footer slot, below the scrolling body.
const Ctx = createContext<{ target: string; jump: number; foot: HTMLElement | null; setDirty: (on: boolean) => void; leaving: boolean; stay: () => void; leave: () => void }>(null!);

function Sec({ id, title, note, head, children, className = "" }: { id: string; title: string; note?: string; head?: ReactNode; children: ReactNode; className?: string }) {
  const c = useContext(Ctx);
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => void (c.target === id && ref.current?.scrollIntoView({ block: "start" })), [c.target, c.jump]);
  return (
    <section ref={ref} id={`sec-${id}`} className={`card ${className}`}>
      <header><b>{title}</b>{note && <span className="dim">{note}</span>}{head}</header>
      {children}
    </section>
  );
}

// Sticky footer while a page's draft differs from the saved settings; ⌘S saves it. When the user
// leaves the page meanwhile, it asks to discard first.
function Dirty({ on, save, discard, s }: { on: boolean; save: () => void; discard: () => void; s: Save }) {
  const c = useContext(Ctx);
  const ref = useRef(save);
  ref.current = s.busy ? () => {} : save;
  useEffect(() => (c.setDirty(on), () => c.setDirty(false)), [on]);
  useEffect(() => {
    if (!on) return;
    const k = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && e.key === "s" && (e.preventDefault(), ref.current());
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [on]);
  if (!on || !c.foot) return null;
  return createPortal(<>
    {s.err && <div className="banner err">{s.err}</div>}
    {c.leaving ? (
    <div className="dirty">
      <span className="grow">{t("settings.leaveQ")}</span>
      <button className="danger" onClick={() => (discard(), c.leave())}>{t("settings.discardLeave")}</button>
      <button autoFocus onClick={c.stay}>{t("settings.stay")}</button>
    </div>
  ) : (
    <div className="dirty">
      <span className="grow">{t("settings.unsaved")}</span>
      <button onClick={() => (s.reset(), discard())} disabled={s.busy}>{t("settings.discard")}</button>
      <button className="primary" onClick={save} disabled={s.busy}>{t("common.save")} <kbd>{/Mac/.test(navigator.platform) ? "⌘S" : "Ctrl+S"}</kbd></button>
    </div>
  )}
  </>, c.foot);
}

function AgentCard({ a, cur, auth, host, connected, installed, login, setHost, env, setEnv, err, call }: {
  a: AgentKind; cur: AgentSettings; auth?: AgentAuth; host: string; connected: boolean; installed: boolean;
  login: () => void; setHost: (patch: unknown) => Promise<unknown>; env: Rows; setEnv: (r: Rows) => void; err: string; call: Client["call"];
}) {
  const s = useSave();
  const set = (k: keyof AgentSettings) => (v: string) => s.go(() => setHost({ agents: { [a]: { [k]: v || null } } }));
  useSyncExternalStore(subscribe, getVersion);
  const [picking, setPicking] = useState(false);
  const list = peek(host, a);
  const listed = !!list && !list.error;
  const favs = cur.favorites ?? [];
  const def = list?.models.find((m) => m.isDefault);
  const chosen = list?.models.find((m) => m.id === (cur.model ?? def?.id));
  const name = (id: string) => list?.models.find((m) => m.id === id)?.name ?? id;
  const loginCmd = LOGIN[a](host !== "local").join(" ");
  // Quick toggles build on each other: while saves run, the ref holds the favorites they will leave.
  const latest = useRef(favs);
  if (!s.busy) latest.current = favs;
  const star = (id: string) => {
    const f = latest.current;
    const next = (latest.current = f.includes(id) ? f.filter((x) => x !== id) : [...f, id]);
    s.go(() => setHost({ agents: { [a]: { favorites: next } } }));
  };
  const pickModel = (id: string) => {
    const m = list?.models.find((x) => x.id === id);
    s.go(() => setHost({ agents: { [a]: { model: id, ...(cur.effort && m && !m.efforts.includes(cur.effort) && { effort: null }) } } }));
  };
  return (
    <div className="agent-card">
      <header>
        <b>{a}</b>
        {auth && <span className={`badge ${AUTH[auth.auth]}`}>{t(`auth.${auth.auth}`)}</span>}
        <span className="dim grow">{auth?.detail}</span>
        <Mark s={s} />
        <button disabled={!connected || !installed} title={t("settings.hosts.loginTip", { host, command: LOGIN[a](host !== "local").join(" ") })} onClick={login}>{t("settings.hosts.login")}</button>
      </header>
      {auth?.warning && <div className="banner warn">{auth.warning}</div>}
      <AutoField label={t("settings.agents.binary")} value={cur.binary ?? ""} save={set("binary")} placeholder={t("settings.agents.binaryPlaceholder")} className="mono" name={`${a}-binary`} />
      <div className="field">
        <span>{t("settings.agents.model")}</span>
        <span className="chips">
          <button type="button" className="chip" name={`${a}-model`} disabled={!connected} onClick={() => (load(call, host, a), setPicking(true))}>
            {cur.model ? name(cur.model) : `${t("settings.agents.agentDefault")}${def ? ` · ${def.name}` : ""}`}<Icon name="chevronDown" size={12} />
          </button>
          {cur.model && <IconButton icon="x" label={t("models.reset")} onClick={() => set("model")("")} />}
          <IconButton icon="refresh" label={t("models.refresh")} disabled={!connected || !installed || list === null} onClick={() => load(call, host, a, undefined, true)} />
          {favs.length > 0 && <span className="dim small">★ {favs.map((id) => (listed && !list.models.some((m) => m.id === id) ? `${id} (${t("models.unavailable")})` : name(id))).join(", ")}</span>}
        </span>
        {!installed ? <small className="dim">{t("models.cliMissing", { agent: a })}</small>
          : list === null ? <small className="dim">{t("common.loading")}</small>
          : list?.error ? <div className="banner err">{list.error}</div>
          : a === "opencode" && listed && list.models.length > 0 && list.models.every((m) => m.id.startsWith("opencode/")) ? <small className="warn">{t("models.freeOnly", { command: loginCmd })}</small>
          : auth?.auth === "missing" ? <small className="warn">{t("models.loginHint", { command: loginCmd })}</small>
          : null}
      </div>
      {chosen ? (chosen.efforts.length > 0 || cur.effort) && (
        <div className="field">
          <span>{t("settings.agents.effort")}</span>
          <span className="chips">
            <Chip name={`${a}-effort`} value={cur.effort ?? ""} onChange={set("effort")}
              options={[{ value: "", label: `${t("settings.agents.agentDefault")}${chosen.defaultEffort ? ` · ${chosen.defaultEffort}` : ""}` },
                ...[...new Set([...chosen.efforts, ...(cur.effort ? [cur.effort] : [])])].map((e) => ({ value: e, label: e }))]} />
          </span>
        </div>
      ) : (
        <AutoField label={t("settings.agents.effort")} value={cur.effort ?? ""} save={set("effort")} placeholder={t("settings.agents.agentDefault")} name={`${a}-effort`}
          hint={t("settings.agents.effortHint", { levels: "low|medium|high|xhigh|max" })} />
      )}
      {picking && <ModelPicker list={list} favorites={favs} value={cur.model ?? ""} pick={pickModel} star={star} close={() => setPicking(false)} />}
      <div className="field">
        <span>{t("settings.agents.defaultPermission")}</span>
        <Seg name={`${a}-permission`} value={cur.defaultPermission ?? ""} onChange={set("defaultPermission")}
          options={[{ value: "", label: t("settings.agents.defaultBypass") }, { value: "bypass", label: "bypass" }, { value: "ask", label: "ask" }]} />
      </div>
      <Err e={s.err} />
      <div className="field"><span>{t("settings.tab.env")}</span><KV rows={env} set={setEnv} err={err} at={`host.agents.${a}.env`} /></div>
    </div>
  );
}

function Secrets({ client, host }: { client: Client; host: string }) {
  const [list, err, reload] = useLoad(() => client.call(host, "secret.list", {}), [host]);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [repl, setRepl] = useState<{ name: string; value: string } | null>(null);
  const s = useSave();
  const set = (n: string, v: string) => s.go(() => client.call(host, "secret.set", { name: n, value: v }).then(reload));
  return (
    <Sec id="secrets" title={t("settings.tab.secrets")} head={<><span className="grow" /><Mark s={s} /></>}>
      <p className="dim">{withRef(t("settings.secrets.intro", { host, ref: "\0" }))}</p>
      <form className="secret-add" onSubmit={(e) => {
        e.preventDefault();
        set(name.trim(), value).then((ok) => ok && (setName(""), setValue("")));
      }}>
        <input className="mono" name="secret-name" placeholder="NAME" value={name} onChange={(e) => setName(e.target.value)} required spellCheck={false} />
        <input type="password" name="secret-value" autoComplete="new-password" placeholder={t("settings.secrets.value")} value={value} onChange={(e) => setValue(e.target.value)} required />
        <button className="primary" disabled={s.busy}>{t("settings.secrets.save")}</button>
      </form>
      <Err e={s.err || err} />
      {list && !list.length && <div className="dim">{t("settings.secrets.none")}</div>}
      {list?.map((x) => (
        <div key={x.name} className="secret-row">
          <span className="mono">{x.name}</span>
          <span className="dim small grow">{t("settings.secrets.updated", { date: new Date(x.updatedAt).toLocaleString(locale()) })}</span>
          {repl?.name === x.name ? (
            <form className="confirm" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setRepl(null))} onSubmit={(e) => (e.preventDefault(), set(x.name, repl.value).then((ok) => ok && setRepl(null)))}>
              <input type="password" autoFocus autoComplete="new-password" placeholder={t("settings.secrets.newValue")} value={repl.value} onChange={(e) => setRepl({ ...repl, value: e.target.value })} required />
              <button className="primary" disabled={s.busy}>{t("common.save")}</button>
              <button type="button" onClick={() => setRepl(null)}>{t("settings.cancel")}</button>
            </form>
          ) : <button onClick={() => setRepl({ name: x.name, value: "" })}>{t("settings.secrets.replace")}</button>}
          <Confirm label={t("settings.secrets.delete")} act={() => s.go(() => client.call(host, "secret.delete", { name: x.name }).then(reload))} />
        </div>
      ))}
    </Sec>
  );
}

function HostPage({ client, h, login, remove }: { client: Client; h: HostState; login: (host: string, a: AgentKind) => void; remove: () => void }) {
  const host = h.name;
  const [v, err, reload] = useLoad(() => client.call(host, "settings.get", {}), [host, h.connected], [host]);
  const [st, stErr, recheck] = useLoad(() => client.call(host, "host.status", {}), [host, h.connected], [host]);
  const [draft, setDraft] = useState<Record<"env" | AgentKind, Rows> | null>(null);
  const save = useSave();
  if ((!v && !err) || (!st && !stErr)) return <div className="dim">{t("common.loading")}</div>;
  const hs: HostSettings = v?.host ?? {};
  const d = draft ?? { env: rowsOf(hs.env), ...(Object.fromEntries(AGENTS.map((a) => [a, rowsOf(hs.agents?.[a]?.env)])) as Record<AgentKind, Rows>) };
  const edit = (k: keyof typeof d) => (r: Rows) => setDraft({ ...d, [k]: r });
  const env = patch(hs.env, objOf(d.env));
  const agents = Object.fromEntries(AGENTS.map((a) => [a, { env: patch(hs.agents?.[a]?.env, objOf(d[a])) }]).filter(([, x]: any) => !empty(x.env)));
  const next = { ...(!empty(env) && { env }), ...(!empty(agents) && { agents }) };
  const setHost = (p: unknown) => client.call(host, "settings.setHost", { patch: p }).then(reload);
  return (
    <>
      <Sec id="status" title={t("settings.sec.status")} head={<>{!h.connected && <span className="dim">{t("common.disconnected")}</span>}<span className="grow" /><IconButton icon="refresh" label={t("settings.hosts.recheck")} onClick={recheck} /></>}>
        <Err e={stErr} />
        {st && (
          <table className="table tools">
            <tbody>
              {Object.entries(st.tools).map(([tool, s]) => (
                <tr key={tool}>
                  <td>{tool}</td>
                  <td className="mono">{s ? s.version ?? "?" : <span className="err">{t("settings.hosts.missing")}</span>}</td>
                  <td className="mono dim">{s?.path}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Sec>
      <Sec id="agents" title={t("settings.tab.agents")}>
        <Err e={err} />
        {v && AGENTS.map((a) => (
          <AgentCard key={a} a={a} cur={hs.agents?.[a] ?? {}} auth={st?.agents[a]} host={host} connected={h.connected} installed={!!st?.tools[a]}
            login={() => login(host, a)} setHost={setHost} env={d[a]} setEnv={edit(a)} err={save.err} call={(...x) => client.call(...x)} />
        ))}
      </Sec>
      <Secrets client={client} host={host} />
      <Sec id="env" title={t("settings.tab.env")} head={<><span className="grow" /><Mark s={save} /></>}>
        <p className="dim">{withRef(t("settings.env.intro", { host, ref: "\0" }))}</p>
        <Err e={err} />
        {v && <KV rows={d.env} set={edit("env")} err={save.err} at="host.env" />}
      </Sec>
      {host !== "local" && (
        <Sec id="danger" title={t("settings.danger")} className="danger-zone">
          <div className="danger-row"><span className="grow">{t("settings.removeHostNote")}</span><Confirm danger label={t("settings.hosts.remove")} act={remove} /></div>
        </Sec>
      )}
      <Dirty on={!empty(next)} s={save} discard={() => setDraft(null)} save={() => save.go(() => setHost(next)).then((ok) => ok && setDraft((x) => (x === draft ? null : x)))} />
    </>
  );
}

const MODES: TrustMode[] = ["ask", "trusted", "unsafe"];
const AUTH = { ok: "ok", missing: "err", unknown: "warn" } as const;
const TRUST = { none: "", trusted: "ok", changed: "err", untrusted: "warn" } as const;

function LocalForm({ cur, save, discard, s: sv }: { cur: ProjectSettings; save: (patch: unknown) => void; discard: () => void; s: Save }) {
  const [env, setEnv] = useState(rowsOf(cur.env));
  const [f, setF] = useState({
    setup: cur.scripts?.setup ?? "", teardown: cur.scripts?.teardown ?? "", runMode: cur.scripts?.runMode ?? "",
    branchPrefix: cur.branchPrefix ?? "", prompt: cur.prompt ?? "", files: (cur.files ?? []).join("\n"),
  });
  const [run, setRun] = useState(Object.entries(cur.scripts?.run ?? {}).map(([name, r]) => ({ name, command: r.command, cwd: r.cwd ?? "", default: !!r.default })));
  const s = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const editRun = (i: number, p: Partial<(typeof run)[number]>) => setRun(run.map((r, n) => (n === i ? { ...r, ...p } : r)));
  const files = f.files.split("\n").map((x) => x.trim()).filter(Boolean);
  const next: ProjectSettings = {
    env: objOf(env),
    scripts: {
      setup: f.setup, teardown: f.teardown, runMode: f.runMode,
      run: Object.fromEntries(run.filter((r) => r.name.trim()).map((r) => [r.name.trim(), { command: r.command, cwd: r.cwd, ...(r.default && { default: true }) }])),
    },
    branchPrefix: f.branchPrefix, prompt: f.prompt, ...(files.length && { files }),
  };
  const p = patch(cur, next);
  return (
    <>
      <div className="field"><span>{t("settings.tab.env")}</span><KV rows={env} set={setEnv} err={sv.err} at="local.env" /></div>
      <Field label="setup" value={f.setup} set={s("setup")} className="mono" placeholder={t("settings.project.setupPlaceholder")} />
      <Field label="teardown" value={f.teardown} set={s("teardown")} className="mono" placeholder={t("settings.project.teardownPlaceholder")} />
      <div className="field">
        <span>{t("settings.project.runMode")}</span>
        <Seg value={f.runMode} onChange={s("runMode")} options={[
          { value: "", label: t("settings.project.runModeDefault") },
          { value: "concurrent", label: t("settings.project.concurrent") },
          { value: "nonconcurrent", label: t("settings.project.nonconcurrent") },
        ]} />
      </div>
      <div className="field">
        <span>{t("settings.project.runScripts")}</span>
        <div className="kv">
          {run.map((r, i) => (
            <div key={i} className="kv-row run-row">
              <input className="mono" value={r.name} placeholder={t("common.name")} onChange={(e) => editRun(i, { name: e.target.value })} />
              <input className="mono" value={r.command} placeholder={t("common.command")} onChange={(e) => editRun(i, { command: e.target.value })} />
              <input className="mono" value={r.cwd} placeholder="cwd" onChange={(e) => editRun(i, { cwd: e.target.value })} />
              <label title={t("settings.project.defaultTip")}><input type="radio" checked={r.default} onChange={() => setRun(run.map((x, n) => ({ ...x, default: n === i })))} /> {t("common.default")}</label>
              <IconButton icon="x" className="rm" label={t("common.remove")} onClick={() => setRun(run.filter((_, n) => n !== i))} />
            </div>
          ))}
          <button className="add-row" onClick={() => setRun([...run, { name: "", command: "", cwd: "", default: !run.length }])}>{t("settings.project.addScript")}</button>
        </div>
      </div>
      <Field label={t("settings.project.files")} area value={f.files} set={s("files")} placeholder={".env\nconfig/*.local.json"} hint={t("settings.project.filesHint")} />
      <Field label={t("settings.project.branchPrefix")} value={f.branchPrefix} set={s("branchPrefix")} placeholder="duckdock/" className="mono" />
      <Field label={t("common.prompt")} area value={f.prompt} set={s("prompt")} placeholder={t("settings.project.promptPlaceholder")} />
      <Dirty on={!empty(p)} s={sv} discard={discard} save={() => save(p)} />
    </>
  );
}

function ProjectPage({ client, host, p, workspaces, removed }: { client: Client; host: string; p: Project; workspaces: number; removed: () => void }) {
  const [v, err, reload] = useLoad(() => client.call(host, "settings.get", { project: p.id }), [host, p.id, p.trustColor, p.trustMode], [host, p.id]);
  const mode = useSave();
  const file = useSave();
  const local = useSave();
  const [ask, setAsk] = useState(false); // confirming "trusted"
  const [gen, setGen] = useState(0); // bumped by Discard: the local form starts over
  const setMode = (m: TrustMode) => (setAsk(false), mode.go(() => client.call(host, "project.setTrust", { project: p.id, mode: m })));
  const tr = v?.trust;
  return (
    <>
      <Sec id="trust" title={t("settings.sec.trust")} head={<><span className={`trust t-${p.trustColor}`} title={trustTip(p.trustColor)} /><span className="dim mono">{host}:{p.path}</span><span className="grow" /><Mark s={mode} /></>}>
        <div className="modes">
          {MODES.map((m) => (
            <label key={m} className={`mode${p.trustMode === m ? " on" : ""}`}>
              <input type="radio" name="mode" value={m} checked={p.trustMode === m} disabled={mode.busy} onChange={() => (m === "trusted" ? setAsk(true) : setMode(m))} />
              <b>{t(`trust.mode.${m}`)}</b> <span className="dim">{t(`settings.project.${m}`)}</span>
            </label>
          ))}
        </div>
        {ask && (
          <div className="banner warn ask" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setAsk(false))}>
            <span className="grow">{t("confirm.trusted", { name: p.name })}</span>
            <button className="danger" onClick={() => setMode("trusted")}>{t("trust.mode.trusted")}</button>
            <button autoFocus onClick={() => setAsk(false)}>{t("settings.cancel")}</button>
          </div>
        )}
        <Err e={mode.err} />
      </Sec>
      <Err e={err} />
      {v && (
        <>
          <Sec id="file" title={t("settings.project.file")} head={
            <>
              <span className="dim">{v.source ?? t("settings.project.none")}</span>
              {tr && <span className={`badge ${TRUST[tr.state]}`}>{t(`settings.project.state.${tr.state}`)}</span>}
              <span className="grow" />
              <Mark s={file} />
              {p.trustMode === "ask" && tr?.hash && tr.state !== "trusted" && (
                <button className="primary" disabled={file.busy || !!v.error} title={t("settings.project.approveTip")}
                  onClick={() => file.go(() => client.call(host, "settings.trust", { project: p.id, hash: tr.hash! }).finally(reload))}>{t("settings.project.approve")}</button>
              )}
              {p.trustMode === "ask" && tr?.state === "trusted" && (
                <Confirm label={t("settings.project.revoke")} act={() => file.go(() => client.call(host, "settings.untrust", { project: p.id }).then(reload))} />
              )}
            </>
          }>
            {tr?.hash && <div className="dim small mono hash">{t("settings.hash")} {tr.hash}</div>}
            <Err e={file.err} />
            {v.error && <div className="banner err">{v.error}</div>}
            {v.warning && <div className="banner warn">{v.warning}</div>}
            {p.trustMode === "unsafe" && v.fileText !== undefined && <div className="banner err">{t("settings.project.unsafeIgnored")}</div>}
            {v.fileText !== undefined ? <pre className="code filetext">{v.fileText}</pre> : <div className="dim">{t("settings.project.noFile")}</div>}
          </Sec>
          <Sec id="local" title={t("settings.project.local")} note={t("settings.project.localNote")} head={<><span className="grow" /><Mark s={local} /></>}>
            <LocalForm key={gen} cur={v.local ?? {}} s={local} discard={() => setGen(gen + 1)}
              save={(patch) => local.go(() => client.call(host, "settings.setLocal", { project: p.id, patch }).then(reload))} />
          </Sec>
          <Sec id="effective" title={t("settings.project.effective")} note={t("settings.project.effectiveNote")}>
            <pre className="code">{JSON.stringify(v.effective, null, 2)}</pre>
          </Sec>
        </>
      )}
      <Sec id="danger" title={t("settings.danger")} className="danger-zone">
        <div className="danger-row">
          <span className="grow">{workspaces ? tn("confirm.removeProjectWs", workspaces, { name: p.name }) : t("confirm.removeProject", { name: p.name })}</span>
          <Confirm danger label={t("side.removeProject")} act={() => mode.go(() => client.call(host, "project.remove", { id: p.id, force: true })).then((ok) => ok && removed())} />
        </div>
      </Sec>
    </>
  );
}

function AppPage() {
  const p = prefs();
  const n = (k: "fontSize" | "scrollback") => (e: React.ChangeEvent<HTMLInputElement>) => e.target.valueAsNumber > 0 && setPrefs({ [k]: e.target.valueAsNumber });
  return (
    <>
      <Sec id="appearance" title={t("settings.app.appearance")}>
        <div className="field">
          <span>{t("settings.app.theme")}</span>
          <Seg name="theme" value={p.theme} onChange={(theme) => setPrefs({ theme })}
            options={[{ value: "system", label: t("settings.app.themeSystem") }, { value: "light", label: t("settings.app.themeLight") }, { value: "dark", label: t("settings.app.themeDark") }]} />
        </div>
      </Sec>
      <Sec id="chat" title={t("settings.app.chat")}>
        <label className="check">
          <input type="checkbox" name="showCost" checked={p.showCost} onChange={(e) => setPrefs({ showCost: e.target.checked })} /> {t("settings.app.showCost")}
        </label>
        <small className="dim">{t("settings.app.showCostHint")}</small>
      </Sec>
      <Sec id="terminal" title={t("settings.app.terminal")}>
        <label className="field"><span>{t("settings.app.fontSize")}</span><input name="fontSize" type="number" min={8} max={32} value={p.fontSize} onChange={n("fontSize")} /></label>
        <Field label={t("settings.app.fontFamily")} value={p.fontFamily} set={(fontFamily) => setPrefs({ fontFamily })} name="fontFamily" />
        <label className="field"><span>{t("settings.app.scrollback")}</span><input name="scrollback" type="number" min={100} step={1000} value={p.scrollback} onChange={n("scrollback")} /></label>
      </Sec>
      <Sec id="editor" title={t("settings.app.editor")}>
        <div className="field">
          <span>{t("settings.app.openWith")}</span>
          <Seg name="editor" value={p.editor} onChange={(editor) => setPrefs({ editor })}
            options={[{ value: "code", label: "VS Code" }, { value: "zed", label: "Zed" }, { value: "custom", label: t("settings.app.customCommand") }]} />
        </div>
        {p.editor === "custom" && (
          <Field label={t("common.command")} value={p.editorTemplate} set={(editorTemplate) => setPrefs({ editorTemplate })} name="editorTemplate" className="mono"
            hint={t("settings.app.commandHint")} />
        )}
      </Sec>
      <Sec id="notifications" title={t("settings.app.notifications")} note={t("settings.app.notificationsNote")}>
        {([["approval", t("settings.app.notifyApproval")], ["turn", t("settings.app.notifyTurn")], ["error", t("settings.app.notifyError")]] as const).map(([k, label]) => (
          <label key={k} className="check">
            <input type="checkbox" name={`notify-${k}`} checked={p.notify[k]} onChange={(e) => setPrefs({ notify: { ...p.notify, [k]: e.target.checked } })} /> {label}
          </label>
        ))}
      </Sec>
      <Sec id="language" title={t("settings.app.language")}>
        <Seg name="lang" value={p.lang} onChange={(lang) => setPrefs({ lang })}
          options={[{ value: "auto", label: t("settings.app.langAuto") }, { value: "en", label: "English" }, { value: "ru", label: "Русский" }]} />
      </Sec>
    </>
  );
}

// The deep-link vocabulary main.tsx uses: a tab names a page and its section.
export type SettingsTab = "hosts" | "agents" | "secrets" | "env" | "project" | "app";
type Page = { k: "app" } | { k: "host"; host: string } | { k: "project"; key: string };
const SECS = {
  app: ["appearance", "chat", "terminal", "editor", "notifications", "language"],
  host: ["status", "agents", "secrets", "env"],
  project: ["trust", "file", "local", "effective"],
} as const;
const secTitle = (s: string) => t(({
  appearance: "settings.app.appearance", chat: "settings.app.chat", terminal: "settings.app.terminal", editor: "settings.app.editor", notifications: "settings.app.notifications", language: "settings.app.language",
  status: "settings.sec.status", agents: "settings.tab.agents", secrets: "settings.tab.secrets", env: "settings.tab.env",
  trust: "settings.sec.trust", file: "settings.project.file", local: "settings.project.local", effective: "settings.project.effective",
} as const)[s as "terminal"]);
// Search terms per section beyond its title: the labels of its fields, in the current language.
const TERMS: Record<string, () => string[]> = {
  appearance: () => [t("settings.app.theme"), t("settings.app.themeLight"), t("settings.app.themeDark"), "theme dark light"],
  chat: () => [t("settings.app.showCost"), "cost price usd $"],
  terminal: () => [t("settings.app.fontSize"), t("settings.app.fontFamily"), t("settings.app.scrollback"), "font"],
  editor: () => [t("settings.app.openWith"), t("settings.app.customCommand"), "vs code zed"],
  notifications: () => [t("settings.app.notifyApproval"), t("settings.app.notifyTurn"), t("settings.app.notifyError")],
  language: () => ["English Русский language язык"],
  status: () => ["git tmux version", t("settings.hosts.missing")],
  agents: () => [AGENTS.join(" "), t("settings.hosts.login"), t("settings.agents.binary"), t("settings.agents.model"), t("settings.agents.effort"), t("settings.agents.defaultPermission"), t("settings.tab.env")],
  secrets: () => ["secret token key password", t("settings.secrets.value")],
  env: () => ["environment variables PATH"],
  trust: () => MODES.map((m) => t(`trust.mode.${m}`)),
  file: () => ["settings.toml conductor hash", t("settings.project.approve")],
  local: () => [t("settings.tab.env"), "setup teardown", t("settings.project.runMode"), t("settings.project.runScripts"), t("settings.project.files"), t("settings.project.branchPrefix"), t("common.prompt")],
  effective: () => [t("settings.project.effectiveNote")],
};

export function Settings({ client, init, close, login, addHost }: {
  client: Client;
  init: { tab: SettingsTab; host?: string; project?: string }; // project: "host/projectId"
  close: () => void;
  login: (host: string, agent: AgentKind) => void;
  addHost: () => void;
}) {
  const projects = state.hosts.flatMap((h) => h.projects.map((p) => ({ h, p, k: key(h.name, p.id) })));
  const [page, setPage] = useState<Page>(() => {
    if (init.tab === "app") return { k: "app" };
    const pk = init.project ?? projects[0]?.k;
    if (init.tab === "project" && pk) return { k: "project", key: pk };
    return { k: "host", host: state.hosts.some((h) => h.name === init.host) ? init.host! : state.hosts[0]?.name ?? "local" };
  });
  const [sec, setSec] = useState<string>(init.tab === "hosts" ? "status" : init.tab === "project" || init.tab === "app" ? "" : init.tab);
  const [jump, setJump] = useState(0);
  const [q, setQ] = useState("");
  const [dirty, setDirty] = useState(false);
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const [foot, setFoot] = useState<HTMLDivElement | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const guard = (go: () => void) => (dirty ? setLeaving(() => go) : go());
  const same = (a: Page, b: Page) => JSON.stringify(a) === JSON.stringify(b);
  const go = (to: Page, s = "") => {
    if (same(to, page)) return (setSec(s), setJump(jump + 1));
    guard(() => (setPage(to), setSec(s), setLeaving(null)));
  };
  const leave = () => {
    const f = leaving;
    setLeaving(null);
    setDirty(false);
    f?.();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.defaultPrevented || el.closest?.(".menu")) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === ",") return (e.preventDefault(), guard(close)); // ⌘, toggles the screen
      if (mod && e.key === "f") return (e.preventDefault(), search.current?.focus(), search.current?.select());
      if (mod && e.key === "s") return e.preventDefault(); // nothing to save; not the browser's Save Page
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (leaving) setLeaving(null);
      else if (el === search.current && q) setQ("");
      else guard(close);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  const hostName = page.k === "host" ? page.host : "";
  const h = state.hosts.find((x) => x.name === hostName);
  const cur = page.k === "project" ? projects.find((x) => x.k === page.key) : undefined;
  const gone = (page.k === "host" && !h) || (page.k === "project" && !cur);
  useEffect(() => void (gone && dirty && notify(`✕ ${t("settings.lost")}`)), [gone]); // its page unmounted with the draft
  const title = page.k === "app" ? t("settings.tab.app") : page.k === "host" ? hostName : cur ? `${cur.h.name} / ${cur.p.name}` : "";
  // Every section of every page, for search.
  const all: { page: Page; sec: string; path: string }[] = [
    ...SECS.app.map((s) => ({ page: { k: "app" } as Page, sec: s, path: `${t("settings.tab.app")} › ${secTitle(s)}` })),
    ...state.hosts.flatMap((x) => SECS.host.map((s) => ({ page: { k: "host", host: x.name } as Page, sec: s, path: `${x.name} › ${secTitle(s)}` }))),
    ...projects.flatMap((x) => SECS.project.map((s) => ({ page: { k: "project", key: x.k } as Page, sec: s, path: `${x.h.name} / ${x.p.name} › ${secTitle(s)}` }))),
  ];
  const ql = q.trim().toLowerCase();
  const found = ql ? all.filter((x) => `${x.path} ${TERMS[x.sec]!().join(" ")}`.toLowerCase().includes(ql)) : [];
  const leaf = (p: Page, s: string) => (
    <button key={s} className={`leaf${same(p, page) && sec === s ? " on" : ""}`} onClick={() => go(p, s)}>{secTitle(s)}</button>
  );
  const node = (p: Page, label: ReactNode, k: string, secs: readonly string[]) => (
    <div key={k} className="node">
      <button className={`nav-item${same(p, page) ? " on" : ""}`} onClick={() => go(p)}>{label}</button>
      {same(p, page) && secs.map((s) => leaf(p, s))}
    </div>
  );

  return (
    <div className="settings settings-screen" role="dialog" aria-label={t("settings.title")}>
      <nav className="settings-nav">
        <input ref={search} className="settings-search" type="search" placeholder={t("settings.search")} value={q} spellCheck={false}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && found[0] && (go(found[0].page, found[0].sec), setQ(""))} />
        {ql ? (
          <div className="found">
            {found.map((x) => <button key={x.path} className="nav-item" onClick={() => (go(x.page, x.sec), setQ(""))}>{x.path}</button>)}
            {!found.length && <div className="dim pad">{t("settings.searchEmpty")}</div>}
          </div>
        ) : (
          <>
            {node({ k: "app" }, t("settings.tab.app"), "app", SECS.app)}
            <div className="nav-group">{t("settings.tab.hosts")}<span className="grow" /><IconButton icon="plus" label={t("side.addHost")} onClick={() => guard(addHost)} /></div>
            {state.hosts.map((x) => node({ k: "host", host: x.name }, <><span className={`dot${x.connected ? " ok" : ""}`} />{x.name}</>, `h${x.name}`, SECS.host))}
            <div className="nav-group">{t("settings.nav.projects")}</div>
            {projects.map((x) => node({ k: "project", key: x.k }, <><span className={`trust t-${x.p.trustColor}`} /><span className="dim">{x.h.name}&nbsp;/&nbsp;</span>{x.p.name}</>, `p${x.k}`, SECS.project))}
            {!projects.length && <div className="dim pad">{t("settings.noProjects")}</div>}
          </>
        )}
      </nav>
      <main className="settings-main">
        <div className="settings-head">
          <h2>{title}</h2>
          <IconButton icon="x" label={t("settings.close")} onClick={() => guard(close)} />
        </div>
        <Ctx.Provider value={{ target: sec, jump, foot, setDirty, leaving: !!leaving, stay: () => setLeaving(null), leave }}>
          <div className="settings-body">
            {page.k === "app" && <AppPage />}
            {page.k === "host" && (h
              ? <HostPage key={h.name} client={client} h={h} login={(host, a) => guard(() => login(host, a))} remove={() => client.removeHost(h.name).then(() => setPage({ k: "app" }), (e) => notify(`✕ ${msg(e)}`))} />
              : <div className="dim">{t("settings.gone")}</div>)}
            {page.k === "project" && (cur
              ? <ProjectPage key={cur.k} client={client} host={cur.h.name} p={cur.p} workspaces={cur.h.workspaces.filter((w) => w.projectId === cur.p.id).length} removed={() => setPage({ k: "app" })} />
              : <div className="dim">{t("settings.gone")}</div>)}
          </div>
          <div className="settings-foot" ref={setFoot} />
        </Ctx.Provider>
      </main>
    </div>
  );
}
