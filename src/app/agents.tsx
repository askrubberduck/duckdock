/** @jsxImportSource react */
// Settings › Agents (host): one row per agent (and gh), opened in place: its sign-in (CLI login or an API key kept
// as a hostd secret behind a ${secret:NAME} env reference), details from the CLI, plan usage, defaults, proxy and
// paths, and the agent's own env. Everything here is the switched host's; the loadout is app-wide (models.tsx).
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ctxLevel, ctxPct, getVersion, lastLines, loadUpdates, notify, span, state, subscribe, taskAge, tokens, windowLevel as level } from "../client/store.ts";
import type { Client, HostState } from "../client/types.ts";
import { locale, t, tn, type MsgKey } from "../i18n/index.ts";
import { isV1, AGENT_HOME, AGENTS, type AgentAuth, type AgentKind, type AgentSettings, type AgentUsage, type HostSettings, type HostStatus, type Session, type SessionEvent, type ToolStatus, type UsageWindow } from "../protocol.ts";
import { detailId, detailsOf, runningOf, strip, type RunLine } from "../client/running.ts";
import { load, loadout, peek, setLoadout, slotsFor } from "./models.tsx";
import { creditsText, resetText, windowLabel, type Slot } from "../client/models.ts";
import type { Installable } from "../client/install.ts";
import { loginCmd, type LoginKind } from "../client/native.ts";
import { AutoField, Dirty, Err, KV, Mark, msg, objOf, patch, remember, rowsOf, Sec, useLoad, useSave, useStatus, empty, type Rows } from "./settings.tsx";
import { AgentGlyph, Icon } from "./ui/icons.tsx";
import { MenuButton, Seg, type MenuItems } from "./ui/menu.tsx";
import { Confirm, IconButton } from "./ui/ui.tsx";

// API-key sign-in: the env name the agent reads and the hostd secret that holds the key. codex: app-server
// reads neither CODEX_API_KEY nor OPENAI_API_KEY (account/read stays empty with either), and logging in with a
// key would replace the host's ChatGPT login in ~/.codex/auth.json, so codex has no API-key mode.
export const API_KEY: Partial<Record<AgentKind, { env: string; secret: string }>> = {
  claude: { env: "ANTHROPIC_API_KEY", secret: "CLAUDE_API_KEY" },
};
// OpenCode reads provider keys from env; each is a secret named OPENCODE_<VAR>.
const PROVIDER_KEYS = ["OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"];
const ref = (name: string) => `\${secret:${name}}`;
export const apiMode = (a: AgentKind, hs: HostSettings | null | undefined) => !!API_KEY[a] && hs?.agents?.[a]?.env?.[API_KEY[a]!.env] === ref(API_KEY[a]!.secret);

// ok: signed in; err: missing or not installed; "": unknown.
export const authDot = (st: HostStatus | null | undefined, a: AgentKind) =>
  !st ? "" : !st.tools[a] || st.agents[a].auth === "missing" ? "err" : st.agents[a].auth === "ok" ? "ok" : "";

// Usage display.
// The agent's usage, fetched on open (hostd caches 60 s) and kept live by usage notifications. The last
// reading with windows or credits seen per host/agent shows at once while the fetch runs (switching chats),
// and stays when a later fetch fails or comes back empty.
const seen = new Map<string, AgentUsage>();
const good = (u: AgentUsage) => u.windows.length > 0 || !!u.credits;
export function useUsage(client: Client, host: string, agent: AgentKind, on: boolean): [AgentUsage | null, (refresh?: boolean) => void] {
  const [u, set] = useState<{ k: string; u: AgentUsage } | null>(null);
  const setU = (x: { k: string; u: AgentUsage }) => {
    if (good(x.u)) seen.set(x.k, x.u);
    set(good(x.u) || !seen.has(x.k) ? x : { k: x.k, u: seen.get(x.k)! });
  };
  const k = `${host}/${agent}`;
  const get = (refresh = false) =>
    void client.call(host, "agent.usage", { agent, ...(refresh && { refresh }) }).then((r) => setU({ k, u: r }), (e) => setU({ k, u: { windows: [], error: msg(e), fetchedAt: Date.now() } }));
  useEffect(() => void (on && get()), [k, on]);
  useEffect(() => client.on((x) => void (x.type === "usage" && x.host === host && x.agent === agent && setU({ k, u: x.usage }))), [k]);
  return [u?.k === k ? u.u : seen.get(k) ?? null, get];
}

