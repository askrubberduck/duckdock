/** @jsxImportSource react */
// Settings screen (⌘,): hosts and their agents' login state, per-host agent settings / secrets / env,
// per-project trust and local overrides, and app prefs (this browser only). Saves send a JSON merge
// patch from the loaded copy to the edited one; hostd validates and its error shows inline.
import { useEffect, useState } from "react";
import { changed, key, notify, state } from "../client/store.ts";
import type { Client } from "../client/types.ts";
import { langOf, locale, setLang, t } from "../i18n/index.ts";
import type { AgentKind, AgentSettings, Project, ProjectSettings, TrustMode } from "../protocol.ts";

export interface Prefs {
  fontSize: number;
  fontFamily: string;
  scrollback: number;
  editor: "code" | "zed" | "custom";
  editorTemplate: string; // custom: argv words, {dir} {file} {host} substituted by serve
  notify: { approval: boolean; turn: boolean; error: boolean };
  lang: "auto" | "en" | "ru"; // auto: the browser's language
}
const PREFS_KEY = "duckdock.prefs";
const DEFAULTS: Prefs = {
  fontSize: 12, fontFamily: "Menlo, Monaco, monospace", scrollback: 5000, editor: "code", editorTemplate: "subl {file}",
  notify: { approval: true, turn: true, error: true }, lang: "auto",
};
let cached: Prefs | null = null;
export function prefs(): Prefs {
  if (cached) return cached;
  let saved: Partial<Prefs> = {};
  try {
    saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") ?? {};
  } catch {}
  return applyLang(cached = { ...DEFAULTS, ...saved, notify: { ...DEFAULTS.notify, ...saved.notify } });
}
export function setPrefs(p: Partial<Prefs>) {
  cached = { ...prefs(), ...p };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(cached));
  } catch {}
  applyLang(cached);
  changed();
}
function applyLang(p: Prefs) {
  const l = p.lang === "auto" ? langOf(globalThis.navigator?.language) : p.lang;
  setLang(l);
  if (typeof document !== "undefined") document.documentElement.lang = l;
  return p;
}
prefs(); // the language is set before the first render

export const trustTip = (c: Project["trustColor"]) => t(`trust.${c}`);

export const LOGIN: Record<AgentKind, (remote: boolean) => string[]> = {
  claude: () => ["claude", "auth", "login"],
  codex: (remote) => (remote ? ["codex", "login", "--device-auth"] : ["codex", "login"]),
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

const msg = (e: any) => String(e?.message ?? e);
// Fetches on deps change and on reload. The value is null until it lands only when `reset`
// changes; otherwise the old value (and any form built on it) stays meanwhile.
// err: the failure's message; the value is null then.
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[], reset = deps): [T | null, string, () => void] {
  const [v, setV] = useState<T | null>(null);
  const [err, setErr] = useState("");
  const [n, setN] = useState(0);
  useEffect(() => setV(null), reset);
  useEffect(() => {
    let live = true;
    setErr("");
    fn().then((r) => live && setV(r), (e) => live && (setV(null), setErr(msg(e))));
    return () => void (live = false);
  }, [...deps, n]);
  return [v, err, () => setN((x) => x + 1)];
}
// Runs an action; its error shows next to the form instead of a toast.
function useAct() {
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const go = (p: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    setErr("");
    p().then(() => ok && notify(ok), (e) => setErr(msg(e))).finally(() => setBusy(false));
  };
  return { err, busy, go };
}

function Confirm({ label, act }: { label: string; act: () => unknown }) {
  const [armed, setArmed] = useState(false);
  return armed ? (
    <span className="confirm">
      <button className="danger" onClick={() => (setArmed(false), act())}>{t("settings.confirm", { label })}</button>
      <button onClick={() => setArmed(false)}>{t("settings.cancel")}</button>
    </span>
  ) : <button onClick={() => setArmed(true)}>{label}</button>;
}

