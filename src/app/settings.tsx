/** @jsxImportSource react */
// Settings screen (⌘,): hosts and their agents' login state, per-host agent settings / secrets / env,
// per-project trust and local overrides, and app prefs (this browser only). Saves send a JSON merge
// patch from the loaded copy to the edited one; hostd validates and its error shows inline.
import { useEffect, useState } from "react";
import { changed, key, notify, state } from "../client/store.ts";
import type { Client } from "../client/types.ts";
import type { AgentKind, AgentSettings, Project, ProjectSettings, TrustMode } from "../protocol.ts";

export interface Prefs {
  fontSize: number;
  fontFamily: string;
  scrollback: number;
  editor: "code" | "zed" | "custom";
  editorTemplate: string; // custom: argv words, {dir} {file} {host} substituted by serve
  notify: { approval: boolean; turn: boolean; error: boolean };
}
const PREFS_KEY = "duckdock.prefs";
const DEFAULTS: Prefs = {
  fontSize: 12, fontFamily: "Menlo, Monaco, monospace", scrollback: 5000, editor: "code", editorTemplate: "subl {file}",
  notify: { approval: true, turn: true, error: true },
};
let cached: Prefs | null = null;
export function prefs(): Prefs {
  if (cached) return cached;
  let saved: Partial<Prefs> = {};
  try {
    saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") ?? {};
  } catch {}
  return (cached = { ...DEFAULTS, ...saved, notify: { ...DEFAULTS.notify, ...saved.notify } });
}
export function setPrefs(p: Partial<Prefs>) {
  cached = { ...prefs(), ...p };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(cached));
  } catch {}
  changed();
}

export const TRUST_TIP: Record<Project["trustColor"], string> = {
  green: "trusted",
  yellow: "needs approval: settings file new or changed",
  red: "unsafe: settings file ignored",
  grey: "no settings file",
};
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
      <button className="danger" onClick={() => (setArmed(false), act())}>confirm {label}</button>
      <button onClick={() => setArmed(false)}>cancel</button>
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
          <input className="mono" value={v} placeholder="value, or ${secret:NAME}" onChange={(e) => edit(i, 1, e.target.value)} />
          <button className="x" title="Remove" onClick={() => set(rows.filter((_, n) => n !== i))}>×</button>
        </div>
      ))}
      <button className="add-row" onClick={() => set([...rows, ["", ""]])}>+ variable</button>
    </div>
  );
}

const Err = ({ e }: { e: string }) => (e ? <div className="callout bad">{e}</div> : null);