function Meters({ u }: { u: AgentUsage }) {
  return <>
    {u.windows.map((w) => (
      <div key={w.label} className={`meter-row ${level(w)}`}>
        <span className="meter-label">{windowLabel(w.label)}</span>
        <span className="meter" role="meter" aria-label={windowLabel(w.label)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={w.usedPercent ?? undefined}>
          <span style={{ width: `${Math.min(100, w.usedPercent ?? 0)}%` }} />
        </span>
        <span className="meter-pct mono">{w.usedPercent === null ? "?" : `${w.usedPercent}%`}</span>
        <span className="dim small">{w.resetsAt ? resetText(w.resetsAt) : ""}</span>
      </div>
    ))}
    {u.credits && <div className="meter-row"><span className="meter-label">{t("usage.credits")}</span><span>{creditsText(u.credits)}</span></div>}
  </>;
}

// The composer's context ring: how full the chat's context window is (hollow before the agent reported it, and
// in a new chat). Its popover (also ⌘U) holds the context bar with Compact, then the agent's plan limits.
// compact: absent while the chat is busy; refused by hostd then anyway.
export function ContextChip({ client, host, agent, session, open, setOpen, keyHint, compact, details }: {
  client: Client; host: string; agent: AgentKind; session?: Session; open: boolean; setOpen: (o: boolean) => void; keyHint: string;
  compact?: () => unknown; details: () => void;
}) {
  const [u] = useUsage(client, host, agent, true);
  const ref = useOutside(open, setOpen);
  const c = session?.context;
  const pct = c ? ctxPct(c) : null;
  const tip = pct === null ? t("ctx.tipNone", { agent, host }) : t("ctx.tip", { pct });
  const R = 6, L = 2 * Math.PI * R;
  return (
    <span ref={ref} className="usage-chip-wrap">
      <button type="button" className={`ctx-ring ${pct === null ? "" : ctxLevel(pct)}`} aria-expanded={open} aria-haspopup="dialog" aria-label={tip}
        title={`${tip} (${keyHint})`} onClick={() => setOpen(!open)}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r={R} className="ctx-track" />
          {pct !== null && <circle cx="8" cy="8" r={R} className="ctx-fill" strokeDasharray={`${(L * Math.max(pct, 2)) / 100} ${L}`} transform="rotate(-90 8 8)" />}
        </svg>
      </button>
      {open && (
        <div className="usage-pop ctx-pop" role="dialog" aria-label={t("ctx.title")}>
          {session && <>
            <div className="usage-pop-head">
              <b>{t("ctx.title")}</b>
              <span className="grow" />
              <span className="mono">{c ? `${tokens(c.used)} / ${tokens(c.window)} (${pct}%)` : "—"}</span>
            </div>
            {c && <span className={`ctx-meter ${ctxLevel(pct!)}`}><span className="meter" role="meter" aria-label={t("ctx.title")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct!}>
              <span style={{ width: `${pct}%` }} />
              {c.compactAt && c.compactAt < c.window && <i className="ctx-mark" style={{ left: `${(c.compactAt / c.window) * 100}%` }} title={t("ctx.compactAt", { n: tokens(c.compactAt) })} />}
            </span></span>}
            <div className="usage-pop-head">
              <span className="dim ctx-note">{!c ? t("ctx.none") : c.compactAt ? t("ctx.untilCompact", { n: tokens(Math.max(0, c.compactAt - c.used)) }) : t("ctx.left", { n: tokens(Math.max(0, c.window - c.used)) })}
                {" · "}{t("ctx.age", { d: span(Date.now() - session.createdAt) })}</span>
              <span className="grow" />
              {c && (compact ? <Confirm label={t("ctx.compact")} act={compact} /> : <button disabled title={t("ctx.busy")}>{t("ctx.compact")}</button>)}
            </div>
            <div className="mi-sep" />
          </>}
          <div className="usage-pop-head">
            <b>{t("ctx.limits")}</b>{u?.account?.plan && <span className="dim">· {u.account.plan}</span>}
            <span className="grow" />
            {u && <span className="dim small">{t("usage.updated", { time: new Date(u.fetchedAt).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) })}{u.live ? ` · ${t("usage.live")}` : ""}</span>}
          </div>
          {!u ? <div className="dim">{t("common.loading")}</div>
            : u.account?.kind === "apiKey" ? <p className="dim">{t("usage.perToken")} {consoleOf(agent)}</p>
            : <>
              {/* credits are a real balance, not a cost estimate: shown whatever showCost says */}
              <Meters u={u} />
              {!good(u) && <p className="dim">{!u.error || u.error === "plan limits unavailable" ? t("usage.afterReply") : u.error}</p>}
            </>}
          <div><button type="button" className="link dim" onClick={() => (setOpen(false), details())}><Icon name="settings" size={12} /> {t("ctx.details")}</button></div>
        </div>
      )}
    </span>
  );
}

// A popover's anchor: a press outside it closes it.
function useOutside(open: boolean, setOpen: (o: boolean) => void) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", down, true);
    return () => document.removeEventListener("mousedown", down, true);
  }, [open]);
  return ref;
}