const Field = ({ label, value, set, hint, area, ...rest }: { label: string; value: string; set: (v: string) => void; hint?: string; area?: boolean } & React.InputHTMLAttributes<HTMLInputElement>) => (
  <label className="field">
    <span>{label}</span>
    {area ? <textarea rows={3} value={value} onChange={(e) => set(e.target.value)} placeholder={rest.placeholder} /> : <input value={value} onChange={(e) => set(e.target.value)} {...rest} />}
    {hint && <small className="dim">{hint}</small>}
  </label>
);

type Rows = [string, string][];
const rowsOf = (o?: Record<string, string>): Rows => Object.entries(o ?? {});
const objOf = (r: Rows) => Object.fromEntries(r.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v]));
function KV({ rows, set }: { rows: Rows; set: (r: Rows) => void }) {
  const edit = (i: number, j: 0 | 1, v: string) => set(rows.map((r, n) => (n === i ? (j ? [r[0], v] : [v, r[1]]) : r)));
  return (
    <div className="kv">
      {rows.map(([k, v], i) => (
        <div key={i} className="kv-row">
          <input className="mono" value={k} placeholder="NAME" onChange={(e) => edit(i, 0, e.target.value)} />
          <input className="mono" value={v} placeholder={t("settings.kvValue")} onChange={(e) => edit(i, 1, e.target.value)} />
          <button className="x" title={t("common.remove")} onClick={() => set(rows.filter((_, n) => n !== i))}>×</button>
        </div>
      ))}
      <button className="add-row" onClick={() => set([...rows, ["", ""]])}>{t("settings.addVar")}</button>
    </div>
  );
}

// Text with a "\0" where ${secret:NAME} goes, shown as code.
const withRef = (s: string) => s.split("\0").flatMap((x, i) => (i ? [<code key={i}>${"{secret:NAME}"}</code>, x] : [x]));

const Err = ({ e }: { e: string }) => (e ? <div className="callout bad">{e}</div> : null);