function HostCard({ client, host, connected, login }: { client: Client; host: string; connected: boolean; login: (host: string, a: AgentKind) => void }) {
  const [st, err, reload] = useLoad(() => client.call(host, "host.status", {}), [host, connected], [host]);
  return (
    <section className="card">
      <header>
        <b>{host}</b>
        {!connected && <span className="dim">disconnected</span>}
        <span className="grow" />
        <button title="Check again" onClick={reload}>↻</button>
        {host !== "local" && <Confirm label="remove host" act={() => client.removeHost(host).catch((e) => notify(`✕ ${msg(e)}`))} />}
      </header>
      <Err e={err} />
      {!st && !err && <div className="dim">checking…</div>}
      {st && (
        <>
          <table className="tools">
            <tbody>
              {Object.entries(st.tools).map(([t, s]) => (
                <tr key={t}>
                  <td>{t}</td>
                  <td className="mono">{s ? s.version ?? "?" : <span className="err">missing</span>}</td>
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
                  <span className={`pill auth-${x.auth}`}>{x.auth}</span>
                  <b>{a}</b>
                  <span className="dim grow">{x.detail}</span>
                  <button disabled={!connected || !st.tools[a]} title={`Open a terminal on ${host} running ${LOGIN[a](host !== "local").join(" ")}`} onClick={() => login(host, a)}>Login</button>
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
      <Field label="binary" value={d.binary} set={f("binary")} placeholder="PATH lookup" className="mono" />
      <Field label="model" value={d.model} set={f("model")} placeholder="agent default" />
      <Field label="effort" value={d.effort} set={f("effort")} placeholder="agent default" hint="claude: low|medium|high|xhigh|max · codex: model_reasoning_effort" />
      <label className="field">
        <span>default permission</span>
        <select value={d.defaultPermission} onChange={(e) => f("defaultPermission")(e.target.value)}>
          <option value="">default (bypass)</option>
          <option value="bypass">bypass</option>
          <option value="ask">ask</option>
        </select>
      </label>
      <div className="field"><span>env</span><KV rows={env} set={setEnv} /></div>
      <div className="actions"><button className="primary" onClick={() => save(patch(cur, { ...d, env: objOf(env) }))}>Save</button></div>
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
          <AgentForm cur={v.host.agents?.[a] ?? {}} save={(p) => act.go(() => client.call(host, "settings.setHost", { patch: { agents: { [a]: p } } }).then(reload), `${a} settings saved on ${host}`)} />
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
      <p className="dim">Environment for agents, scripts and terminals on {host}. Values may reference <code>${"{secret:NAME}"}</code>; those reach agents and scripts only.</p>
      <KV rows={rows} set={setRows} />
      <Err e={act.err} />
      <div className="actions">
        <button className="primary" disabled={act.busy} onClick={() => act.go(() => client.call(host, "settings.setHost", { patch: { env: patch(v.host.env, objOf(rows)) } }).then(reload), `env saved on ${host}`)}>Save</button>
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
      <p className="dim">Stored on {host} by hostd, write-only: a value is never shown again. Use as <code>${"{secret:NAME}"}</code> in an env value.</p>
      <form className="secret-add" onSubmit={(e) => {
        e.preventDefault();
        const n = name.trim();
        act.go(() => client.call(host, "secret.set", { name: n, value }).then(() => (setName(""), setValue(""), reload())), `secret ${n} saved`);
      }}>
        <input className="mono" placeholder="NAME" value={name} onChange={(e) => setName(e.target.value)} required />
        <input type="password" autoComplete="new-password" placeholder="value" value={value} onChange={(e) => setValue(e.target.value)} required />
        <button className="primary" disabled={act.busy}>Save secret</button>
      </form>
      <Err e={act.err || err} />
      {list && !list.length && <div className="dim">no secrets</div>}
      {list?.map((s) => (
        <div key={s.name} className="secret-row">
          <span className="mono grow">{s.name}</span>
          <span className="dim small">updated {new Date(s.updatedAt).toLocaleString()}</span>
          <Confirm label="delete" act={() => act.go(() => client.call(host, "secret.delete", { name: s.name }).then(reload), `secret ${s.name} deleted`)} />
        </div>
      ))}
    </section>
  );
}

const MODES: [TrustMode, string][] = [
  ["ask", "Apply the project file only once you approve its exact content; an edit needs approval again. Default."],
  ["trusted", "Apply the project file as is, later edits included. A file that fails validation blocks new workspaces and chats."],
  ["unsafe", "Ignore the project file entirely, branchPrefix too. Chats default to asking for permission."],
];
const STATE_TEXT = { none: "no settings file", trusted: "approved", changed: "file changed since approval", untrusted: "not approved" };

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
      <div className="field"><span>env</span><KV rows={env} set={setEnv} /></div>
      <Field label="setup" value={f.setup} set={s("setup")} className="mono" placeholder="runs in each new worktree" />
      <Field label="teardown" value={f.teardown} set={s("teardown")} className="mono" placeholder="runs before a workspace is removed" />
      <label className="field">
        <span>run mode</span>
        <select value={f.runMode} onChange={(e) => s("runMode")(e.target.value)}>
          <option value="">default (concurrent)</option>
          <option value="concurrent">concurrent</option>
          <option value="nonconcurrent">nonconcurrent: one workspace at a time</option>
        </select>
      </label>
      <div className="field">
        <span>run scripts</span>
        <div className="kv">
          {run.map((r, i) => (
            <div key={i} className="kv-row run-row">
              <input className="mono" value={r.name} placeholder="name" onChange={(e) => editRun(i, { name: e.target.value })} />
              <input className="mono" value={r.command} placeholder="command" onChange={(e) => editRun(i, { command: e.target.value })} />
              <input className="mono" value={r.cwd} placeholder="cwd" onChange={(e) => editRun(i, { cwd: e.target.value })} />
              <label title="Default script (Run button)"><input type="radio" checked={r.default} onChange={() => setRun(run.map((x, n) => ({ ...x, default: n === i })))} /> default</label>
              <button className="x" title="Remove" onClick={() => setRun(run.filter((_, n) => n !== i))}>×</button>
            </div>
          ))}
          <button className="add-row" onClick={() => setRun([...run, { name: "", command: "", cwd: "", default: !run.length }])}>+ script</button>
        </div>
      </div>
      <Field label="files" area value={f.files} set={s("files")} placeholder={".env\nconfig/*.local.json"} hint="globs of gitignored files copied into new worktrees, one per line" />
      <Field label="branch prefix" value={f.branchPrefix} set={s("branchPrefix")} placeholder="duckdock/" className="mono" />
      <Field label="prompt" area value={f.prompt} set={s("prompt")} placeholder="appended to the agent's system prompt" />
      <div className="actions"><button className="primary" disabled={busy} onClick={() => save(patch(cur, next))}>Save overrides</button></div>
    </>
  );
}

function ProjectPane({ client, host, p }: { client: Client; host: string; p: Project }) {
  const [v, err, reload] = useLoad(() => client.call(host, "settings.get", { project: p.id }), [host, p.id, p.trustColor, p.trustMode], [host, p.id]);
  const act = useAct();
  const t = v?.trust;
  return (
    <>
      <section className="card">
        <header><span className={`trust t-${p.trustColor}`} /> <b>{p.name}</b> <span className="dim mono">{host}:{p.path}</span></header>
        <div className="modes">
          {MODES.map(([m, text]) => (
            <label key={m} className={`mode${p.trustMode === m ? " on" : ""}`}>
              <input type="radio" name="mode" checked={p.trustMode === m} disabled={act.busy}
                onChange={() => act.go(() => client.call(host, "project.setTrust", { project: p.id, mode: m }), `${p.name}: ${m}`)} />
              <b>{m}</b> <span className="dim">{text}</span>
            </label>
          ))}
        </div>
      </section>
      <Err e={act.err || err} />
      {v && (
        <>
          <section className="card">
            <header>
              <b>project file</b>
              <span className="dim">{v.source ?? "none"}</span>
              {t && <span className={`pill trust-${t.state}`}>{STATE_TEXT[t.state]}</span>}
              {t?.hash && <span className="dim mono small" title={t.hash}>{t.hash.slice(0, 12)}</span>}
              <span className="grow" />
              {p.trustMode === "ask" && t?.hash && t.state !== "trusted" && (
                <button className="primary" disabled={act.busy || !!v.error} title="Approve exactly the content shown below"
                  onClick={() => act.go(() => client.call(host, "settings.trust", { project: p.id, hash: t.hash! }).then(reload), `${p.name}: file approved`)}>Approve this file</button>
              )}
              {p.trustMode === "ask" && t?.state === "trusted" && (
                <Confirm label="revoke approval" act={() => act.go(() => client.call(host, "settings.untrust", { project: p.id }).then(reload), `${p.name}: approval revoked`)} />
              )}
            </header>
            {v.error && <div className="callout bad">{v.error}</div>}
            {v.warning && <div className="callout warn">{v.warning}</div>}
            {p.trustMode === "unsafe" && v.fileText !== undefined && <div className="callout bad">unsafe mode: this file is ignored</div>}
            {v.fileText !== undefined ? <pre className="code filetext">{v.fileText}</pre> : <div className="dim">No .duckdock/settings.toml or Conductor file in this project.</div>}
          </section>
          <section className="card">
            <header><b>local overrides</b> <span className="dim">stored in hostd, never in the repo</span></header>
            <LocalForm key={JSON.stringify(v.local)} cur={v.local ?? {}} busy={act.busy}
              save={(patch) => act.go(() => client.call(host, "settings.setLocal", { project: p.id, patch }).then(reload), `${p.name}: overrides saved`)} />
          </section>
          <section className="card">
            <header><b>effective</b> <span className="dim">host + project file (if trusted) + local</span></header>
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
        <header><b>terminal</b></header>
        <label className="field"><span>font size</span><input name="fontSize" type="number" min={8} max={32} value={p.fontSize} onChange={n("fontSize")} /></label>
        <Field label="font family" value={p.fontFamily} set={(fontFamily) => setPrefs({ fontFamily })} name="fontFamily" />
        <label className="field"><span>scrollback</span><input name="scrollback" type="number" min={100} step={1000} value={p.scrollback} onChange={n("scrollback")} /></label>
      </section>
      <section className="card">
        <header><b>editor</b></header>
        <label className="field">
          <span>open with</span>
          <select name="editor" value={p.editor} onChange={(e) => setPrefs({ editor: e.target.value as Prefs["editor"] })}>
            <option value="code">VS Code</option>
            <option value="zed">Zed</option>
            <option value="custom">custom command</option>
          </select>
        </label>
        {p.editor === "custom" && (
          <Field label="command" value={p.editorTemplate} set={(editorTemplate) => setPrefs({ editorTemplate })} name="editorTemplate" className="mono"
            hint="run on this machine without a shell; words split on spaces; {dir}, {file}, {host} are replaced" />
        )}
      </section>
      <section className="card">
        <header><b>notifications</b> <span className="dim">desktop app, when the chat is not in view</span></header>
        {([["approval", "approval requests"], ["turn", "turn finished"], ["error", "agent errors"]] as const).map(([k, label]) => (
          <label key={k} className="check">
            <input type="checkbox" name={`notify-${k}`} checked={p.notify[k]} onChange={(e) => setPrefs({ notify: { ...p.notify, [k]: e.target.checked } })} /> {label}
          </label>
        ))}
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
            {TABS.map((t) => <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>{t}</button>)}
          </div>
          <div className="acts"><button className="x" title="Close (esc)" onClick={close}>×</button></div>
        </div>
        <div className="settings-body">
          {(tab === "agents" || tab === "secrets" || tab === "env") && (
            <label className="field picker">
              <span>host</span>
              <select value={host} onChange={(e) => setHost(e.target.value)}>
                {state.hosts.map((x) => <option key={x.name} value={x.name}>{x.name}{x.connected ? "" : " (disconnected)"}</option>)}
              </select>
            </label>
          )}
          {tab === "hosts" && (
            <>
              {state.hosts.map((x) => <HostCard key={x.name} client={client} host={x.name} connected={x.connected} login={login} />)}
              <button onClick={addHost}>+ host</button>
            </>
          )}
          {tab === "agents" && h && <Agents client={client} host={host} />}
          {tab === "secrets" && h && <Secrets client={client} host={host} />}
          {tab === "env" && h && <HostEnv client={client} host={host} />}
          {tab === "project" && (
            <>
              <label className="field picker">
                <span>project</span>
                <select value={proj} onChange={(e) => setProj(e.target.value)}>
                  {projects.map((x) => <option key={x.k} value={x.k}>{x.host} / {x.p.name}</option>)}
                </select>
              </label>
              {cur ? <ProjectPane key={cur.k} client={client} host={cur.host} p={cur.p} /> : <div className="dim">no projects</div>}
            </>
          )}
          {tab === "app" && <AppPrefs />}
        </div>
      </div>
    </div>
  );
}