// What runs in the open chat, above its composer while anything does (client/running.ts). A line opens the tasks
// popover at it: the chat's background tasks, the picked one's output tail (polled every 2 s while open) and Stop
// for a running one, then the agents running in the turn and the workspace's running scripts (logs in the dock's Run tab).
export function RunningStrip({ client, host, session, events, scripts, showRun }: { client: Client; host: string; session: Session; events: SessionEvent[]; scripts: { name: string; title?: string }[]; showRun: () => void }) {
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<string>();
  const [out, setOut] = useState<{ for: string; text: string }>();
  const [now, setNow] = useState(Date.now);
  const ref = useOutside(open, setOpen);
  const all = runningOf(session, events, scripts, now), { lines, more } = strip(all), items = detailsOf(session, all);
  const picked = items.find((x) => x.id === sel) ?? items[0], task = picked?.task;
  useEffect(() => {
    if (!all.length) return;
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, [!all.length]);
  useEffect(() => {
    if (!open || !task) return;
    const id = task.id;
    const load = () => client.call(host, "session.taskOutput", { session: session.id, task: id }).then((r) => setOut({ for: id, text: r.text }), () => {});
    void load();
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [open, host, session.id, task?.id]);
  if (!all.length && !open) return null;
  const stop = (id: string) => client.call(host, "session.stopTask", { session: session.id, task: id }).catch((e: Error) => notify(`✕ ${e.message}`));
  const pick = (x: RunLine) => (setSel(detailId(x)), setOpen(true));
  return (
    <span ref={ref} className="run-strip usage-chip-wrap" role="region" aria-label={t("tasks.title")}>
      {lines.map((x, i) => (
        <button type="button" key={i} className={`run-line ${x.kind}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => pick(x)}>
          <span className="run-text">{x.text}</span>{!i && <span className="dim small">{t("run.openClick")}</span>}
        </button>
      ))}
      {more > 0 && <button type="button" className="run-line dim" onClick={() => pick(all[3]!)}>{t("run.more", { n: more })}</button>}
      {open && (
        <div className="usage-pop tasks-pop" role="dialog" aria-label={t("tasks.title")}>
          <div className="usage-pop-head"><b>{t("tasks.title")}</b></div>
          {!items.length && <div className="dim">{t("tasks.none")}</div>}
          {items.map(({ id, task: x, line }) => x ? (
            <button type="button" key={id} className="task-row" aria-pressed={x === task} onClick={() => setSel(id)}>
              <span className={`task-st ${x.status}`}>{t(`tasks.${x.status}`)}</span>
              <span className="dim">{t(`tasks.${x.kind}`)}</span>
              <span className="task-desc">{(x.name ?? x.agentType) && <span className="agent-name">{x.name ?? x.agentType} · </span>}{x.description}</span>
              <span className="dim mono">{taskAge(x, now)}</span>
            </button>
          ) : line && (
            // an agent in the turn: its step, no output to show; a script: its log in the dock
            <button type="button" key={id} className="task-row" aria-pressed={line === picked?.line} onClick={() => (line.script ? (setOpen(false), showRun()) : setSel(id))}>
              <span className="task-st running">{t("tasks.running")}</span>
              <span className="dim">{t(line.script ? "tasks.script" : "tasks.agent")}</span>
              <span className="task-desc">{line.text.slice(2)}</span>
              <span />
            </button>
          ))}
          {task?.command && <div className="task-cmd mono dim" title={task.command}>$ {task.command}</div>}
          {task && <pre className="task-out mono">{out?.for === task.id ? lastLines(out.text) || t("panel.noOutput") : t("common.loading")}</pre>}
          {task?.status === "running" && <div className="usage-pop-head"><span className="grow" /><Confirm danger label={t("tasks.stop")} act={() => stop(task.id)} /></div>}
        </div>
      )}
    </span>
  );
}

const consoleOf = (a: AgentKind) => {
  const host = a === "codex" ? "platform.openai.com" : "console.anthropic.com";
  return <a href={`https://${host}`} target="_blank" rel="noreferrer">{host}</a>;
};

// off: why none is fetched (host offline, agent not installed), shown in place of "loading".
type UsageOf = ReturnType<typeof useUsage>;
function Usage({ usage: [u, get], a, connected, off, api }: { usage: UsageOf; a: AgentKind; connected: boolean; off?: string; api: boolean }) {
  if (a === "antigravity" || (a === "opencode" && (!u || (u.error && !u.credits)))) return null; // agy has no usage API; opencode none without an OpenRouter key
  const head = u && <><span className="grow" /><span className="dim small">{t("usage.updated", { time: new Date(u.fetchedAt).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) })}{u.live ? ` · ${t("usage.live")}` : ""}</span>
    <IconButton icon="refresh" label={t("usage.refresh")} disabled={!connected} onClick={() => get(true)} /></>;
  return (
    <Sec id="usage" title={t("usage.title")} head={head}>
      {!u ? <div className="dim">{off ?? t("common.loading")}</div>
        : api || u.account?.kind === "apiKey" ? <p className="dim">{t("usage.perToken")} {consoleOf(a)}</p>
        : <>
          {u.account?.plan && <div className="dim small">{t("usage.plan", { plan: u.account.plan })}</div>}
          <Meters u={u} />
          {u.error && !u.windows.length && <p className="dim">{u.error === "plan limits unavailable" ? t("usage.afterReply") : u.error}</p>}
        </>}
    </Sec>
  );
}

// A write-only key: a secret plus the agent env entry referencing it, saved together with one mark.
function KeyField({ name, envVar, secrets, used, save }: {
  name: string; envVar: string; secrets: { name: string; updatedAt: number }[] | null; used: boolean;
  save: (value: string | null | undefined, use: boolean) => Promise<boolean>; // value undefined: the secret stays as it is
}) {
  const [v, setV] = useState("");
  const [edit, setEdit] = useState(false);
  const set = secrets?.find((x) => x.name === name);
  if (set && used && !edit) {
    return (
      <div className="key-row">
        <span className="mono">{envVar}</span>
        <span className="dim small grow">{t("agents.keySet", { date: new Date(set.updatedAt).toLocaleDateString(locale()) })}</span>
        <button onClick={() => setEdit(true)}>{t("settings.secrets.replace")}</button>
        <Confirm label={t("common.remove")} act={() => save(null, false)} />
      </div>
    );
  }
  return (
    <form className="key-row" onSubmit={(e) => (e.preventDefault(), save(v, true).then((ok) => ok && (setV(""), setEdit(false))))}>
      <span className="mono">{envVar}</span>
      <input type="password" className="grow" autoComplete="new-password" name={`key-${envVar}`} placeholder={t("agents.keyPlaceholder")} value={v} onChange={(e) => setV(e.target.value)} required={!set || used} />
      {set && !used && !v ? <>
        <button type="button" className="primary" onClick={() => save(undefined, true)}>{t("agents.useSaved")}</button>
        <Confirm label={t("common.remove")} act={() => save(null, false)} />
      </> : <button className="primary">{t("common.save")}</button>}
      {edit && <button type="button" onClick={() => setEdit(false)}>{t("settings.cancel")}</button>}
    </form>
  );
}

// A missing tool's Install (or an opencode v1's upgrade): a terminal tab on the host running its method (client/install.ts).
// upgrade: the tool is there but too old, so the button says so rather than "Install".
export function InstallButton({ tool, host, install, upgrade }: { tool: Installable; host: string; install: (t: Installable) => void; upgrade?: boolean }) {
  return (
    <button className="ghost" title={t(upgrade ? "install.upgradeTip" : "install.tip", { tool, host })} onClick={() => install(tool)}>
      <Icon name="arrowDown" size={12} /> {t(upgrade ? "install.upgrade" : "install.button")}
    </button>
  );
}
// A newer version of an installed tool (tool.updates, asked when the page opens): its update in a terminal tab, the way
// the tool was installed (client/install.ts updateCmd).
export function UpdateButton({ tool, host, x, install }: { tool: Installable; host: string; x: ToolStatus | null | undefined; install: (t: Installable, up?: { via?: ToolStatus["via"] }) => void }) {
  useSyncExternalStore(subscribe, getVersion);
  const version = state.updates.get(host)?.latest[tool];
  return version && x ? (
    <button className="ghost" title={t("install.updateTip", { tool, host, version })} onClick={() => install(tool, { via: x.via })}>
      <Icon name="arrowUp" size={12} /> {t("install.update", { version })}
    </button>
  ) : null;
}
// A tool to (re)install: missing, or opencode still on v1.
export const toInstall = (tool: string, x: { version?: string | null } | null | undefined) => !x || (tool === "opencode" && isV1(x.version));

// Advanced: proxy & paths, typed fields over the agent's own env (the raw editor below lists them too): its home
// dir, proxy base URL and write-only keys (a hostd secret <AGENT>_<VAR> behind a ${secret:…} reference). opencode
// reads no single base URL; its provider keys are its sign-in.
const ADV: Record<AgentKind, { base?: string; keys: string[] }> = {
  claude: { base: "ANTHROPIC_BASE_URL", keys: ["ANTHROPIC_AUTH_TOKEN"] },
  codex: { base: "OPENAI_BASE_URL", keys: ["OPENAI_API_KEY"] },
  opencode: { keys: [] },
  antigravity: { keys: [] },
};

// A new chat's model: the loadout's slot wins, then the host override, then the CLI's own default.
export function defaultModel(list: ReturnType<typeof peek>, slot: Slot | undefined, cur: AgentSettings) {
  const id = slot?.model ?? cur.model ?? list?.models.find((m) => m.isDefault)?.id;
  const m = id ? list?.models.find((x) => x.id === id) : undefined;
  const src: "loadout" | "host" | "cli" = slot ? "loadout" : cur.model ? "host" : "cli";
  return { src, name: m?.name ?? id, effort: slot ? slot.effort : cur.effort, efforts: m?.efforts ?? [] };
}

type Row = AgentKind | "gh";
type Chip = "ok" | "missing" | "unknown" | "notInstalled" | "offline";
const chipOf = (st: HostStatus | null, connected: boolean, tool: unknown, auth?: AgentAuth): Chip =>
  !st ? (connected ? "unknown" : "offline") : !tool ? "notInstalled" : auth?.auth ?? "unknown";
const CHIP_CLASS: Record<Chip, string> = { ok: "ok", missing: "warn", unknown: "", notInstalled: "", offline: "" };
const shortVersion = (v?: string | null) => v?.match(/\d+(\.\d+)+/)?.[0] ?? v ?? "";

// One line per tool; a press opens it in place (one at a time).
function RowHead({ id, chip, version, model, usage, open, toggle, action }: {
  id: Row; chip: Chip; version?: string | null; model?: string; usage?: ReactNode; open?: boolean; toggle?: () => void; action?: ReactNode;
}) {
  const inner = <>
    {id === "gh" ? <Icon name="plug" size={18} /> : <AgentGlyph agent={id} size={18} />}
    <span className="agent-id"><b>{id === "gh" ? "GitHub" : id}</b>{version && <span className="dim small mono">{shortVersion(version)}</span>}</span>
    <span className={`badge ${CHIP_CLASS[chip]}`}>{t(`agents.chip.${chip}`)}</span>
    {model && <span className="dim small agent-model">{model}</span>}
    <span className="grow" />
    {usage}
  </>;
  return toggle ? (
    <button type="button" className="agent-sum" aria-expanded={open} onClick={toggle}>{inner}<Icon name={open ? "chevronDown" : "chevronRight"} size={14} /></button>
  ) : <div className="agent-sum">{inner}{action}</div>;
}

// The row's usage: its fullest plan window.
function MiniUsage({ u }: { u: AgentUsage | null }) {
  const w = u?.windows.reduce<UsageWindow | null>((x, y) => ((y.usedPercent ?? -1) > (x?.usedPercent ?? -1) ? y : x), null);
  if (w?.usedPercent == null) return null;
  return (
    <span className={`mini-meter ${level(w)}`} title={`${windowLabel(w.label)} ${w.usedPercent}%`}>
      <span className="meter"><span style={{ width: `${Math.min(100, w.usedPercent)}%` }} /></span>
      <span className="meter-pct mono">{w.usedPercent}%</span>
    </span>
  );
}

function AgentBody({ client, h, a, hs, st, setHost, recheck, reloadSettings, login, install, editModels, file, usage }: {
  client: Client; h: HostState; a: AgentKind; hs: HostSettings; st: HostStatus | null; setHost: (p: unknown) => Promise<unknown>; recheck: () => void; reloadSettings: () => void;
  login: (device?: boolean) => void; install: (t: Installable, up?: { via?: ToolStatus["via"] }) => void; editModels: () => void; file?: ReactNode; usage: UsageOf;
}) {
  const host = h.name;
  const cur: AgentSettings = hs.agents?.[a] ?? {};
  const auth: AgentAuth | undefined = st?.agents[a];
  const tool = st?.tools[a];
  const s = useSave();
  const sign = useSave();
  const adv = useSave();
  const homeS = useSave(); // its own: its error shows under the field
  const envSave = useSave();
  const [secrets, , reloadSecrets] = useLoad(() => remember(`${host}/secrets`, client.call(host, "secret.list", {})), [host, h.connected], [host]);
  const [draft, setDraft] = useState<Rows | null>(null);
  const api = apiMode(a, hs);
  const [want, setWant] = useState<"cli" | "api" | null>(null);
  const mode = want ?? (api ? "api" : "cli");
  const set = (k: keyof AgentSettings) => (v: string) => s.go(() => setHost({ agents: { [a]: { [k]: v || null } } }));
  // A typed save lands in an open raw-env draft too, which keeps its other edits. Names match trimmed, as the
  // draft's save reads them: every row naming k goes, one [k, v] takes the first one's place.
  const inDraft = (k: string, v: string | null) =>
    setDraft((d) => {
      if (!d) return d;
      const i = d.findIndex(([x]) => x.trim() === k), rest = d.filter(([x]) => x.trim() !== k);
      if (v !== null) rest.splice(i < 0 ? rest.length : i, 0, [k, v]);
      return rest;
    });
  // Secret and env entry in one action. The reference goes before its secret does: an env never points at a
  // deleted secret, and a failed delete leaves an unused key that Remove clears again.
  const key = (envVar: string, name: string) => (value: string | null | undefined, use: boolean) =>
    sign.go(async () => {
      if (value) await client.call(host, "secret.set", { name, value });
      await setHost({ agents: { [a]: { env: { [envVar]: use ? ref(name) : null } } } });
      inDraft(envVar, use ? ref(name) : null);
      if (value === null) await client.call(host, "secret.delete", { name });
      setWant(null);
      reloadSecrets();
    });
  const envSet = (k: string, sv = adv) => (v: string) => sv.go(() => setHost({ agents: { [a]: { env: { [k]: v || null } } } }).then(() => inDraft(k, v || null)));
  const toCli = () => (setWant("cli"), api && key(API_KEY[a]!.env, API_KEY[a]!.secret)(undefined, false));
  const slot = slotsFor(a)[0];
  const m = defaultModel(peek(host, a), slot, cur);
  const setEffort = (v: string) => m.src === "loadout"
    ? setLoadout(loadout().map((x) => (x === slot ? { ...x, effort: v || undefined } : x)))
    : void s.go(() => setHost({ agents: { [a]: { effort: v || null } } }));
  const envRows = draft ?? rowsOf(cur.env);
  const envPatch = patch(cur.env, objOf(envRows));
  const cmd = loginCmd(a, tool?.path).join(" ");
  const run = ( // the bare command; its path in the tooltip
    <button disabled={!h.connected || !tool} title={t("settings.hosts.loginTip", { host, command: cmd })} onClick={() => login()}><Icon name="play" size={10} /> {t("agents.run", { command: loginCmd(a).join(" ") })}</button>
  );
  const dot = !st ? "" : auth?.auth === "ok" ? "ok" : auth?.auth === "missing" || !tool ? "err" : "";
  // No status (offline and never seen, or still loading): unknown, not "not installed".
  const status = !st ? (h.connected ? t("common.loading") : t("agents.offline", { host })) : !tool ? t("agents.notInstalled", { agent: a }) : t(`agents.status.${auth?.auth ?? "unknown"}` as MsgKey);
  const a2 = ADV[a];
  return (
    <>
      <Sec id="signin" title={t("agents.signin")} head={<><span className="grow" />{file}<Mark s={sign} /></>}>
        {a !== "opencode" && a !== "antigravity" && (
          <div className="auth-cards" role="radiogroup" aria-label={t("agents.signin")}>
            <button type="button" role="radio" aria-checked={mode === "cli"} className={`auth-card${mode === "cli" ? " on" : ""}`} onClick={toCli} disabled={sign.busy}>
              <Icon name="terminal" size={18} /><b>{t("agents.cli")}</b>{mode === "cli" && <span className="tick"><Icon name="check" /></span>}
            </button>
            <button type="button" role="radio" aria-checked={mode === "api"} className={`auth-card${mode === "api" ? " on" : ""}`} disabled={!API_KEY[a] || sign.busy}
              title={API_KEY[a] ? undefined : t("agents.apiCodex")} onClick={() => setWant("api")}>
              <Icon name="key" size={18} /><b>{t("agents.api")}</b>{mode === "api" && <span className="tick"><Icon name="check" /></span>}
            </button>
          </div>
        )}
        {a === "codex" && <small className="dim">{t("agents.apiCodex")}</small>}
        {mode === "api" && API_KEY[a] ? (
          <KeyField name={API_KEY[a]!.secret} envVar={API_KEY[a]!.env} secrets={secrets} used={api} save={key(API_KEY[a]!.env, API_KEY[a]!.secret)} />
        ) : (
          <>
            <div className="status-line">
              <span className={`dot ${dot}`} /><span>{status}</span>
              <span className="dim small grow">{auth?.auth !== "ok" && tool ? auth?.detail : ""}</span>
              {st && (toInstall(a, tool) ? <InstallButton tool={a} host={host} install={install} upgrade={!!tool} /> : <UpdateButton tool={a} host={host} x={tool} install={install} />)}
              <CheckButton recheck={recheck} />
            </div>
            {auth?.info && auth.info.length > 0 && <Info info={auth.info} />}
            {a === "opencode" && (
              <div className="field-block">
                <b>{t("agents.providerKeys")}</b>
                <small className="dim">{t("agents.providerKeysNote")}</small>
                {PROVIDER_KEYS.map((v) => (
                  <KeyField key={v} name={`OPENCODE_${v}`} envVar={v} secrets={secrets} used={cur.env?.[v] === ref(`OPENCODE_${v}`)} save={key(v, `OPENCODE_${v}`)} />
                ))}
              </div>
            )}
            <div className="row-actions">
              {a === "codex" && host !== "local" ? ( // a remote codex can log in with a device code too
                <span className="split">
                  {run}
                  <MenuButton title={t("agents.loginMenu")} items={() => [{ label: t("menu.loginDevice"), hint: loginCmd(a, undefined, true).join(" "), disabled: !h.connected || !tool, act: () => login(true) }]}>▾</MenuButton>
                </span>
              ) : run}
              {a === "opencode" && <span className="dim small">{t("agents.opencodeLogin")}</span>}
            </div>
            {auth?.warning && <div className="banner warn">{auth.warning}</div>}
          </>
        )}
        <Err e={sign.err} />
      </Sec>
      <Usage usage={usage} a={a} connected={h.connected && !!tool} api={api}
        off={!h.connected ? t("usage.offline", { host }) : st && !tool ? t("agents.notInstalled", { agent: a }) : undefined} />
      <Sec id="defaults" title={t("agents.defaults")} head={<><span className="grow" /><Mark s={s} /></>}>
        <div className="field">
          <span>{t("agents.defaultModel")}</span>
          <span className="chips model-line">
            <span>{m.name ?? t("settings.agents.agentDefault")}</span>
            <span className={`badge model-src${m.src === "host" ? " accent" : ""}`} title={t(`agents.srcTip.${m.src}`)}>{t(`agents.src.${m.src}`)}</span>
            {m.efforts.length > 0 && (
              <select name={`${a}-effort`} aria-label={t("models.effort")} value={m.effort ?? ""} onChange={(e) => setEffort(e.target.value)}>
                <option value="">{t("agents.effortDefault")}</option>
                {m.efforts.map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            )}
            <button className="link" onClick={editModels}>{t("agents.editLoadout")}</button>
            {(cur.model || cur.effort) && <button className="link" onClick={() => s.go(() => setHost({ agents: { [a]: { model: null, effort: null } } }))}>{t("agents.clearOverride")}</button>}
          </span>
        </div>
        <div className="field">
          <span>{t("settings.agents.defaultPermission")}</span>
          <Seg name={`${a}-permission`} value={cur.defaultPermission ?? ""} onChange={set("defaultPermission")}
            options={[{ value: "", label: t("settings.agents.defaultBypass") }, { value: "bypass", label: "bypass" }, { value: "ask", label: "ask" }]} />
        </div>
        <Err e={s.err} />
      </Sec>
      <details className="card adv agent-adv">
        <summary><b>{t("agents.advTitle")}</b><Mark s={adv} /></summary>
        <small className="dim">{t("agents.advNote")}</small>
        <AutoField label={t("agents.home", { v: AGENT_HOME[a] })} value={cur.env?.[AGENT_HOME[a]] ?? ""} save={envSet(AGENT_HOME[a], homeS)} hint={homeS.err || undefined} placeholder={t("agents.homePlaceholder")} className="mono" name={`${a}-home`} />
        <div className="exe">
          <AutoField label={t("agents.executable")} value={cur.binary ?? ""} save={(v) => adv.go(() => setHost({ agents: { [a]: { binary: v || null } } }))}
            placeholder={tool?.path ?? t("settings.agents.binaryPlaceholder")} className="mono" name={`${a}-binary`} />
          <button disabled={!cur.binary} onClick={() => adv.go(() => setHost({ agents: { [a]: { binary: null } } }))}>{t("agents.useSystem")}</button>
        </div>
        {a2.base && <AutoField label={t("agents.baseUrl", { v: a2.base })} value={cur.env?.[a2.base] ?? ""} save={envSet(a2.base)} placeholder="https://proxy.example.com/v1" className="mono" name={`${a}-base`} />}
        {a2.keys.map((v) => {
          const name = `${a.toUpperCase()}_${v}`;
          return <KeyField key={v} name={name} envVar={v} secrets={secrets} used={cur.env?.[v] === ref(name)} save={key(v, name)} />;
        })}
        <Err e={adv.err} />
      </details>
      <details className="card adv" open={!!draft}>
        <summary><b>{t("agents.envFor", { agent: a })}</b><span className="dim small">{t("agents.envNote")}</span><Mark s={envSave} /></summary>
        <KV rows={envRows} set={setDraft} err={envSave.err} at={`host.agents.${a}.env`} />
        <Dirty on={!empty(envPatch)} s={envSave} discard={() => setDraft(null)}
          save={() => envSave.go(() => setHost({ agents: { [a]: { env: envPatch } } })).then((ok) => ok && (setDraft(null), reloadSettings()))} />
      </details>
    </>
  );
}

// Asks hostd again: versions and sign-in from each CLI's status command; no model call, no tokens.
const CheckButton = ({ recheck }: { recheck: () => void }) => (
  <button className="ghost" title={t("agents.checkTip")} onClick={recheck}><Icon name="refresh" size={12} /> {t("agents.check")}</button>
);
const Info = ({ info }: { info: [string, string][] }) => (
  <table className="table details">
    <tbody>{info.map(([k, v]) => <tr key={k}><th scope="row">{t(`agents.info.${k}` as MsgKey)}</th><td className={k === "version" ? "mono" : ""}>{v}</td></tr>)}</tbody>
  </table>
);

// Settings › Agents: Installed (one row per agent, and gh) and Available (not installed: Install). open: the expanded row.
export function AgentsPage({ client, h, agent, setAgent, login, install, openFile, fileItems, editModels }: {
  client: Client; h: HostState; agent: Row | null; setAgent: (a: Row | null) => void; login: (a: LoginKind, device?: boolean) => void; install: (t: Installable, up?: { via?: ToolStatus["via"] }) => void;
  openFile: (path: string) => void; fileItems: (path: string) => MenuItems; editModels: () => void;
}) {
  useSyncExternalStore(subscribe, getVersion);
  const host = h.name;
  const [v, err, reload] = useLoad(() => remember(`${host}/settings`, client.call(host, "settings.get", {})), [host, h.connected], [host]);
  const [st, stErr, recheck] = useStatus(client, host, h.connected);
  const setHost = (p: unknown) => client.call(host, "settings.setHost", { patch: p }).then(reload);
  const hs = v?.host ?? {};
  useEffect(() => void (h.connected && AGENTS.forEach((a) => st?.tools[a] && load((...x) => client.call(...x), host, a))), [host, h.connected, st]);
  useEffect(() => void (h.connected && loadUpdates(client, host)), [host, h.connected]);
  const rows: Row[] = [...AGENTS, "gh"];
  const installed = rows.filter((x) => !st || st.tools[x]), avail = rows.filter((x) => st && !st.tools[x]);
  const toggle = (x: Row) => () => setAgent(agent === x ? null : x);
  const fileOf = (a: AgentKind) => {
    const file = st?.agents[a].configFile;
    return file && <span className="split">
      <button onClick={() => openFile(file)}><Icon name="file" size={12} /> {t("agents.open", { file: file.split("/").pop()! })}</button>
      <MenuButton title={t("bar.editorTip")} items={() => fileItems(file)}>▾</MenuButton>
    </span>;
  };
  const row = (x: Row) => x === "gh" ? (
    <div key={x} className={`agent-row${agent === x ? " open" : ""}`} data-agent={x}>
      <RowHead id={x} chip={chipOf(st, h.connected, st?.tools.gh, st?.gh)} version={st?.tools.gh?.version} open={agent === x} toggle={toggle(x)} />
      {agent === x && <div className="agent-body"><GitHub h={h} st={st} recheck={recheck} login={() => login("gh")} install={install} /></div>}
    </div>
  ) : (
    <AgentRow key={x} a={x} open={agent === x} toggle={toggle(x)} client={client} h={h} hs={hs} st={st} loading={!v && !err} setHost={setHost} recheck={recheck}
      reloadSettings={reload} login={(device) => login(x, device)} install={install} editModels={editModels} file={fileOf(x)} />
  );
  return (
    <>
      <div className="agents-head">
        <b>{st ? t("agents.installed", { n: installed.length }) : t("settings.page.agents")}</b>
        <span className="grow" />
        <button className="ghost" title={t("agents.rescanTip")} onClick={recheck}><Icon name="refresh" size={12} /> {t("agents.rescan")}</button>
      </div>
      <Err e={h.connected ? err || stErr : ""} /> {/* offline: "is disconnected", which the screen's banner says with why */}
      <div className="agent-list">{installed.map(row)}</div>
      {avail.length > 0 && (
        <details className="agents-avail" open={!AGENTS.some((a) => st?.tools[a])}>
          <summary>{t("agents.available", { n: avail.length })}</summary>
          <div className="agent-list">
            {avail.map((x) => <div key={x} className="agent-row" data-agent={x}>
              <RowHead id={x} chip="notInstalled" action={<InstallButton tool={x} host={host} install={install} />} />
            </div>)}
          </div>
        </details>
      )}
    </>
  );
}
// An agent's row. Its usage is fetched while it is open and shared with the body; closed, it shows what is
// cached or arrives live.
function AgentRow({ a, open, toggle, loading, ...p }: Omit<Parameters<typeof AgentBody>[0], "a" | "usage"> & { a: AgentKind; open: boolean; toggle: () => void; loading: boolean }) {
  const { client, h, st, hs } = p;
  const usage = useUsage(client, h.name, a, open && h.connected && !!st?.tools[a]);
  const m = defaultModel(peek(h.name, a), slotsFor(a)[0], hs.agents?.[a] ?? {});
  return (
    <div className={`agent-row${open ? " open" : ""}`} data-agent={a}>
      <RowHead id={a} chip={chipOf(st, h.connected, st?.tools[a], st?.agents[a])} version={st?.tools[a]?.version} model={m.name} open={open} toggle={toggle}
        usage={<MiniUsage u={usage[0]} />} />
      {open && <div className="agent-body">
        {loading ? <div className="dim">{t("common.loading")}</div> : <AgentBody key={`${h.name}/${a}`} a={a} usage={usage} {...p} />}
      </div>}
    </div>
  );
}
// gh on the host: git over HTTPS and PRs. Its login goes like the agents' (through the host when remote).
function GitHub({ h, st, recheck, login, install }: { h: HostState; st: HostStatus | null; recheck: () => void; login: () => void; install: (t: Installable, up?: { via?: ToolStatus["via"] }) => void }) {
  const tool = st?.tools.gh, auth = st?.gh;
  const dot = !st ? "" : auth?.auth === "ok" ? "ok" : auth?.auth === "missing" || !tool ? "err" : "";
  const command = loginCmd("gh", tool?.path).join(" ");
  return (
    <Sec id="github" title={t("agents.signin")}>
      <div className="status-line">
        <span className={`dot ${dot}`} />
        <span>{!st ? (h.connected ? t("common.loading") : t("agents.offline", { host: h.name })) : !tool ? t("agents.notInstalled", { agent: "gh" }) : t(`agents.status.${auth?.auth ?? "unknown"}` as MsgKey)}</span>
        <span className="dim small grow">{tool ? auth?.detail : ""}</span>
        {st && (!tool ? <InstallButton tool="gh" host={h.name} install={install} /> : <UpdateButton tool="gh" host={h.name} x={tool} install={install} />)}
        <CheckButton recheck={recheck} />
      </div>
      {auth?.info && auth.info.length > 0 && <Info info={auth.info} />}
      <div className="row-actions">
        <button disabled={!h.connected || !tool} title={t("settings.hosts.loginTip", { host: h.name, command })} onClick={login}>
          <Icon name="play" size={10} /> {t("menu.login", { agent: "GitHub" })}
        </button>
        <span className="dim small">{t("agents.ghNote")}</span>
      </div>
    </Sec>
  );
}