function HostCard({ client, host, connected, login }: { client: Client; host: string; connected: boolean; login: (host: string, a: AgentKind) => void }) {
  const [st, err, reload] = useLoad(() => client.call(host, "host.status", {}), [host, connected], [host]);
  return (
    <section className="card">
      <header>
        <b>{host}</b>
        {!connected && <span className="dim">{t("common.disconnected")}</span>}
        <span className="grow" />
        <button title={t("settings.hosts.recheck")} onClick={reload}>↻</button>
        {host !== "local" && <Confirm label={t("settings.hosts.remove")} act={() => client.removeHost(host).catch((e) => notify(`✕ ${msg(e)}`))} />}
      </header>
      <Err e={err} />
      {!st && !err && <div className="dim">{t("settings.hosts.checking")}</div>}
      {st && (
        <>
          <table className="tools">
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
          {(["claude", "codex"] as const).map((a) => {
            const x = st.agents[a];
            return (
              <div key={a} className="auth">
                <div className="auth-row">
                  <span className={`pill auth-${x.auth}`}>{t(`auth.${x.auth}`)}</span>
                  <b>{a}</b>
                  <span className="dim grow">{x.detail}</span>
                  <button disabled={!connected || !st.tools[a]} title={t("settings.hosts.loginTip", { host, command: LOGIN[a](host !== "local").join(" ") })} onClick={() => login(host, a)}>{t("settings.hosts.login")}</button>
                </div>
                {x.warning && <div className="callout warn">{x.warning}</div>}
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}

function AgentForm({ cur, save }: { cur: AgentSettings; save: (patch: unknown) => void }) {
  const [d, setD] = useState({ binary: cur.binary ?? "", model: cur.model ?? "", effort: cur.effort ?? "", defaultPermission: cur.defaultPermission ?? "" });
  const [env, setEnv] = useState(rowsOf(cur.env));
  const f = (k: keyof typeof d) => (v: string) => setD({ ...d, [k]: v });
  return (
    <>
      <Field label={t("settings.agents.binary")} value={d.binary} set={f("binary")} placeholder={t("settings.agents.binaryPlaceholder")} className="mono" />
      <Field label={t("settings.agents.model")} value={d.model} set={f("model")} placeholder={t("settings.agents.agentDefault")} />
      <Field label={t("settings.agents.effort")} value={d.effort} set={f("effort")} placeholder={t("settings.agents.agentDefault")} hint={t("settings.agents.effortHint", { levels: "low|medium|high|xhigh|max" })} />
      <label className="field">
        <span>{t("settings.agents.defaultPermission")}</span>
        <select value={d.defaultPermission} onChange={(e) => f("defaultPermission")(e.target.value)}>
          <option value="">{t("settings.agents.defaultBypass")}</option>
          <option value="bypass">bypass</option>
          <option value="ask">ask</option>
        </select>
      </label>
      <div className="field"><span>{t("settings.tab.env")}</span><KV rows={env} set={setEnv} /></div>
      <div className="actions"><button className="primary" onClick={() => save(patch(cur, { ...d, env: objOf(env) }))}>{t("common.save")}</button></div>
    </>
  );
}

function Agents({ client, host }: { client: Client; host: string }) {
  const [v, err, reload] = useLoad(() => client.call(host, "settings.get", {}), [host]);
  const act = useAct();
  if (!v) return <Err e={err} />;
  return (
    <>
      <Err e={act.err} />
      {(["claude", "codex"] as const).map((a) => (
        <section key={`${host}/${a}/${JSON.stringify(v.host.agents?.[a])}`} className="card">
          <header><b>{a}</b></header>
          <AgentForm cur={v.host.agents?.[a] ?? {}} save={(p) => act.go(() => client.call(host, "settings.setHost", { patch: { agents: { [a]: p } } }).then(reload), t("settings.agents.saved", { agent: a, host }))} />
        </section>
      ))}
    </>
  );
}

function HostEnv({ client, host }: { client: Client; host: string }) {
  const [v, err, reload] = useLoad(() => client.call(host, "settings.get", {}), [host]);
  const act = useAct();
  const [rows, setRows] = useState<Rows | null>(null);
  useEffect(() => setRows(v ? rowsOf(v.host.env) : null), [v]);
  if (!v || !rows) return <Err e={err} />;
  return (
    <section className="card">
      <p className="dim">{withRef(t("settings.env.intro", { host, ref: "\0" }))}</p>
      <KV rows={rows} set={setRows} />
      <Err e={act.err} />
      <div className="actions">
        <button className="primary" disabled={act.busy} onClick={() => act.go(() => client.call(host, "settings.setHost", { patch: { env: patch(v.host.env, objOf(rows)) } }).then(reload), t("settings.env.saved", { host }))}>{t("common.save")}</button>
      </div>
    </section>
  );
}

function Secrets({ client, host }: { client: Client; host: string }) {
  const [list, err, reload] = useLoad(() => client.call(host, "secret.list", {}), [host]);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const act = useAct();
  return (
    <section className="card">
      <p className="dim">{withRef(t("settings.secrets.intro", { host, ref: "\0" }))}</p>
      <form className="secret-add" onSubmit={(e) => {
        e.preventDefault();
        const n = name.trim();
        act.go(() => client.call(host, "secret.set", { name: n, value }).then(() => (setName(""), setValue(""), reload())), t("settings.secrets.saved", { name: n }));
      }}>
        <input className="mono" placeholder="NAME" value={name} onChange={(e) => setName(e.target.value)} required />
        <input type="password" autoComplete="new-password" placeholder={t("settings.secrets.value")} value={value} onChange={(e) => setValue(e.target.value)} required />
        <button className="primary" disabled={act.busy}>{t("settings.secrets.save")}</button>
      </form>
      <Err e={act.err || err} />
      {list && !list.length && <div className="dim">{t("settings.secrets.none")}</div>}
      {list?.map((s) => (
        <div key={s.name} className="secret-row">
          <span className="mono grow">{s.name}</span>
          <span className="dim small">{t("settings.secrets.updated", { date: new Date(s.updatedAt).toLocaleString(locale()) })}</span>
          <Confirm label={t("settings.secrets.delete")} act={() => act.go(() => client.call(host, "secret.delete", { name: s.name }).then(reload), t("settings.secrets.deleted", { name: s.name }))} />
        </div>
      ))}
    </section>
  );
}

const MODES: TrustMode[] = ["ask", "trusted", "unsafe"];

function LocalForm({ cur, save, busy }: { cur: ProjectSettings; save: (patch: unknown) => void; busy: boolean }) {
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
  return (
    <>
      <div className="field"><span>{t("settings.tab.env")}</span><KV rows={env} set={setEnv} /></div>
      <Field label="setup" value={f.setup} set={s("setup")} className="mono" placeholder={t("settings.project.setupPlaceholder")} />
      <Field label="teardown" value={f.teardown} set={s("teardown")} className="mono" placeholder={t("settings.project.teardownPlaceholder")} />
      <label className="field">
        <span>{t("settings.project.runMode")}</span>
        <select value={f.runMode} onChange={(e) => s("runMode")(e.target.value)}>
          <option value="">{t("settings.project.runModeDefault")}</option>
          <option value="concurrent">{t("settings.project.concurrent")}</option>
          <option value="nonconcurrent">{t("settings.project.nonconcurrent")}</option>
        </select>
      </label>
      <div className="field">
        <span>{t("settings.project.runScripts")}</span>
        <div className="kv">
          {run.map((r, i) => (
            <div key={i} className="kv-row run-row">
              <input className="mono" value={r.name} placeholder={t("common.name")} onChange={(e) => editRun(i, { name: e.target.value })} />
              <input className="mono" value={r.command} placeholder={t("common.command")} onChange={(e) => editRun(i, { command: e.target.value })} />
              <input className="mono" value={r.cwd} placeholder="cwd" onChange={(e) => editRun(i, { cwd: e.target.value })} />
              <label title={t("settings.project.defaultTip")}><input type="radio" checked={r.default} onChange={() => setRun(run.map((x, n) => ({ ...x, default: n === i })))} /> {t("common.default")}</label>
              <button className="x" title={t("common.remove")} onClick={() => setRun(run.filter((_, n) => n !== i))}>×</button>
            </div>
          ))}
          <button className="add-row" onClick={() => setRun([...run, { name: "", command: "", cwd: "", default: !run.length }])}>{t("settings.project.addScript")}</button>
        </div>
      </div>
      <Field label={t("settings.project.files")} area value={f.files} set={s("files")} placeholder={".env\nconfig/*.local.json"} hint={t("settings.project.filesHint")} />
      <Field label={t("settings.project.branchPrefix")} value={f.branchPrefix} set={s("branchPrefix")} placeholder="duckdock/" className="mono" />
      <Field label={t("common.prompt")} area value={f.prompt} set={s("prompt")} placeholder={t("settings.project.promptPlaceholder")} />
      <div className="actions"><button className="primary" disabled={busy} onClick={() => save(patch(cur, next))}>{t("settings.project.saveOverrides")}</button></div>
    </>
  );
}

function ProjectPane({ client, host, p }: { client: Client; host: string; p: Project }) {
  const [v, err, reload] = useLoad(() => client.call(host, "settings.get", { project: p.id }), [host, p.id, p.trustColor, p.trustMode], [host, p.id]);
  const act = useAct();
  const tr = v?.trust;
  return (
    <>
      <section className="card">
        <header><span className={`trust t-${p.trustColor}`} /> <b>{p.name}</b> <span className="dim mono">{host}:{p.path}</span></header>
        <div className="modes">
          {MODES.map((m) => (
            <label key={m} className={`mode${p.trustMode === m ? " on" : ""}`}>
              <input type="radio" name="mode" checked={p.trustMode === m} disabled={act.busy}
                onChange={() => act.go(() => client.call(host, "project.setTrust", { project: p.id, mode: m }), t("settings.project.modeSet", { name: p.name, mode: t(`trust.mode.${m}`) }))} />
              <b>{t(`trust.mode.${m}`)}</b> <span className="dim">{t(`settings.project.${m}`)}</span>
            </label>
          ))}
        </div>
      </section>
      <Err e={act.err || err} />
      {v && (
        <>
          <section className="card">
            <header>
              <b>{t("settings.project.file")}</b>
              <span className="dim">{v.source ?? t("settings.project.none")}</span>
              {tr && <span className={`pill trust-${tr.state}`}>{t(`settings.project.state.${tr.state}`)}</span>}
              {tr?.hash && <span className="dim mono small" title={tr.hash}>{tr.hash.slice(0, 12)}</span>}
              <span className="grow" />
              {p.trustMode === "ask" && tr?.hash && tr.state !== "trusted" && (
                <button className="primary" disabled={act.busy || !!v.error} title={t("settings.project.approveTip")}
                  onClick={() => act.go(() => client.call(host, "settings.trust", { project: p.id, hash: tr.hash! }).then(reload), t("settings.project.approved", { name: p.name }))}>{t("settings.project.approve")}</button>
              )}
              {p.trustMode === "ask" && tr?.state === "trusted" && (
                <Confirm label={t("settings.project.revoke")} act={() => act.go(() => client.call(host, "settings.untrust", { project: p.id }).then(reload), t("settings.project.revoked", { name: p.name }))} />
              )}
            </header>
            {v.error && <div className="callout bad">{v.error}</div>}
            {v.warning && <div className="callout warn">{v.warning}</div>}
            {p.trustMode === "unsafe" && v.fileText !== undefined && <div className="callout bad">{t("settings.project.unsafeIgnored")}</div>}
            {v.fileText !== undefined ? <pre className="code filetext">{v.fileText}</pre> : <div className="dim">{t("settings.project.noFile")}</div>}
          </section>
          <section className="card">
            <header><b>{t("settings.project.local")}</b> <span className="dim">{t("settings.project.localNote")}</span></header>
            <LocalForm key={JSON.stringify(v.local)} cur={v.local ?? {}} busy={act.busy}
              save={(patch) => act.go(() => client.call(host, "settings.setLocal", { project: p.id, patch }).then(reload), t("settings.project.saved", { name: p.name }))} />
          </section>
          <section className="card">
            <header><b>{t("settings.project.effective")}</b> <span className="dim">{t("settings.project.effectiveNote")}</span></header>
            <pre className="code">{JSON.stringify(v.effective, null, 2)}</pre>
          </section>
        </>
      )}
    </>
  );
}

function AppPrefs() {
  const p = prefs();
  const n = (k: "fontSize" | "scrollback") => (e: React.ChangeEvent<HTMLInputElement>) => e.target.valueAsNumber > 0 && setPrefs({ [k]: e.target.valueAsNumber });
  return (
    <>
      <section className="card">
        <header><b>{t("settings.app.terminal")}</b></header>
        <label className="field"><span>{t("settings.app.fontSize")}</span><input name="fontSize" type="number" min={8} max={32} value={p.fontSize} onChange={n("fontSize")} /></label>
        <Field label={t("settings.app.fontFamily")} value={p.fontFamily} set={(fontFamily) => setPrefs({ fontFamily })} name="fontFamily" />
        <label className="field"><span>{t("settings.app.scrollback")}</span><input name="scrollback" type="number" min={100} step={1000} value={p.scrollback} onChange={n("scrollback")} /></label>
      </section>
      <section className="card">
        <header><b>{t("settings.app.editor")}</b></header>
        <label className="field">
          <span>{t("settings.app.openWith")}</span>
          <select name="editor" value={p.editor} onChange={(e) => setPrefs({ editor: e.target.value as Prefs["editor"] })}>
            <option value="code">VS Code</option>
            <option value="zed">Zed</option>
            <option value="custom">{t("settings.app.customCommand")}</option>
          </select>
        </label>
        {p.editor === "custom" && (
          <Field label={t("common.command")} value={p.editorTemplate} set={(editorTemplate) => setPrefs({ editorTemplate })} name="editorTemplate" className="mono"
            hint={t("settings.app.commandHint")} />
        )}
      </section>
      <section className="card">
        <header><b>{t("settings.app.notifications")}</b> <span className="dim">{t("settings.app.notificationsNote")}</span></header>
        {([["approval", t("settings.app.notifyApproval")], ["turn", t("settings.app.notifyTurn")], ["error", t("settings.app.notifyError")]] as const).map(([k, label]) => (
          <label key={k} className="check">
            <input type="checkbox" name={`notify-${k}`} checked={p.notify[k]} onChange={(e) => setPrefs({ notify: { ...p.notify, [k]: e.target.checked } })} /> {label}
          </label>
        ))}
      </section>
      <section className="card">
        <header><b>{t("settings.app.language")}</b></header>
        <select name="lang" value={p.lang} onChange={(e) => setPrefs({ lang: e.target.value as Prefs["lang"] })}>
          <option value="auto">{t("settings.app.langAuto")}</option>
          <option value="en">English</option>
          <option value="ru">Русский</option>
        </select>
      </section>
    </>
  );
}

export type SettingsTab = "hosts" | "agents" | "secrets" | "env" | "project" | "app";
const TABS: SettingsTab[] = ["hosts", "agents", "secrets", "env", "project", "app"];

export function Settings({ client, init, close, login, addHost }: {
  client: Client;
  init: { tab: SettingsTab; host?: string; project?: string }; // project: "host/projectId"
  close: () => void;
  login: (host: string, agent: AgentKind) => void;
  addHost: () => void;
}) {
  const [tab, setTab] = useState(init.tab);
  const [host, setHost] = useState(init.host ?? "local");
  const projects = state.hosts.flatMap((h) => h.projects.map((p) => ({ host: h.name, p, k: key(h.name, p.id) })));
  const [proj, setProj] = useState(init.project ?? projects[0]?.k);
  const cur = projects.find((x) => x.k === proj);
  const h = state.hosts.find((x) => x.name === host);
  return (
    <div className="modal-bg">
      <div className="modal settings">
        <div className="bar">
          <div className="tabs">
            {TABS.map((x) => <button key={x} className={tab === x ? "on" : ""} onClick={() => setTab(x)}>{t(`settings.tab.${x}`)}</button>)}
          </div>
          <div className="acts"><button className="x" title={t("settings.close")} onClick={close}>×</button></div>
        </div>
        <div className="settings-body">
          {(tab === "agents" || tab === "secrets" || tab === "env") && (
            <label className="field picker">
              <span>{t("common.host")}</span>
              <select value={host} onChange={(e) => setHost(e.target.value)}>
                {state.hosts.map((x) => <option key={x.name} value={x.name}>{x.name}{x.connected ? "" : t("settings.disconnectedSuffix")}</option>)}
              </select>
            </label>
          )}
          {tab === "hosts" && (
            <>
              {state.hosts.map((x) => <HostCard key={x.name} client={client} host={x.name} connected={x.connected} login={login} />)}
              <button onClick={addHost}>{t("side.addHost")}</button>
            </>
          )}
          {tab === "agents" && h && <Agents client={client} host={host} />}
          {tab === "secrets" && h && <Secrets client={client} host={host} />}
          {tab === "env" && h && <HostEnv client={client} host={host} />}
          {tab === "project" && (
            <>
              <label className="field picker">
                <span>{t("settings.project")}</span>
                <select value={proj} onChange={(e) => setProj(e.target.value)}>
                  {projects.map((x) => <option key={x.k} value={x.k}>{x.host} / {x.p.name}</option>)}
                </select>
              </label>
              {cur ? <ProjectPane key={cur.k} client={client} host={cur.host} p={cur.p} /> : <div className="dim">{t("settings.noProjects")}</div>}
            </>
          )}
          {tab === "app" && <AppPrefs />}
        </div>
      </div>
    </div>
  );
}
