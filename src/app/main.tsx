/** @jsxImportSource react */
// Desktop app UI (Tauri webview, or a browser in dev). Talks only to `duckdock serve` through ws.ts;
// state lives in the TUI's store. Layout: the current host's projects > workspaces, its switcher on top |
// a workspace's chats | the panel over the dock.
// Keys: ⌘ on a Mac (Ctrl keeps its emacs/terminal meaning), Ctrl elsewhere outside a terminal; the command
// list below is the one keymap. Bare y/n/a answer an approval only while no text field has focus.
import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { ago, chatMark, connect, dismiss, find, flushSeen, getVersion, hitPath, key, lastActive, loadPrs, loadTickets, loadUpdates, MARKS, marksOf, notify, pendingApproval, recall, rows, select, selectedRow, setupText, shownDir, state, subscribe, summary, ticketOf, wsActive, wsLabel, type Key, type Mark } from "../client/store.ts";
import { prOf, stackOf } from "../client/prs.ts";
import { draftOf, keyOf as ticketKey, slugOf, type Ticket } from "../tickets.ts";
import type { HostState } from "../client/types.ts";
import { createWsClient } from "../client/ws.ts";
import { installable, installCmd, installDone, updateCmd, type Installable } from "../client/install.ts";
import { loginArgv, loginAuth, loginName, LOGINS, nativeCmd, type LoginKind } from "../client/native.ts";
import { AGENTS, type AgentKind, type ApprovalDecision, type HostSettings, type PermissionMode, type Project, type PullRequest, type Result, type ScriptState, secretNames, type Session, type ToolStatus, type TrustMode, type Workspace, type WorkspaceMode } from "../protocol.ts";
import { t, tn, usd } from "../i18n/index.ts";
import { ContextChip, RunningStrip } from "./agents.tsx";
import { AttachButton, Pending, useAttachments } from "./attach.tsx";
import { ApprovalStrip, Chat, fmtTime, type ForkAt, HostDown, OpenEvent } from "./chat.tsx";
import { pagerCmd } from "../client/steps.ts";
import { canSeed, fastOf, loadout, loadStatus, midTurn, ModelMenu, needsSeed, nextEffort, openLinks, peek, peekStatus, seedLoadout, setLoadout, SLOT_KEY, type Slot, slotLabel, switchBy, syncLoadout, useAvailability } from "./models.tsx";
import { LinkHost, links } from "./markdown.tsx";
import { Chip, type Anchor, Menu, MenuButton, type MenuItems, PickList, type PickItem, Popover, Seg } from "./ui/menu.tsx";
import { scriptDone, Side, useDock, useScripts } from "./dock.tsx";
import { Panel, PrBadge, TicketBadge, type PanelTab } from "./panel.tsx";
import { useSlash } from "./slash.tsx";
import { lastPref, msg, prefs, setPrefs, Settings, trustDot, trustTip, useLoad, type Prefs, type SettingsTab } from "./settings.tsx";
import { reopen, useLastOpen } from "../client/last.ts";
import { ALT, approvalKey, imeKey, isMod, kbd, keyOf, letter, MAC, MOD } from "./keys.ts";
import { copy, endpoint, invoke, tauri } from "./tauri.ts";
import { notices, shown as shownNotices } from "./notices.ts";
import { Term } from "./term.tsx";
import { addToHost, capUnread, cloneDir, currentHost, everywhere, groups, groupWss, landing, liveKey, membersOn, needsYou, prune, place, placeOf, rekey, urgentChat, waitingOf, type Group, type Place, type UserGroup } from "./sidebar.ts";
import { putDraft, useDrafts } from "./drafts.ts";
import { Chev, Icon } from "./ui/icons.tsx";
import { Confirm, ConfirmDialog, Dialog, IconButton, Resizer, Stat, Tab, Tabs } from "./ui/ui.tsx";

// The desktop app draws in its title bar (tauri.conf.json titleBarStyle Overlay): style.css makes room for the window buttons
if (tauri) {
  // full screen hides the window buttons, and their room goes: the window covers the whole screen only then
  const room = () => document.documentElement.toggleAttribute("data-tauri", !(innerWidth >= screen.width && innerHeight >= screen.height));
  room();
  addEventListener("resize", room);
}

type Row = ReturnType<typeof rows>[number];
type Client = ReturnType<typeof createWsClient>;

// Desktop notification for live approval requests / turn ends / errors the user isn't looking at, as
// enabled in app prefs (no-op in a browser).
type Attention = "approval_request" | "turn_end" | "error";
const NOTIFY: Record<Attention, Exclude<keyof Prefs["notify"], "script">> = { approval_request: "approval", turn_end: "turn", error: "error" };
function onAttention(row: Row, kind: Attention) {
  const pref = NOTIFY[kind];
  if (!prefs().notify[pref]) return;
  const body = t(`notify.${pref}`);
  invoke("notify", { title: `${row.session.id} · ${row.host.name}`, body });
}

// A run script ending (dock.tsx scriptDone) while the window is in the background: its title where known (the selected
// workspace's scripts), else its name.
function onScriptExit(u: Parameters<typeof scriptDone>[0] & { host: string; workspace: string }, title: string) {
  const body = scriptDone(u, title);
  if (!body || document.hasFocus()) return;
  const w = state.hosts.find((h) => h.name === u.host)?.workspaces.find((x) => x.id === u.workspace);
  invoke("notify", { title: `${w ? wsLabel(w) : u.workspace} · ${u.host}`, body });
}

// A host's dot class and status word: the host switcher and the status bar.
const hostSt = (h: HostState) => ({
  dot: h.connected ? (h.outdated === "hostd" ? "warn" : "ok") : h.error ? "err" : "warn pulse",
  word: h.connected ? t(h.outdated ? (h.outdated === "hostd" ? "side.outdated" : "side.clientOlder") : "side.connected") : t(h.error ? "common.disconnected" : "side.connecting"),
});
const StatusDot = ({ released }: { released?: boolean }) => <span className="glyph"><span className={`dot ${released ? "hollow" : "none"}`} /></span>;
// A chat's mark (store.ts markOf), or the most urgent of a workspace's, project's or host's chats with n of them
// unread; none: a faded dot (a released chat's hollow one).
function MarkGlyph({ m, n = 0, released }: { m?: Mark; n?: number; released?: boolean }) {
  if (!m) return <StatusDot released={released} />;
  const tip = m === "unread" && n > 1 ? tn("mark.unreadN", n) : t(`mark.${m}`);
  return (
    <span className="glyph" role="img" title={tip} aria-label={tip}>
      {m === "working" ? <span className="spin" /> : m === "input" ? <b className="mk-bang">!</b> : m === "bg" ? <span className="dot ok hollow" /> : <span className={`dot ${m === "error" ? "err" : "accent"}`} />}
    </span>
  );
}
const UnreadBadge = ({ n }: { n: number }) => <span className="badge solid" title={tn("mark.unreadN", n)} aria-label={tn("mark.unreadN", n)}>{n}</span>;
// The most urgent mark of these chats (on one host or several), and how many are unread.
const Marks = ({ on }: { on: { h: HostState; ss: Session[] }[] }) => {
  const ms = on.map(({ h, ss }) => marksOf(h.name, ss));
  const m = MARKS.find((x) => ms.some((y) => y.mark === x)), unread = ms.reduce((n, y) => n + y.unread, 0);
  return m ? <><MarkGlyph m={m} n={unread} />{unread ? <UnreadBadge n={unread} /> : null}</> : null;
};
// A workspace row's hover card, right of the row: branch and diff (or its PR), its most urgent chat in words, agent, age,
// and that chat's last reply line when its events are already loaded (never read for this).
function WsPeek({ h, w, pr, at, close }: { h: HostState; w: Workspace; pr?: PullRequest; at: DOMRect; close: () => void }) {
  const s = urgentChat(h.name, h.sessions.filter((x) => x.workspace.id === w.id));
  const m = s && chatMark(h.name, s), d = w.diff, active = wsActive(h, w);
  const said = s && state.events.get(key(h.name, s.id))?.findLast((e) => e.type === "assistant_text");
  const line = said?.type === "assistant_text" ? said.text.trim().split("\n").at(-1) : undefined;
  return (
    <Popover id="ws-peek" role="tooltip" className="ws-peek" anchor={at} side="right" focus={false} close={close}>
      <div className="peek-head">
        <span className="branch">{w.branch ?? w.dir}</span>
        {pr ? <PrBadge pr={pr} /> : d && (d.added || d.removed) ? <Stat className="ws-diff" add={d.added} del={d.removed} /> : null}
      </div>
      {s && <div>{m ? t(`mark.${m}`) : t(`status.${s.status}`)} · {s.agent}{active ? ` · ${ago(Date.now() - active)}` : ""}</div>}
      {line && <div className="peek-line">{line}</div>}
    </Popover>
  );
}
// Keyboard for a role=button element: Enter and Space press it.
const pressKeys = (press: () => void) => ({ role: "button", tabIndex: 0,
  onKeyDown: (e: React.KeyboardEvent) => e.target === e.currentTarget && (e.key === "Enter" || e.key === " ") && (e.preventDefault(), e.stopPropagation(), press()) });
// Inline rename (double-click, or Rename… in the row's menu): Enter or leaving saves a changed value, Esc keeps it.
function Rename({ value, label, save, done }: { value: string; label: string; save: (v: string) => Promise<unknown>; done: () => void }) {
  return (
    <input className="rename" autoFocus defaultValue={value} aria-label={label} onClick={(e) => e.stopPropagation()} onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        else if (e.key === "Escape") (e.preventDefault(), (e.currentTarget.value = value), e.currentTarget.blur());
      }}
      onBlur={(e) => {
        const v = e.currentTarget.value.trim();
        done();
        if (v && v !== value) run(save(v));
      }} />
  );
}
const EDITORS: Record<Prefs["editor"], () => string> = { code: () => "VS Code", zed: () => "Zed", custom: () => t("settings.app.customCommand") };
const WIDTHS: Prefs["chatWidth"][] = ["narrow", "medium", "full"];
const scriptTitle = (s: ScriptState) => s.title ?? s.name;

// k null: not tied to a chat (agent login), shown in every workspace.
// title/note as t() arguments, rendered with the current language
type Msg = Parameters<typeof t>;
// retry: offered next to the exit note (a failed login or install).
interface Tab { id: number; k: Key | null; host: string; title: Msg; argv: string[]; relay?: boolean; note?: Msg; onExit?: (code: number) => void; retry?: () => void }
type Overlay =
  | { k: "palette"; q: string }
  | { k: "keys" }
  | { k: "notices" } // recent notices, newest first
  | { k: "confirm"; text: string; act: () => Promise<unknown>; label?: string }
  | { k: "host"; alias: string; log: string; busy: boolean; err?: string }
  | { k: "project"; host: string; q: string }
  | { k: "workspace"; host: string; project: Project }
  | { k: "import" }
  | { k: "usage" } // the chat's usage popover
  | { k: "handoff"; r: Row; slot: Slot } // continue the chat with another agent
  | { k: "move"; host: string; ws: Workspace; to?: string }
  | { k: "settings"; tab: SettingsTab; host?: string; project?: string; agent?: AgentKind };

// A keyboard command: key is e.key with ⌘ (an upper-case letter means ⌘⇧). off: not applicable now.
interface Cmd { id: string; key?: string; label: string; run: () => void; off?: boolean; keywords?: string }

const ok = (text: string) => notify(text, "ok"); // a success toast (green)
const run = (p: Promise<unknown>) => p.catch((e) => notify(msg(e), "error"));
// Tauri ignores target=_blank: serve opens links in the system browser.
const sysOpen = (client: Client, url: string) => (tauri ? void run(client.openUrl(url)) : void window.open(url, "_blank", "noopener"));

// Home dir per host (from fs.list), to show paths as ~/…
const homes = new Map<string, string>();
const tilde = (host: string, p: string) => {
  const h = homes.get(host);
  return h && (p === h || p.startsWith(`${h}/`)) ? `~${p.slice(h.length)}` : p;
};
const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";

// A composer, a new chat's or a chat's: its text with the command menu and images, then a row: attach, chips (what
// differs per kind), model, the keymap, Send (stop: a chat's Stop in its place). onKey runs after the command menu;
// true takes the key.
function Composer({ warn, strip, slash, att, input, text, setText, send, keys, sendOff, sendTip, why, rows, placeholder, onKey, note, chips, model, stop }: {
  warn?: React.ReactNode; strip?: React.ReactNode; slash: ReturnType<typeof useSlash>; att: ReturnType<typeof useAttachments>; input: React.RefObject<HTMLTextAreaElement | null>;
  text: string; setText: (v: string) => void; send: () => void; keys: () => void; sendOff: boolean; sendTip?: string; why?: string;
  rows: number; placeholder: string; onKey?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => boolean | void; note?: React.ReactNode; chips: React.ReactNode; model: React.ReactNode; stop?: React.ReactNode;
}) {
  return (
    <div className="composer">
      {warn}
      {strip}
      <div className="box">
        {slash.popup}
        <Pending atts={att.atts} remove={att.remove} />
        <textarea ref={input} rows={Math.max(rows, Math.min(12, text.split("\n").length))} value={text} placeholder={placeholder}
          onChange={(e) => setText(e.target.value)} onPaste={att.onPaste}
          onKeyDown={(e) => {
            if (slash.onKey(e) || onKey?.(e)) return;
            if (e.key === "Enter" && !e.shiftKey && !imeKey(e.nativeEvent)) (e.preventDefault(), send());
          }} />
        {note}
        <div className="box-row chips">
          <AttachButton add={att.add} />
          {chips}
          <span className="grow" />
          {model}
          <button className="x" title={t("bar.hint")} aria-label={t("cmd.keys")} onClick={keys}>?</button>
          {stop || <button className="primary sm" disabled={(!text.trim() && !att.atts.length) || sendOff} title={sendTip} onClick={send}>{t("chat.send")}<Icon name="arrowUp" size={12} /></button>}
        </div>
      </div>
      {why && <div className="dim small" role="status">{why}</div>}
    </div>
  );
}

// Modal form; FormData values arrive trimmed. On success shows the overlay submit returns (or none);
// on failure toasts and stays open.
function FormModal({ title, label, submit, close, children }: {
  title: string;
  label: string;
  submit: (v: Record<string, string>) => Promise<Overlay | void>;
  close: (next?: Overlay | null) => void;
  children: React.ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog className="form-modal" aria-busy={busy}>
      <form onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        const v = Object.fromEntries([...new FormData(e.currentTarget)].map(([k, x]) => [k, String(x).trim()]));
        submit(v).then((next) => close(next ?? null), (err) => (notify(msg(err), "error"), setBusy(false)));
      }}>
        <h3>{title}</h3>
        {children}
        <div className="actions">
          <button type="button" disabled={busy} onClick={() => close()}>{t("common.cancel")}</button>
          <button type="submit" className="primary" disabled={busy}>{busy ? "…" : label}</button>
        </div>
      </form>
    </Dialog>
  );
}

// The host's settings, fetched again when reload changes. null until they load.
const useHostSettings = (call: Client["call"], host: string | undefined, reload: unknown): HostSettings | null =>
  useLoad(() => (host ? call(host, "settings.get", {}).then((v) => v.host) : Promise.resolve(null)), [host, reload], [host])[0];
// The permission a chat gets when session.create omits it: "ask" in an unsafe project, else the host's
// agent setting, else bypass. null until the host settings load.
const defaultPerm = (hs: HostSettings | null, agent: AgentKind, unsafe: boolean): PermissionMode | null =>
  unsafe ? "ask" : hs ? hs.agents?.[agent]?.defaultPermission ?? "bypass" : null;
// "" = omit permission; the chip names what that resolves to without sending it.
// Bypass, picked or the default, says on hover what it means.
function PermChip({ value, set, def, prefix }: { value: "" | PermissionMode; set: (v: "" | PermissionMode) => void; def: PermissionMode | null; prefix?: string }) {
  return (
    <Chip prefix={prefix} value={value} onChange={set} title={(value || def) === "bypass" ? t("chat.bypassTip") : undefined}
      options={[{ value: "", label: def ? t("chat.permDefault", { mode: t(`perm.${def}`) }) : t("common.default") }, { value: "bypass", label: t("perm.bypass") }, { value: "ask", label: t("perm.ask") }]} />
  );
}
const AGENT_CHOICES = AGENTS.map((a) => ({ value: a, label: a }));

// Continue a chat in a new one with another agent (session.handoff): an optional instruction, the permission.
function HandoffModal({ call, r, slot, def, close, done }: {
  call: Client["call"]; r: Row; slot: Slot; def: PermissionMode | null; close: () => void; done: (s: Session) => void;
}) {
  const [perm, setPerm] = useState<"" | PermissionMode>("");
  const host = r.host.name;
  const fast = fastOf(host, slot, r.session.workspace.projectId);
  return (
    <FormModal title={t("handoff.title", { target: `${slot.agent} · ${slotLabel(host, slot, r.session.workspace.projectId)}` })} label={t("handoff.go")} close={close} submit={async (v) => {
      done(await call(host, "session.handoff", { session: r.session.id, agent: slot.agent, ...(slot.model && { model: slot.model }),
        ...(slot.effort && { effort: slot.effort }), ...(fast && { fast: true }), ...(perm && { permission: perm }), ...(v.prompt && { prompt: v.prompt }) }));
    }}>
      <p className="dim">{t("handoff.note")}</p>
      <input name="prompt" autoFocus maxLength={8000} placeholder={t("handoff.prompt")} />
      <div className="frow">{t("common.permission")} <span className="chips"><PermChip value={perm} set={setPerm} def={def} /></span></div>
    </FormModal>
  );
}

function ImportModal({ call, hosts, host: init, close, done }: { call: Client["call"]; hosts: string[]; host: string; close: () => void; done: (host: string, s: Session) => void }) {
  const [host, setHost] = useState(init);
  const [agent, setAgent] = useState<AgentKind>("claude");
  const [perm, setPerm] = useState<"" | PermissionMode>("");
  const def = defaultPerm(useHostSettings(call, host, null), agent, false);
  return (
    <FormModal title={t("modal.import")} label={t("modal.importBtn")} close={close} submit={async (v) => {
      done(host, await call(host, "session.import", { agent, ...(perm && { permission: perm }), agentSessionId: v.id! }));
    }}>
      <div className="frow">{t("common.host")} <span className="chips"><Chip value={host} onChange={setHost} options={hosts.map((h) => ({ value: h, label: h }))} /></span></div>
      <div className="frow">{t("common.agent")} <span className="chips"><Chip value={agent} onChange={setAgent} options={AGENT_CHOICES} /></span></div>
      <label>{t("common.sessionId")} <input name="id" className="mono" required autoFocus placeholder={t("modal.sessionIdPlaceholder")} /></label>
      <div className="frow">{t("common.permission")} <span className="chips"><PermChip value={perm} set={setPerm} def={def} /></span></div>
    </FormModal>
  );
}

// Loads each item now and every 60 s while the window has focus, and again when the items change.
function usePoll<T>(items: readonly T[], load: (x: T) => void) {
  useEffect(() => {
    const go = (all: boolean) => (all || document.hasFocus()) && items.forEach(load);
    go(true);
    const timer = setInterval(() => go(false), 60_000);
    return () => clearInterval(timer);
  }, [items.join()]);
}

// Folders of q's directory part on host (fs.list), filtered by the rest; shared by the add-project and move pickers.
function useFolders(call: Client["call"], host: string, q: string) {
  const cut = q.lastIndexOf("/");
  const valid = q.startsWith("/") || q.startsWith("~");
  const dir = !valid ? "~/" : cut < 0 ? "~" : q.slice(0, cut + 1);
  const tail = !valid ? q : cut < 0 ? "" : q.slice(cut + 1);
  const [ls, setLs] = useState<{ host: string; dir: string; r?: Result<"fs.list">; err?: string } | null>(null);
  useEffect(() => {
    let live = true;
    call(host, "fs.list", { path: dir }).then(
      (r) => live && (homes.set(host, r.home), setLs({ host, dir, r })),
      (e) => live && setLs({ host, dir, err: String(e?.message ?? e) }),
    );
    return () => void (live = false);
  }, [host, dir]);
  const cur = ls?.host === host && ls.dir === dir ? ls : null;
  const items = (cur?.r?.dirs ?? []).filter((d) => shownDir(tail, d))
    .map((d) => ({ id: d.name, label: `${d.name}/`, badge: d.git ? "git" : undefined, git: d.git }));
  const empty = cur?.err ? <span className="err">{cur.err}</span> : cur ? t("pick.noDirs") : t("common.loading");
  // The parent of dir, or "" while home is unknown.
  const d = dir.replace(/\/$/, "");
  const base = d === "~" ? cur?.r?.home ?? "" : d;
  const up = base && `${parent(base)}/`.replace("//", "/");
  return { valid, dir, tail, cur, items, empty, up };
}

// Folder picker over fs.list on any connected host. The input is the path; the list shows the folders of
// its directory part, filtered by the rest.
function AddProject({ call, host, q, set, add, close }: {
  call: Client["call"];
  host: string;
  q: string;
  set: (host: string, q: string) => void;
  add: (host: string, path: string) => Promise<void>;
  close: () => void;
}) {
  const { valid, dir, tail, cur, items, empty, up } = useFolders(call, host, q);
  const [busy, setBusy] = useState(false);
  const target = (tail ? q : dir).replace(/(.)\/$/, "$1");
  const git = tail ? cur?.r?.dirs.find((d) => d.name === tail)?.git : cur?.r?.git;
  const home = target === "~" || target === cur?.r?.home; // the whole home folder: offered, not the obvious click
  const h = state.hosts.find((x) => x.name === host);
  const shortcuts = [...new Set(["~/", ...(prefs().recentDirs[host] ?? []), ...(h?.projects.map((p) => parent(p.path)) ?? [])].map((p) => (p === "~/" ? p : `${tilde(host, p).replace(/\/$/, "")}/`)))].slice(0, 8);
  const go = (path: string) => {
    if (busy) return;
    setBusy(true);
    add(host, path).catch((e) => (notify(msg(e), "error"), setBusy(false)));
  };
  const keepFocus = (e: React.MouseEvent) => e.preventDefault(); // chips leave the caret in the path input
  return (
    <Dialog className="picker" onClose={close}>
        <h3>{t("modal.addProject")}</h3>
        <div className="chips">
          {state.hosts.map((x) => (
            <button key={x.name} className={`chip${x.name === host ? " on" : ""}`} disabled={!x.connected} onMouseDown={keepFocus} onClick={() => set(x.name, "~/")}>
              {x.name}{x.connected ? "" : ` · ${t("common.disconnected")}`}
            </button>
          ))}
        </div>
        <div className="chips small">{shortcuts.map((s) => <button key={s} className="chip" onMouseDown={keepFocus} onClick={() => set(host, s)}>{s}</button>)}</div>
        <PickList items={items} q={q} setQ={(v) => set(host, v)} filter={tail} placeholder="~/code/repo"
          empty={empty}
          onPick={(x) => (x.git ? go(dir + x.id) : set(host, `${dir}${x.id}/`))}
          onKey={(e, sel) => {
            const atEnd = e.currentTarget.selectionStart === q.length;
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !sel)) (e.preventDefault(), valid && go(target));
            else if ((e.key === "Tab" && !e.shiftKey) || (e.key === "ArrowRight" && atEnd && sel)) {
              e.preventDefault();
              if (sel) set(host, `${dir}${sel.id}/`);
            } else if (e.key === "Backspace" && !tail && atEnd && valid) (e.preventDefault(), up && set(host, up));
          }} />
        {cur?.r?.truncated && <div className="dim small">{t("pick.truncated")}</div>}
        <div className="actions">
          <button className={home ? "" : "primary"} disabled={busy || !valid} onClick={() => go(target)}>{busy ? "…" : t("pick.add", { path: target })}</button>
          <span className="dim small">{git === undefined ? "" : git ? t("pick.gitNote") : t("pick.folderNote")}</span>
        </div>
        <div className="dim small">{t("pick.keys")}</div>
    </Dialog>
  );
}

// New workspace: a new branch (name, branch), an existing branch (local or origin's, fetched first), an open
// PR or a ticket, picked from a filtered list. A branch, PR or ticket some workspace already has opens that one instead.
// A ticket's workspace opens with the ticket as its new chat's draft (filled).
type WsParams = { mode: WorkspaceMode; name?: string; branch?: string; pr?: number };
function NewWorkspace({ client, host, p, close, create, jump, filled }: {
  client: Client; host: string; p: Project; close: () => void; create: (v: WsParams) => Promise<Workspace>; jump: (w: Workspace) => void;
  filled: (w: Workspace, x: Ticket) => void;
}) {
  const [mode, setMode] = useState<WorkspaceMode>(p.git ? "worktree" : "folder");
  const [src, setSrc] = useState<"new" | "branch" | "pr" | "ticket">("new");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [br, setBr] = useState<Result<"project.branches"> | null>(null);
  useEffect(() => {
    setQ("");
    if (src === "branch" && !br) client.call(host, "project.branches", { project: p.id, fetch: true }).then(setBr, (e) => setBr({ local: [], remote: [], error: String(e?.message ?? e) }));
    if (src === "pr") void loadPrs(client, host, p.id);
    if (src === "ticket") void loadTickets(client.tickets.list, p.origin ?? "");
  }, [src]);
  const go = (v: Omit<WsParams, "mode">, x?: Ticket) => {
    if (busy) return;
    setBusy(true);
    create({ mode, ...v }).then((w) => (close(), x && filled(w, x)), (e) => (notify(msg(e), "error"), setBusy(false)));
  };
  const wss = state.hosts.find((h) => h.name === host)?.workspaces.filter((w) => w.projectId === p.id && !w.archivedAt) ?? [];
  const hasFolder = wss.some((w) => w.mode === "folder");
  const open = (w: Workspace) => (close(), jump(w));
  const list = state.prs.get(key(host, p.id));
  const held = (b: string) => wss.find((w) => w.branch === b);
  const inWs = (w?: Workspace) => (w ? t("pr.inWs", { name: wsLabel(w) }) : undefined);
  const branches = br ? [...br.local.map((b) => ({ b, hint: t("modal.local") })), ...br.remote.filter((b) => !br.local.includes(b)).map((b) => ({ b, hint: t("modal.origin") }))]
    .map(({ b, hint }) => ({ id: `${hint}/${b}`, label: b, hint, b, badge: inWs(held(b)) })) : [];
  const prs = (list?.prs ?? []).filter((x) => x.state === "open")
    .map((x) => ({ id: String(x.number), label: `#${x.number} ${x.title}`, hint: `${x.head} · ${x.author}`, x, badge: inWs(wss.find((w) => prOf([x], w.branch, w.createdAt))) ?? (x.draft ? t("pr.state.draft") : undefined) }));
  const tl = state.tickets.get(p.origin ?? "");
  const ticketWs = (x: Ticket) => wss.find((w) => ticketKey(w.branch) === x.key);
  const tickets = (tl?.tickets ?? []).map((x) => ({ id: x.key, label: `${x.key} ${x.title}`, hint: `${x.state} · ${x.tracker}`, x, badge: inWs(ticketWs(x)) }));
  const tree = mode === "worktree";
  return (
    <Dialog className={`form-modal${tree && src !== "new" ? " picker" : ""}`} aria-busy={busy}>
      <h3>{t("modal.newWs", { name: p.name })}</h3>
      <div className="frow">{t("common.mode")}
        <Seg value={mode} onChange={setMode} options={[
          { value: "worktree", label: t("modal.worktree"), disabled: !p.git, title: p.git ? undefined : t("modal.notGit") },
          { value: "folder", label: t("modal.folderMode"), disabled: hasFolder, title: hasFolder ? t("modal.exists") : undefined },
        ]} />
      </div>
      {tree && (
        <div className="frow">{t("modal.source")}
          <Seg value={src} onChange={setSrc} options={[{ value: "new", label: t("modal.src.new") }, { value: "branch", label: t("modal.src.branch") }, { value: "pr", label: t("modal.src.pr") }, { value: "ticket", label: t("modal.src.ticket") }]} />
        </div>
      )}
      {tree && src === "branch" ? (
        <>
          {br?.error && <div className="banner warn">{br.error}</div>}
          <PickList items={branches} q={q} setQ={setQ} placeholder={t("modal.filterBranches")} empty={br ? t("modal.noBranches") : t("common.loading")}
            onPick={(x) => (held(x.b) ? open(held(x.b)!) : go({ branch: x.b }))} />
          <div className="dim small">{t("modal.srcKeys")}</div>
        </>
      ) : tree && src === "pr" ? (
        <>
          <PickList items={prs} q={q} setQ={setQ} placeholder={t("modal.filterPrs")} empty={list?.error ? <span className="err">{list.error}</span> : list ? t("modal.noPrs") : t("common.loading")}
            onPick={({ x }) => {
              const w = wss.find((w) => prOf([x], w.branch, w.createdAt));
              w ? open(w) : go({ pr: x.number });
            }} />
          <div className="dim small">{t("modal.srcKeys")}</div>
        </>
      ) : tree && src === "ticket" ? (
        <>
          {tl?.error && <div className="banner warn">{tl.error}</div>}
          <PickList items={tickets} q={q} setQ={setQ} placeholder={t("modal.filterTickets")} empty={tl?.unset ? t("modal.noTrackers") : tl ? t("modal.noTickets") : t("common.loading")}
            onPick={({ x }) => {
              const w = ticketWs(x);
              // Linear's own branch name links the PR to it; else <branchPrefix>eng-123-title
              w ? open(w) : go(x.branch ? { branch: x.branch } : { name: slugOf(x) }, x);
            }} />
          <div className="dim small">{t("modal.ticketKeys")}</div>
        </>
      ) : (
        <form onSubmit={(e) => {
          e.preventDefault();
          const v = Object.fromEntries([...new FormData(e.currentTarget)].map(([k, x]) => [k, String(x).trim()]));
          go({ ...(v.name && { name: v.name }), ...(tree && v.branch && { branch: v.branch }) });
        }}>
          <label>{t("common.name")} <input name="name" autoFocus placeholder={mode === "folder" ? p.name : t("common.optional")} /></label>
          {tree && <label>{t("common.branch")} <input name="branch" className="mono" placeholder="duckdock/<name>" /></label>}
          <div className="actions">
            <button type="button" disabled={busy} onClick={close}>{t("common.cancel")}</button>
            <button type="submit" className="primary" disabled={busy}>{busy ? "…" : t("modal.create")}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

// The move dialog's folder field: path input plus the target host's folders; picking one enters it.
function FolderPick({ call, host, q, set }: { call: Client["call"]; host: string; q: string; set: (q: string) => void }) {
  const { valid, dir, tail, items, empty, up } = useFolders(call, host, q);
  return (
    <PickList items={items} q={q} setQ={set} filter={tail} placeholder="~/code/repo" empty={empty}
      onPick={(x) => set(`${dir}${x.id}/`)}
      onKey={(e, sel) => {
        const atEnd = e.currentTarget.selectionStart === q.length;
        if ((e.key === "Tab" && !e.shiftKey && sel) || (e.key === "ArrowRight" && atEnd && sel)) (e.preventDefault(), set(`${dir}${sel.id}/`));
        else if (e.key === "Backspace" && !tail && atEnd && valid && up) (e.preventDefault(), set(up));
      }} />
  );
}

// Move a worktree workspace to another connected host (serve runs move.ts). The project there: one with the same
// origin, a clone, or a folder added as a project; a branch that diverged there can be overwritten or renamed.
// done's warnings: what the copy lacks there (secrets, chat env left behind), for the toast.
function MoveModal({ client, host, w, to: init, close, done }: { client: Client; host: string; w: Workspace; to?: string; close: () => void; done: (host: string, w: Workspace, warnings: string[]) => void }) {
  const others = state.hosts.filter((x) => x.connected && x.name !== host).map((x) => x.name);
  const [to, setTo] = useState(init ?? others[0] ?? "");
  const [info, setInfo] = useState<{ to: string; origin: string | null; matches: Project[]; missing: string[] } | null>(null);
  const [how, setHow] = useState<"match" | "clone" | "add">("match");
  const [pick, setPick] = useState("");
  const [url, setUrl] = useState("");
  const [path, setPath] = useState("");
  const [chats, setChats] = useState(true);
  const [browse, setBrowse] = useState(false);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState("");
  const [err, setErr] = useState("");
  const [diverged, setDiverged] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setInfo(null);
    setDiverged(null);
    void Promise.all([
      client.call(host, "workspace.status", { id: w.id }).then((s) => s.origin ?? null, () => null),
      client.call(host, "settings.get", { project: w.projectId }).then((v) => secretNames(v.effective), (): string[] => []),
      client.call(to, "secret.list", {}).then((l) => l.map((x) => x.name), (): string[] => []),
    ]).then(async ([origin, names, have]) => {
      const matches = origin ? await client.call(to, "project.match", { origin }).catch((): Project[] => []) : [];
      if (!live) return;
      setInfo({ to, origin, matches, missing: names.filter((n) => !have.includes(n)) });
      setHow(matches.length ? "match" : origin ? "clone" : "add");
      setPick(matches.length === 1 ? matches[0]!.id : "");
      setUrl(origin ?? "");
      setPath(cloneDir(origin?.replace(/\.git$/, "").split(/[/:]/).pop() || w.name));
    });
    return () => void (live = false);
  }, [to]);
  const cur = info?.to === to ? info : null;
  async function go(onDiverged?: "overwrite" | "rename") {
    setBusy(true);
    setLog("");
    setErr("");
    if (!onDiverged) setDiverged(null); // a refused overwrite still offers rename
    try {
      let project = pick;
      const dest = path.replace(/(.)\/$/, "$1"); // picked folders end in /
      if (how !== "match") {
        // Kept as a match: a retry after a diverged branch must not clone again.
        const p = how === "clone" ? await client.call(to, "project.clone", { url, path: dest }) : await client.call(to, "project.add", { path: dest });
        setInfo((x) => x && { ...x, matches: [...x.matches.filter((m) => m.id !== p.id), p] });
        setHow("match");
        setPick((project = p.id));
      }
      const r = await client.moveWorkspace(host, to, { workspace: w.id, project, chats, ...(onDiverged && { onDiverged }) }, setLog);
      if ("diverged" in r) setDiverged(r.diverged);
      else return done(to, r.workspace, [...(r.missingSecrets.length ? [t("move.secretsShort", { host: to, names: r.missingSecrets.join(", ") })] : []),
        ...(r.envDropped.length ? [t("move.envDropped", { names: r.envDropped.join(", ") })] : [])]);
    } catch (e) {
      setErr(msg(e));
    }
    setBusy(false);
  }
  const ready = !!cur && (how === "match" ? !!pick : how === "clone" ? !!url && !!path : !!path);
  return (
    <Dialog className="form-modal move" aria-busy={busy}>
      <h3>{t("move.title", { name: wsLabel(w) })}</h3>
      <div className="frow">{t("move.host")} <span className="chips"><Chip value={to} onChange={setTo} options={others.map((h) => ({ value: h, label: h }))} /></span></div>
      {!cur ? <div className="dim">{t("common.loading")}</div> : (
        <>
          <div className="frow">{t("move.project")}
            <Seg value={how} onChange={setHow} options={[
              { value: "match", label: t("move.how.match"), disabled: !cur.matches.length },
              { value: "clone", label: t("move.how.clone"), disabled: !cur.origin },
              { value: "add", label: t("move.how.add") },
            ]} />
          </div>
          {!cur.matches.length && <div className="dim small">{cur.origin ? t("move.noMatch", { host: to, origin: cur.origin }) : t("move.noOrigin", { host: to })}</div>}
          {how === "match" && (
            <span className="chips">{cur.matches.map((p) => (
              <button key={p.id} type="button" className={`chip${p.id === pick ? " on" : ""}`} onClick={() => setPick(p.id)} title={p.path}>{p.name} <span className="dim">{tilde(to, p.path)}</span></button>
            ))}</span>
          )}
          {how === "clone" && <label>{t("move.url")} <input className="mono" value={url} onChange={(e) => setUrl(e.target.value)} /></label>}
          {how !== "match" && (
            <div className="frow">{t("move.path", { host: to })}
              <button type="button" className="small" aria-expanded={browse} onClick={() => setBrowse(!browse)}>{t(browse ? "move.browseHide" : "move.browse")}</button>
            </div>
          )}
          {how !== "match" && (browse ? <FolderPick call={client.call} host={to} q={path} set={setPath} /> : <input className="mono" value={path} onChange={(e) => setPath(e.target.value)} placeholder="~/code/repo" aria-label={t("move.path", { host: to })} />)}
          <label className="check"><input type="checkbox" checked={chats} onChange={(e) => setChats(e.target.checked)} /> {t("move.chats")}</label>
          {cur.missing.length > 0 && <div className="banner warn">{t("move.secrets", { host: to, names: cur.missing.join(", ") })}</div>}
          <p className="dim small">{t("move.note")}</p>
        </>
      )}
      {diverged && (
        <div className="banner warn stack">
          {t("move.diverged", { branch: diverged, host: to })}
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => go("rename")}>{t("move.rename", { branch: diverged })}</button>
            <Confirm label={t("move.overwrite")} danger act={() => go("overwrite")} />
          </div>
        </div>
      )}
      {log && <pre className="log">{log}</pre>}
      {err && <div className="banner err">{err}</div>}
      <div className="actions">
        <button type="button" disabled={busy} onClick={close}>{t("common.cancel")}</button>
        <button type="button" className="primary" disabled={busy || !ready || !!diverged} onClick={() => go()}>{busy ? "…" : t("move.go")}</button>
      </div>
    </Dialog>
  );
}

// The ask before a link opens: through its host (remote only), the system browser, or onto the clipboard. Each choice
// has its letter; Esc cancels.
function OpenAsk({ url, host, pty, go, close }: { url: string; host?: string; pty?: number; go: (how: "host" | "system" | "copy") => void; close: () => void }) {
  const opts = [...(host ? [["host", "h", t("open.viaHost", { host })] as const] : []), ["system", "b", t("open.system")] as const, ["copy", "c", t("open.copy")] as const];
  const pick = (how: "host" | "system" | "copy") => (close(), go(how));
  return (
    <Dialog className="open-ask" onClose={close} onKeyDown={(e) => {
      const o = !e.metaKey && !e.ctrlKey && !e.altKey && opts.find((x) => x[1] === letter(e));
      if (o) (e.preventDefault(), pick(o[0]));
      else if (e.key === "Escape") (e.preventDefault(), close()); // only the ask: what is under it stays
    }}>
      <b>{t(pty === undefined ? "open.title" : "open.loginTitle")}</b>
      <p className="mono url">{url}</p>
      {host && <small className="dim">{t(pty === undefined ? "open.hostNote" : "open.loginNote", { host })}</small>}
      <div className="actions">
        <button onClick={close}>{t("common.cancel")}</button>
        {opts.map(([how, k, label], i) => (
          <button key={how} autoFocus={i === 0} className={i === 0 ? "primary" : ""} onClick={() => pick(how)}>{label} <kbd>{k}</kbd></button>
        ))}
      </div>
    </Dialog>
  );
}

function TrustDot({ p, open }: { p: Project; open: () => void }) {
  if (p.trustColor === "grey") return <span className="dot none" />; // nothing to trust; the slot keeps names aligned
  return <span className={trustDot(p.trustColor)} title={t("trust.dot", { tip: trustTip(p.trustColor), mode: t(`trust.mode.${p.trustMode}`) })}
    onClick={(e) => (e.stopPropagation(), open())} />;
}

function App({ client }: { client: Client }) {
  useSyncExternalStore(subscribe, getVersion);
  const [view, setView] = useState<string>("chat"); // chat | t<id>
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null); // "w" or "c" + its key
  const [ctx, setCtx] = useState<{ at: Anchor; items: MenuItems } | null>(null);
  const [over, setOver] = useState<string | null>(null); // a workspace is dragged; the drop target under it ("" none)
  const [tabs, setTabs] = useState<Tab[]>([]);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const sending = useRef(false);
  const hist = useRef<{ k?: Key; i: number; draft: string; shown: string }>({ i: -1, draft: "", shown: "" }); // see histKey
  const [wsSel, setWsSel] = useState<string | null>(null); // "host/workspaceId"
  const [projSel, setProjSel] = useState<string | null>(null); // "host/projectId": a project picked without a workspace
  const [remoteBusy, setRemoteBusy] = useState(new Set<Key>()); // chats whose Remote Control switch is in flight
  const [panel, setPanel] = useState<PanelTab | null>("changes");
  // At or below NARROW px the right column folds by itself (prefs untouched), so the chat keeps its room; the toggle, ⌘D,
  // ⌘J, a panel tab or a dock tab opened shows it again until the width crosses back.
  const narrow = useSyncExternalStore(onResize, () => innerWidth <= NARROW);
  const [unfold, setUnfold] = useState(false);
  useEffect(() => setUnfold(false), [narrow]);
  const folded = narrow && !unfold;
  const rightOpen = !folded && (!!panel || prefs().dockOpen); // the right column shows (dock.tsx Side)
  const [tick, setTick] = useState(0);
  // The Dock icon's badge: chats that wait for an answer or have an unread reply (no-op in a browser).
  const attention = state.hosts.reduce((n, h) => n + marksOf(h.name, h.sessions).waiting, 0);
  useEffect(() => invoke("badge", { n: attention }), [attention]);
  // New chat composer: shown for a workspace without chats, or after ⌘N.
  const [compose, setCompose] = useState(false);
  const [perm, setPerm] = useState<"" | PermissionMode>("");
  const [sel, setSel] = useState<Slot | null>(null); // picked in the composer; null: the first slot this host can run
  const [noted, setNoted] = useState<Key | null>(null); // a chat whose model changed: "from the next turn" until then
  const [handoffReq, setHandoffReq] = useState<{ k: Key; n: number } | null>(null); // "Continue with…": that chat's model menu opens
  const [, bump] = useState(0);
  const [allUnread, setAllUnread] = useState(false); // Needs you: "+N more unread" clicked
  const [card, setCard] = useState<{ k: string; at: DOMRect } | null>(null); // a workspace row's hover card
  const peekTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [flash, setFlash] = useState<string | null>(null); // a workspace just created or moved in the sidebar: its row lights up
  const flashTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const flashWs = (k: string) => (clearTimeout(flashTimer.current), setFlash(k), (flashTimer.current = setTimeout(() => setFlash(null), 1600)));
  useEffect(() => void document.querySelector(".side .flash")?.scrollIntoView({ block: "nearest" }), [flash]);
  const [aliases, setAliases] = useState<string[]>([]); // ~/.ssh/config's hosts, offered by Add host
  const nextTab = useRef(1);
  const input = useRef<HTMLTextAreaElement>(null);

  const picked = selectedRow();
  const wsKey = projSel ? null : wsSel ?? (picked ? key(picked.host.name, picked.session.workspace.id) : null);
  const bare = state.hosts.flatMap((h) => h.projects.map((p) => ({ h, p }))).find((x) => key(x.h.name, x.p.id) === projSel);
  const wsRow = state.hosts.flatMap((host) => host.workspaces.map((ws) => ({ host, ws }))).find((r) => key(r.host.name, r.ws.id) === wsKey);
  const project = wsRow?.host.projects.find((p) => p.id === wsRow.ws.projectId);
  const order = (wsKey && prefs().chatOrder?.[wsKey]) || [];
  const orderAt = (k: string) => (order.indexOf(k) + 1 || order.length + 1); // stable sort: unordered chats keep theirs, last
  const chats = rows().filter((r) => wsRow && r.host.name === wsRow.host.name && r.session.workspace.id === wsRow.ws.id).sort((a, b) => orderAt(a.key) - orderAt(b.key));
  // A chat tab dragged onto another: dropped before it, or after it past its middle.
  const [dragChat, setDragChat] = useState<{ k: string; to?: string; after?: boolean } | null>(null);
  const dropChat = () => {
    if (!dragChat?.to || !wsKey || dragChat.to === dragChat.k) return;
    const ks = chats.map((c) => c.key).filter((k) => k !== dragChat.k);
    ks.splice(ks.indexOf(dragChat.to) + (dragChat.after ? 1 : 0), 0, dragChat.k);
    setPrefs({ chatOrder: { ...prefs().chatOrder, [wsKey]: ks } });
  };
  const cur = chats.find((r) => r.key === state.selected);
  // The chat open last in each workspace, reopened on coming back to it (this run only, as the TUI's).
  const lastChat = useRef(new Map<string, string>());
  if (wsRow && cur) lastChat.current.set(key(wsRow.host.name, wsRow.ws.id), cur.key);
  const composing = !!wsRow && (compose || !cur);
  // Each chat keeps its own draft, as does each workspace's new-chat composer ("new:" + the workspace). They outlive a
  // quit and a reload (a restarted serve, desktop/src-tauri main.rs, whose error page shows the open one's text).
  const draftFor = !wsRow ? undefined : composing ? `new:${wsKey}` : cur?.key;
  const [drafts, setDrafts] = useDrafts(draftFor);
  const text = (draftFor && drafts.get(draftFor)) || "";
  const setDraft = (k: string | undefined, v: string | ((was: string) => string)) =>
    k && setDrafts((m) => putDraft(m, k, typeof v === "function" ? v(m.get(k) ?? "") : v));
  const setText = (v: string | ((was: string) => string)) => setDraft(draftFor, v);
  const pending = cur && pendingApproval(cur.key);
  const events = cur ? state.events.get(cur.key) ?? [] : [];
  // The chat's cost so far: its turns' (hostd's Status panel sums the same); undefined until one reports it. shellOn: a
  // session.shell still runs. Per new event, not per render (length: the store may append in place).
  const { cost, shellOn } = useMemo(() => {
    const ended = new Set(events.flatMap((e) => (e.type === "shell_end" ? [e.id] : [])));
    return {
      cost: events.reduce<number | undefined>((n, e) => (e.type === "turn_end" && e.costUsd !== undefined ? (n ?? 0) + e.costUsd : n), undefined),
      shellOn: events.some((e) => e.type === "shell" && !ended.has(e.id)),
    };
  }, [events, events.length]);
  const call: Client["call"] = (h, m, p) => client.call(h, m, p);
  const att = useAttachments(view === "chat" ? draftFor : undefined);
  const bang = /^!\S/.test(text); // runs as session.shell
  const toChat = () => setView("chat");
  const wsRef = useRef(wsKey);
  wsRef.current = wsKey;
  const hostSettings = useHostSettings(call, wsRow?.host.name, overlay?.k === "settings");
  const why = useAvailability(call, wsRow?.host.name, !!wsRow?.host.connected, project?.id);
  // The composer's model: the pick, else the first loadout slot this host can run, else the host's agent default.
  const pickSel: Slot = sel ?? loadout().find((s) => !why(s)) ?? { agent: "claude", model: "" };
  // The composer's command menu: the chat's commands, or in the new-chat composer the picked agent's.
  const slash = useSlash(call, wsRow?.host.name, composing ? { agent: pickSel.agent, ...(project && { project: project.id }) } : cur && { session: cur.session.id }, text, setText);
  const agent = pickSel.agent;
  const defPerm = defaultPerm(hostSettings, agent, project?.trustMode === "unsafe");
  // Send is refused up front, with why: the agent is not on this host (else the send makes the chat, then fails), or
  // serve is gone. Unknown status counts as installed.
  const sendAgent = composing ? agent : cur?.session.agent;
  const st = wsRow && peekStatus(wsRow.host.name);
  const missing = !!st && !!sendAgent && !st.tools[sendAgent];
  const offline = !client.connected(), hostDown = !!wsRow && !wsRow.host.connected;

  // Composer choices are per visit: a bypass picked here must not carry into an unsafe project.
  function resetComposer() {
    setCompose(false);
    setPerm("");
    setSel(null);
  }
  function pickWs(host: string, wsId: string) {
    const k = key(host, wsId);
    setWsSel(k);
    setProjSel(null);
    resetComposer();
    setPrefs({ recent: [k, ...prefs().recent.filter((x) => x !== k)].slice(0, 5) });
    const here = rows().filter((r) => r.host.name === host && r.session.workspace.id === wsId);
    const open = reopen(here.map((r) => r.key), lastChat.current.get(k), (x) => {
      const r = here.find((y) => y.key === x)!;
      return chatMark(r.host.name, r.session);
    });
    if (open) select(open);
    toChat();
  }
  function pickChat(host: string, s: Session) {
    setWsSel(key(host, s.workspace.id));
    setProjSel(null);
    resetComposer();
    select(key(host, s.id));
    toChat();
  }
  // The switcher (sidebar.ts landing); nothing to open there: its empty state.
  function switchHost(h: HostState) {
    const to = landing(h, prefs().lastWs[h.name]);
    if (to.chat) return pickChat(h.name, to.chat);
    if (to.ws) return pickWs(h.name, to.ws);
    setPrefs({ host: h.name });
    setWsSel(""); // not the selected chat's workspace: the empty state
    setProjSel(null);
    resetComposer();
  }
  const settled = useLastOpen(lastPref, wsRow ? { host: wsRow.host.name, ws: wsRow.ws.id, ...(cur && { chat: cur.session.id }) } : null, (host, ws, chat) => {
    setWsSel(key(host, ws));
    if (chat) select(chat);
  });
  // Opening a workspace anywhere (a pick, the palette, a restore) makes its host the current one and its last there; not
  // the store's first selection before the restore (settled), which would overwrite that host's last.
  const openAt = wsRow && [wsRow.host.name, wsRow.ws.id] as const;
  useEffect(() => {
    const [h, w] = openAt ?? [];
    if (settled && h && w && (prefs().host !== h || prefs().lastWs[h] !== w)) setPrefs({ host: h, lastWs: { ...prefs().lastWs, [h]: w } });
  }, [openAt?.[0], openAt?.[1], settled]);

  // First run: the loadout is seeded once from the connected hosts' model settings (local's, when it has a row).
  const seeding = useRef(false);
  const connected = state.hosts.filter((h) => h.connected).map((h) => h.name);
  useEffect(() => {
    if (!needsSeed() || seeding.current || !canSeed(state.hosts)) return;
    seeding.current = true;
    Promise.all(connected.map((h) => call(h, "settings.get", {}).then((v) => ({ name: h, settings: v.host }), () => null)))
      .then((r) => void (needsSeed() && setLoadout(seedLoadout(r.filter((x) => x !== null)), true)))
      .finally(() => (seeding.current = false));
  }, [connected.join(), needsSeed()]);
  // Leaving settings, the host (re)connecting, the window coming back: a login or install there or elsewhere may have
  // changed what this host can run.
  const statusHost = wsRow?.host.connected ? wsRow.host.name : null;
  useEffect(() => void (!overlay && statusHost && loadStatus(call, statusHost, true)), [overlay?.k === "settings", statusHost]);
  useEffect(() => void (state.hosts.every((h) => !h.projects.length) && loadStatus(call, "local", true)), [overlay?.k === "settings", connected.join()]);
  useEffect(() => {
    const back = () => statusHost && loadStatus(call, statusHost, true);
    addEventListener("focus", back);
    return () => removeEventListener("focus", back);
  }, [statusHost]);

  useEffect(() => {
    if (view === "chat" && !overlay) input.current?.focus();
  }, [view, state.selected, composing, wsKey, overlay]);
  useEffect(() => void document.querySelector(".tabs .on")?.scrollIntoView({ block: "nearest", inline: "nearest" }), [view, state.selected, composing]);
  useEffect(() => {
    const off = client.on((u) => {
      if (u.type === "scriptExit") {
        const mine = key(u.host, u.workspace) === wsRef.current, s = mine ? scriptsRef.current.find((x) => x.name === u.name) : undefined;
        onScriptExit(u, s?.title ?? u.name);
        return void (mine && setTick((n) => n + 1));
      }
      if (u.type !== "event") return;
      const k = key(u.host, u.event.session);
      if (u.event.type === "turn_start") return setNoted((x) => (x === k ? null : x)); // the turn that runs the new model
      if (u.event.type !== "approval_request" && u.event.type !== "turn_end" && u.event.type !== "error") return;
      const row = rows().find((r) => r.key === k);
      if (u.event.type === "turn_end" && row && key(u.host, row.session.workspace.id) === wsRef.current) setTick((n) => n + 1);
      if (row && (k !== state.selected || !document.hasFocus())) onAttention(row, u.event.type);
    });
    return () => void off();
  }, []);
  // tick also moves on a script exit here, after run/stop, and as the project's trust changes (its file's scripts appear or go)
  useEffect(() => setTick((n) => n + 1), [project?.trustColor, project?.trustMode]);
  const wsHost = wsRow?.host.connected ? wsRow.host.name : null;
  const scripts = useScripts(client, wsHost && wsRow ? { host: wsHost, id: wsRow.ws.id, running: wsRow.ws.running } : null, tick);
  const scriptsRef = useRef(scripts);
  scriptsRef.current = scripts;
  useEffect(() => {
    if (wsHost && !homes.has(wsHost)) call(wsHost, "fs.list", {}).then((r) => (homes.set(wsHost, r.home), bump((n) => n + 1)), () => {});
  }, [wsHost]);
  // PRs of every git project on a connected host: now, each 60 s while the window has focus, and on picking a
  // workspace (hostd caches 60 s); the panel's refresh skips that cache.
  usePoll(state.hosts.flatMap((h) => (h.connected ? h.projects.filter((p) => p.git).map((p) => [h.name, p.id] as const) : [])), ([h, p]) => void loadPrs(client, h, p));
  useEffect(() => void (wsHost && project?.git && loadPrs(client, wsHost, project.id)), [wsKey]);
  // Tickets of every connected project's origin, as its PRs (one listing per origin; serve caches 60 s).
  usePoll([...new Set(state.hosts.flatMap((h) => (h.connected ? h.projects.flatMap((p) => (p.origin ? [p.origin] : [])) : [])))], (o) => void loadTickets(client.tickets.list, o));
  const tl = project?.origin ? state.tickets.get(project.origin) : undefined;
  const curTicket = ticketKey(wsRow?.ws.branch);
  const prsOf = (host: string, projectId: string) => state.prs.get(key(host, projectId))?.prs ?? [];
  const prFor = (host: string, w: Workspace) => prOf(prsOf(host, w.projectId), w.branch, w.createdAt);
  // In place: a dirty tree asks first, then saves it to a checkpoint (force). A PR another workspace has opens that one.
  async function switchPr(h: HostState, w: Workspace, pr: PullRequest) {
    const other = h.workspaces.find((x) => x.id !== w.id && x.projectId === w.projectId && !x.archivedAt && prOf([pr], x.branch, x.createdAt));
    if (other) return pickWs(h.name, other.id);
    if (pr.state !== "open") return notify(t("pr.mergedRow", { n: pr.number }), "error");
    const branch = pr.crossRepo ? `pr/${pr.number}` : pr.head;
    const go = (force: boolean) => call(h.name, "workspace.switch", { id: w.id, pr: pr.number, ...(force && { force }) }).then((r) => {
      if (r.existing) return (notify(t("pr.existing", { branch, name: wsLabel(r) })), pickWs(h.name, r.id));
      ok(t("pr.switched", { name: wsLabel(w), branch: r.branch ?? branch }));
      setTick((n) => n + 1);
    });
    const ask = () => setOverlay({ k: "confirm", text: t("pr.dirty", { name: wsLabel(w), n: pr.number, branch }), label: t("pr.switchForce"), act: () => go(true) });
    if ((await call(h.name, "workspace.status", { id: w.id })).dirty) return ask();
    // the tree changed since: hostd's refusal asks the same question
    await go(false).catch((e: Error) => (/^uncommitted changes/.test(e?.message) ? ask() : Promise.reject(e)));
  }
  async function createWs(host: string, p: Project, v: WsParams) {
    const w = await call(host, "workspace.create", { project: p.id, ...v });
    if (w.existing) notify(t("pr.existing", { branch: w.branch ?? "", name: wsLabel(w) }));
    pickWs(host, w.id);
    flashWs(key(host, w.id));
    return w;
  }
  // The ticket as a workspace's new-chat draft, unless one is typed there: never sent by itself (untrusted text).
  const fillTicket = (host: string, p: Project, w: Workspace, x: Ticket) =>
    client.tickets.view(x.key, p.origin ?? undefined).catch(() => ({ ticket: x, body: "", comments: [] }))
      .then((v) => setDraft(`new:${key(host, w.id)}`, (was) => was || draftOf(v)));
  // hostd refuses a busy workspace (an agent turn, approval, task or shell) unless forced: go(false), then that asks again.
  const unlessBusy = (go: (force: boolean) => Promise<unknown>, text: string, label: string) =>
    go(false).catch((e: Error) => {
      if (!/busy/.test(e?.message ?? "")) throw e;
      setOverlay({ k: "confirm", text, label, act: () => go(true) });
    });
  const archive = (h: HostState, w: Workspace) => unlessBusy((force) => call(h.name, "workspace.archive", { id: w.id, ...(force && { force }) })
    .then(() => ok(t("toast.archived", { name: wsLabel(w) }))), t("confirm.archiveBusy", { name: wsLabel(w) }), t("confirm.archiveForce"));
  const archiveWs = (h: HostState, w: Workspace) => setOverlay({
    k: "confirm", text: t("confirm.archive", { name: wsLabel(w), branch: w.branch ?? "" }), label: t("confirm.archiveBtn"), act: () => archive(h, w),
  });
  const restoreWs = (h: HostState, w: Workspace) =>
    run(call(h.name, "workspace.restore", { id: w.id }).then(() => (ok(t("toast.restored", { name: wsLabel(w) })), pickWs(h.name, w.id))));
  const curPr = wsRow?.ws.branch && project ? prFor(wsRow.host.name, wsRow.ws) : undefined;
  const curStack = curPr ? stackOf(prsOf(wsRow!.host.name, project!.id), curPr) : null;

  // A running chat's model as a slot; configure changes it from the next turn.
  const chatSel = (r: Row): Slot => ({ agent: r.session.agent, model: r.session.model ?? "", ...(r.session.effort && { effort: r.session.effort }), ...(r.session.fast && { fast: true }) });
  const configure = (r: Row, m: Slot) =>
    run(call(r.host.name, "session.configure", { session: r.session.id, model: m.model || null, effort: m.effort || null, fast: m.fast || null }).then(() => setNoted(r.key)));
  // A model picked for a running chat: its own agent's in place, another agent's after the handoff confirm.
  function switchModel(r: Row, s: Slot) {
    const how = switchBy(r.session.agent, r.session.status, s);
    if (how === "busy") notify(t("handoff.busy"), "error");
    else if (how === "handoff") setOverlay({ k: "handoff", r, slot: s });
    else configure(r, s);
  }
  const busy = (r: Row) => midTurn(r.session.status);
  // "Continue with…": the chat's model menu, other agents only.
  const continueWith = (r: Row) => (pickChat(r.host.name, r.session), setHandoffReq((x) => ({ k: r.key, n: (x?.n ?? 0) + 1 })));
  useEffect(() => void (handoffReq && setHandoffReq(null)), [handoffReq]); // the menu took it (child effects run first)
  // ^⌘1…5: a loadout slot this host can run.
  function pickSlot(i: number) {
    const s = loadout()[i];
    if (!s || why(s) || !wsRow) return;
    if (composing) return setSel(s);
    if (cur) switchModel(cur, s);
  }
  function cycleEffort() {
    const r = composing ? null : cur;
    const m = r ? chatSel(r) : pickSel;
    const host = r?.host.name ?? wsRow?.host.name;
    if (!host) return;
    const list = peek(host, m.agent, project?.id)?.models;
    const info = list?.find((x) => (m.model ? x.id === m.model : x.isDefault));
    if (!info?.efforts.length) return;
    const next = { ...m, effort: nextEffort(info.efforts, m.effort ?? "") || undefined };
    if (r) configure(r, next);
    else setSel(next);
  }

  // A chat of cur's host by id (a handoff's other end); the id once it is gone.
  const chatLink = (id: string) => {
    const r = cur && rows().find((x) => x.key === key(cur.host.name, id));
    return r ? { title: r.session.title || id, agent: r.session.agent, open: () => pickChat(r.host.name, r.session) } : { title: id };
  };
  // Other chats waiting for an approval; nextWaiting opens the next one after this chat.
  const waiting = rows().filter((r) => r.key !== cur?.key && r.session.status === "needs-approval");
  function nextWaiting() {
    const all = rows();
    const i = all.findIndex((x) => x.key === state.selected);
    const r = [...all.slice(i + 1), ...all.slice(0, i + 1)].find((x) => x.key !== state.selected && x.session.status === "needs-approval");
    if (r) pickChat(r.host.name, r.session);
  }
  const approve = (d: ApprovalDecision, id = pending?.id) => cur && id && cur.host.connected && run(call(cur.host.name, "session.approve", { session: cur.session.id, id, decision: d }));
  // "Always" grants more than this one call: the key and the buttons ask first, naming what it grants.
  const askAlways = (a: { id: string; always?: string }) =>
    setOverlay({ k: "confirm", text: t("ap.alwaysConfirm", { scope: a.always ?? "" }), label: t("ap.alwaysScope", { scope: a.always ?? "" }), act: async () => approve("always", a.id) });
  // The transcript's and the strip's buttons: Always asks first there too.
  const answer = (d: ApprovalDecision, id: string, scope?: string) => (d === "always" ? askAlways({ id, always: scope }) : approve(d, id));

  function openTab(t: Omit<Tab, "id">) {
    const id = nextTab.current++;
    setTabs((ts) => [...ts, { ...t, id }]);
    setView(`t${id}`);
    return id;
  }
  const patchTab = (id: number, p: Partial<Tab>) => setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)));
  function closeTab(id: number) {
    setTabs((ts) => ts.filter((t) => t.id !== id));
    setView((v) => (v === `t${id}` ? "chat" : v)); // functional: login's onExit holds an old closure
  }

  // Native agent TUI in tmux `dd-<id>-native`. Reclaim only when that tmux session is gone; a detach
  // (or closing the tab) leaves the session released and reopening reattaches.
  async function native(r = cur) {
    if (!r) return;
    const { host: { name: host }, session: s, key: k } = r;
    const rel = await call(host, "session.release", { session: s.id });
    if (!rel.agentSessionId) {
      await call(host, "session.reclaim", { session: s.id });
      throw new Error(t("err.noAgentSession"));
    }
    const name = `dd-${s.id}-native`;
    const cmd = nativeCmd(s.agent, rel.agentSessionId, rel.exe);
    const id = openTab({
      k, host, title: ["tab.native", { id: s.id }], argv: ["tmux", "new", "-A", "-s", name, "-c", rel.dir, ...cmd],
      onExit: () => run((async () => {
        const code = await new Promise<number>((res, rej) => client.openPty(host, ["tmux", "has-session", "-t", name], 80, 24, () => {}, res).catch(rej));
        if (code === 1) {
          await call(host, "session.reclaim", { session: s.id });
          patchTab(id, { note: ["tab.nativeExited"] });
        } else {
          patchTab(id, { note: ["tab.nativeDetached"] });
          notify(t("toast.nativeDetached", { id: s.id }));
        }
      })()),
    });
  }

  // An event's part not shown (session.dump), in the host's pager in a terminal tab; closed when the pager quits.
  async function openEvent(seq: number, r = cur) {
    if (!r) return;
    const host = r.host.name, { path } = await call(host, "session.dump", { session: r.session.id, seq });
    const id = openTab({ k: r.key, host, title: ["tab.event", { seq }], argv: pagerCmd(path), onExit: (code) => code === 0 && closeTab(id) });
  }

  function remove(r = cur) {
    if (!r) return;
    const { host, session: s } = r;
    setOverlay({ k: "confirm", text: t("confirm.removeChat", { id: s.id, title: s.title }), act: () => call(host.name, "session.remove", { session: s.id }) });
  }
  const interrupt = (r = cur) => r && run(call(r.host.name, "session.interrupt", { session: r.session.id }));
  // A turn's ⋯: a fork opens in its chat (in its new workspace), a reset asks first.
  const forkAt = (r: Row): ForkAt => (how, seq) => how === "reset"
    ? setOverlay({ k: "confirm", text: t("fork.resetConfirm"), label: t("fork.resetBtn"), act: () => call(r.host.name, "session.rewind", { session: r.session.id, seq }) })
    : void run(call(r.host.name, "session.fork", { session: r.session.id, seq, ...(how === "workspace" && { newWorkspace: true }) }).then((s) => pickChat(r.host.name, s)));

  // ↑/↓ on the first/last line recall this chat's sent messages, back to the draft; an edit makes the recalled
  // text the draft.
  function histKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (!cur || (e.key !== "ArrowUp" && e.key !== "ArrowDown") || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || imeKey(e.nativeEvent)) return;
    const ta = e.currentTarget, up = e.key === "ArrowUp";
    const h = hist.current.k === cur.key ? hist.current : (hist.current = { k: cur.key, i: -1, draft: "", shown: "" });
    if (h.i >= 0 && ta.value !== h.shown) h.i = -1;
    const sent = events.flatMap((x) => (x.type === "user" ? [x.text] : [])).reverse();
    const i = recall(sent.length, h.i, up, ta.value.slice(0, ta.selectionStart).split("\n").length - 1, ta.value.split("\n").length);
    if (i === null) return;
    e.preventDefault();
    if (h.i < 0) h.draft = ta.value;
    h.i = i;
    setText((h.shown = i < 0 ? h.draft : sent[i]!));
  }
  function send() {
    if (sending.current || !wsRow || (missing && !bang) || offline || hostDown || (!text.trim() && !att.atts.length)) return;
    if (composing) {
      const host = wsRow.host.name;
      const m = pickSel;
      const images = att.atts.map(({ mime, data }) => ({ mime, data })), clear = att.clear;
      if (images.length && wsRow.host.outdated === "hostd") return notify(t("attach.oldHost", { host })); // it ignores session.create's images
      const fast = fastOf(host, m, project?.id);
      sent(call(host, "session.create", { workspace: wsRow.ws.id, agent: m.agent, ...(perm && { permission: perm }), ...(m.model && { model: m.model }), ...(m.effort && { effort: m.effort }), ...(fast && { fast: true }), prompt: text, ...(images.length && { images }) }).then((s) => (clear(), setPrefs({ bypassNoted: true }), pickChat(host, s))));
    } else if (cur && text.trim() === "/compact") sent(call(cur.host.name, "session.compact", { session: cur.session.id }));
    else if (cur && bang) sent(call(cur.host.name, "session.shell", { session: cur.session.id, command: text.slice(1) }));
    else if (cur) {
      const images = att.atts.map(({ mime, data }) => ({ mime, data }));
      const clear = att.clear; // this chat's, even if another is open by the time it resolves
      sent(call(cur.host.name, "session.send", { session: cur.session.id, text, ...(images.length && { images }) }).then(clear));
    }
  }
  // The text (and images) go once hostd took them; refused, they stay. One send at a time; text typed meanwhile stays.
  function sent(p: Promise<unknown>) {
    sending.current = true;
    const was = text, k = draftFor; // that chat's, even if another is open by the time it resolves
    run(p.then(() => setDraft(k, (x) => (x === was ? "" : x)))).finally(() => (sending.current = false));
  }

  const openEditor = (host: string, dir: string, file?: string, editor = prefs().editor) =>
    run(client.openEditor(host, dir, file, editor, prefs().editorTemplate).then((r) =>
      notify(r.fallback ? t("toast.editorFallback", { editor, dir }) : t("toast.editorOpened", { argv: r.argv.join(" ") }))));
  const editorItems = (host: string, dir: string, file?: string): MenuItems => [
    ...(["code", "zed", "custom"] as const).map((e) => ({ label: EDITORS[e](), checked: e === prefs().editor, act: () => (setPrefs({ editor: e }), openEditor(host, dir, file, e)) })),
    null,
    { label: t("menu.copyPath"), act: () => copy(file ? `${dir}/${file}` : dir) },
  ];
  const split = (path: string) => [parent(path), path.slice(path.lastIndexOf("/") + 1)] as const;

  // A link, as Settings › Open links says, else asked. host: the one it can go through (a chat's link: the open
  // workspace's); pty: a login's, through its own tunnel.
  function openLink(url: string, host?: string, pty?: number) {
    const via = host && host !== "local" ? host : undefined, m = openLinks();
    if (m === "host" && via) run(client.openUrl(url, { host: via, pty }));
    else if (m !== "ask") sysOpen(client, url);
    else setAsks((a) => [...a, { url, host: via, pty }]);
  }
  links.open = (url, host = wsRow?.host.name) => void openLink(url, host); // no host given: the workspace's (its PR)
  const openRef = useRef(openLink);
  openRef.current = openLink;
  // Asks wait in turn on top of whatever is open; a login's go with it.
  const [asks, setAsks] = useState<{ url: string; host?: string; pty?: number }[]>([]);
  // The last ask closed and nothing took the focus back (a clicked link is gone from it): the composer, as after a dialog.
  useEffect(() => void (!asks.length && document.activeElement === document.body && view === "chat" && !overlay && input.current?.focus()), [asks.length]);
  useEffect(() => {
    const off = client.on((u) => {
      if (u.type === "openAsk") openRef.current(u.url, u.host, u.pty);
      if (u.type === "ptyExit") setAsks((a) => a.filter((x) => x.pty !== u.pty));
    });
    return () => void off();
  }, []);
  const settings = (tab: SettingsTab = "general", extra: { host?: string; project?: string; agent?: AgentKind } = {}) =>
    setOverlay({ k: "settings", tab, host: extra.host ?? wsRow?.host.name, ...extra });
  const projectSettings = (host: string, p: Project) => settings("project", { host, project: key(host, p.id) });
  // Exit 0 is confirmed by host.status (retried: the CLI may write its credentials late); a failed
  // login keeps its tab, whose output is the only diagnostics. Closing the tab kills the login; serve still
  // reports that exit, which is not a result (tabsRef: the closure's tabs are stale).
  async function authOk(host: string, kind: LoginKind) {
    for (const ms of [0, 500, 1000, 2000]) {
      await new Promise((r) => setTimeout(r, ms));
      if (loginAuth(await call(host, "host.status", { refresh: kind === "gh" }).catch(() => null), kind)?.auth === "ok") return true;
    }
    return false;
  }
  // Run by the path hostd uses: an agent outside the ssh shell's PATH, or set in its settings, logs in too.
  // relay: its URLs come back as asks (openLink), a remote one's through the host's network; device: codex's device code.
  async function login(host: string, kind: LoginKind, device = false) {
    setOverlay(null);
    const [st, hs] = await Promise.all([call(host, "host.status", {}).catch(() => null), kind === "gh" ? null : call(host, "settings.get", {}).catch(() => null)]);
    const agent = loginName(kind);
    const id = openTab({
      k: null, host, title: ["tab.login", { agent, host }], argv: loginArgv(kind, hs?.host, st?.tools[kind]?.path, device), relay: true,
      onExit: (code) => run((async () => {
        if (!tabsRef.current.some((x) => x.id === id)) return;
        if (code === -1) return notify(t("login.lost", { agent, host }), "error");
        // Done: back where it was (the toast says so), not into Settings › Agents.
        if (code === 0 && await authOk(host, kind)) return (ok(t("login.ok", { agent, host })), closeTab(id));
        patchTab(id, { retry: () => (closeTab(id), login(host, kind, device)) });
        notify(t(code === 0 ? "login.notYet" : "login.fail", { agent, host, code }), "error");
      })()),
    });
  }
  // A missing tool installed, or one updated (up: the way it was installed), on the host in a terminal tab (sudo and
  // installer prompts work there). Then hostd re-reads its login PATH and says whether the tool is there; a failed
  // run keeps its tab, which says why. After an update, hostd checks for updates again.
  function install(host: string, tool: Installable, up?: { via?: ToolStatus["via"] }) {
    const argv = up ? updateCmd(tool, up.via) : installCmd(tool), k = up ? "update" : "install";
    if (!argv) return;
    setOverlay(null);
    const id = openTab({
      k: null, host, title: [`tab.${k}`, { tool, host }], argv,
      onExit: (code) => run((async () => {
        if (!tabsRef.current.some((x) => x.id === id)) return;
        const r = await installDone(client, host, tool, code, !!up);
        if (r !== "ok") return (patchTab(id, { retry: () => (closeTab(id), install(host, tool, up)) }), notify(t(`${k}.${r}`, { tool, host, code }), "error"));
        ok(t(`${k}.ok`, { tool, host }));
        if (up) void loadUpdates(client, host, true); // before the page below asks: hostd hands it this check
        closeTab(id);
        settings(tool === "claude" || tool === "codex" ? "agents" : "advanced", { host, ...((tool === "claude" || tool === "codex") && { agent: tool }) });
      })()),
    });
  }
  const dock = useDock(client, wsRow ? { host: wsRow.host.name, id: wsRow.ws.id, dir: wsRow.ws.dir } : null, () => setTick((n) => n + 1));
  const shown = useRef(false);
  useEffect(() => void (shown.current ? setUnfold(true) : (shown.current = true)), [panel, dock.tab]);
  const showRun = () => (setUnfold(true), dock.show("run"));
  const stopAll = () => dock.stop(scripts.filter((s) => s.running).map((s) => s.name));
  const defScript = scripts.find((s) => s.default) ?? scripts[0];
  // The workspace's run scripts as menu items, a running one marked; picking one runs it.
  const scriptItems = (): MenuItems => scripts.map((s) => ({ label: scriptTitle(s), glyph: s.running ? <span className="dot ok" /> : undefined, hint: s.command,
    title: t("bar.runTip", { name: scriptTitle(s), command: s.command }), kbd: s === defScript ? kbd("r") : undefined, act: () => dock.run(s.name) }));

  const hostNames = state.hosts.filter((h) => h.connected).map((h) => h.name);
  const curH = currentHost(state.hosts, wsRow?.host.name, prefs().host), curHost = curH?.name ?? "local";
  const addProject = (host = curHost, q = "~/") => setOverlay({ k: "project", host, q });
  async function addProjectAt(host: string, path: string) {
    const p = await call(host, "project.add", { path });
    const dirs = prefs().recentDirs;
    setPrefs({ recentDirs: { ...dirs, [host]: [parent(p.path), ...(dirs[host] ?? []).filter((x) => x !== parent(p.path))].slice(0, 5) } });
    // Nothing is created here: an existing workspace opens, else the project's empty state offers one.
    const ws = (await call(host, "workspace.list", { project: p.id }))[0];
    setOverlay(null);
    if (ws) pickWs(host, ws.id);
    else pickProject(host, p.id);
  }
  function pickProject(host: string, id: string) {
    setPrefs({ host });
    setProjSel(key(host, id));
    resetComposer();
    toChat();
  }
  const canAddWs = (h: HostState, p: Project) => p.git || !h.workspaces.some((w) => w.projectId === p.id && w.mode === "folder");
  // One click: a worktree (or the folder workspace) named by its id, then the composer.
  const quickWs = (host: string, p: Project) =>
    run(call(host, "workspace.create", { project: p.id, mode: p.git ? "worktree" : "folder" }).then((w) => (ok(t("toast.wsCreated", { name: wsLabel(w) })), pickWs(host, w.id), flashWs(key(host, w.id)))));
  const newChat = () => (wsRow ? (setCompose(true), toChat()) : addProject());
  const createFrom = (host: string, p: Project) => setOverlay({ k: "workspace", host, project: p });
  const addHost = () => (setOverlay({ k: "host", alias: "", log: "", busy: false }), void client.sshAliases().then(setAliases, () => setAliases([])));

  const here = wsRow && project ? { h: wsRow.host, p: project } : bare; // the project ⌘⇧N adds to
  const cmds: Cmd[] = [
    { id: "palette", key: "k", label: t("cmd.palette"), run: () => setOverlay({ k: "palette", q: "" }) },
    { id: "newChat", key: "n", label: t("cmd.newChat"), run: newChat, off: !wsRow },
    { id: "newWs", label: t("cmd.newWs"), run: () => here && quickWs(here.h.name, here.p), off: !here || !canAddWs(here.h, here.p) },
    { id: "createFrom", key: "N", label: t("cmd.createFrom"), run: () => here && createFrom(here.h.name, here.p), off: !here || !canAddWs(here.h, here.p), keywords: "branch pull request pr" },
    { id: "archive", key: "A", label: t("cmd.archive"), run: () => wsRow && archiveWs(wsRow.host, wsRow.ws), off: !wsRow || wsRow.ws.mode !== "worktree" || !!wsRow.ws.archivedAt },
    { id: "pin", key: "P", label: t(wsKey && placeOf(prefs(), wsKey) === "pin" ? "cmd.unpin" : "cmd.pin"), run: () => wsKey && putWs(wsKey, placeOf(prefs(), wsKey) === "pin" ? null : "pin"), off: !wsRow || !!wsRow.ws.archivedAt },
    // F2 (the key handler): not a ⌘ key
    { id: "rename", label: t("cmd.renameWs"), run: () => wsKey && setRenaming(`w${wsKey}`), off: !wsRow?.host.connected || !!wsRow.ws.archivedAt },
    { id: "hosts", key: "H", label: t("cmd.hosts"), run: () => {
      const b = document.querySelector(".host-sw");
      if (b) setCtx({ at: b.getBoundingClientRect(), items: hostItems() });
    } },
    { id: "addProject", key: "O", label: t("cmd.addProject"), run: () => addProject(), keywords: "repo folder open" },
    { id: "editor", key: "e", label: t("cmd.editor", { editor: EDITORS[prefs().editor]() }), run: () => wsRow && openEditor(wsRow.host.name, wsRow.ws.dir), off: !wsRow },
    { id: "native", key: "o", label: t("cmd.native"), run: () => run(native()), off: !cur },
    { id: "shell", key: "t", label: t("cmd.shell"), run: () => dock.add(), off: !wsRow },
    { id: "run", key: "r", label: t("cmd.run", { name: defScript ? scriptTitle(defScript) : "" }), off: !defScript,
      run: () => defScript && (defScript.running ? dock.stop([defScript.name]) : dock.run(defScript.name)) },
    { id: "panel", key: "d", label: t("cmd.panel"), run: () => (folded ? (setUnfold(true), setPanel((p) => p ?? "changes")) : setPanel((p) => (p ? null : "changes"))), off: !wsRow },
    { id: "dock", key: "j", label: t("cmd.dock"), run: () => (folded ? (setUnfold(true), prefs().dockOpen || dock.toggle()) : dock.toggle()), off: !wsRow, keywords: "terminal setup run scripts" },
    { id: "interrupt", key: ".", label: t("cmd.interrupt"), run: () => interrupt(), off: !cur },
    { id: "remove", key: "Backspace", label: t("cmd.removeChat"), run: () => remove(), off: !cur || composing }, // the composer hides the chat
    { id: "remote", label: t("cmd.remote"), run: () => {
      if (!cur || remoteBusy.has(cur.key)) return; // one switch at a time: hostd refuses a second while the first runs
      const k = cur.key;
      setRemoteBusy((s) => new Set(s).add(k));
      run(call(cur.host.name, "session.remote", { session: cur.session.id, on: !cur.session.remote })).finally(() => setRemoteBusy((s) => (s.delete(k), new Set(s))));
    }, off: !cur || composing || remoteBusy.has(cur.key), keywords: "claude.ai mirror" },
    { id: "width", label: t("cmd.width", { width: t(`bar.width.${prefs().chatWidth}`) }), run: () => setPrefs({ chatWidth: WIDTHS[(WIDTHS.indexOf(prefs().chatWidth) + 1) % WIDTHS.length] }), keywords: "narrow medium full" },
    { id: "import", key: "i", label: t("cmd.import"), run: () => setOverlay({ k: "import" }) },
    { id: "addHost", label: t("cmd.addHost"), run: addHost, keywords: "ssh" },
    { id: "settings", key: ",", label: t("cmd.settings"), run: () => settings() },
    { id: "notices", label: t("cmd.notices"), run: () => setOverlay({ k: "notices" }), keywords: "toasts errors log history" },
    { id: "keys", key: "/", label: t("cmd.keys"), run: () => setOverlay({ k: "keys" }), keywords: "shortcuts hotkeys" },
    { id: "usage", key: "u", label: t("cmd.usage"), run: () => setOverlay({ k: "usage" }), off: !wsRow || view !== "chat" || (!cur && !composing), keywords: "limits plan quota credits context compact" },
    { id: "handoff", label: t("cmd.handoff"), run: () => cur && continueWith(cur), off: !cur || composing || busy(cur), keywords: "handoff agent claude codex opencode" },
    { id: "effort", key: "?", label: t("cmd.cycleEffort"), run: cycleEffort, off: !wsRow || (!composing && !cur) },
  ];
  const cmd = (id: string) => cmds.find((c) => c.id === id)!;
  const side = groups(state.hosts, curHost), needs = needsYou(state.hosts, curHost), listed = allUnread ? { shown: needs, more: 0 } : capUnread(needs);
  // Other hosts' asking or failed chats: the switcher's pill, a line per host in Needs you and the status bar.
  const others = state.hosts.filter((h) => h.name !== curHost).map((h) => ({ h, w: waitingOf(h) })).filter((x) => x.w.length);
  const otherN = others.reduce((n, x) => n + x.w.length, 0);
  // Pinned and grouped workspaces show there, not in their project; only the current host's.
  const { groups: ugs, pins } = prefs(), isLive = liveKey(state.hosts), placed = new Set([...pins, ...ugs.flatMap((g) => g.members)]);
  const wsAt = (k: string) => {
    const w = curH?.workspaces.find((x) => key(curHost, x.id) === k && !x.archivedAt), p = w && curH!.projects.find((x) => x.id === w.projectId);
    return p ? [{ h: curH!, p, w: w! }] : [];
  };
  const pinned = pins.flatMap(wsAt);
  const projWss = (g: Group) => groupWss(g).filter((x) => !x.w.archivedAt && !placed.has(key(x.h.name, x.w.id)));
  // Workspaces in sidebar order, for ⌘1…9.
  const wsOrder = [...pinned, ...ugs.flatMap((g) => (g.collapsed ? [] : g.members.flatMap(wsAt))), ...side.flatMap(projWss)];
  useEffect(() => {
    const n = prune(prefs(), state.hosts); // removed workspaces leave pins and groups
    if (n) setPrefs(n);
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (imeKey(e)) return; // Enter/Escape confirm or cancel the IME, wherever its field sits
      const t = e.target as HTMLElement;
      if (t.closest?.(".menu, .open-ask")) return; // the open menu (an ask) has the keys
      const inTerm = !!t.closest?.(".xterm");
      const mod = isMod(e, MAC, inTerm);
      const editable = t.isContentEditable || !!t.matches?.("input, textarea, select");
      const typing = t !== input.current && editable;
      if (e.key === "Backspace" && (typing || (t === input.current && text))) return; // ⌘⌫ edits text there
      const k = keyOf(e);
      // The usage popover is no modal: Esc closes it, other shortcuts close it and act (⌘U toggles it).
      const usage = overlay?.k === "usage";
      const ov = usage ? null : overlay;
      if (usage && e.key === "Escape") return setOverlay(null);
      if (usage && (mod || e.altKey) && !["Meta", "Control", "Alt", "Shift"].includes(e.key)) {
        setOverlay(null);
        if (mod && !e.altKey && k === "u") return e.preventDefault();
      }
      // ^⌘1…5 (Ctrl+Alt off Mac): a loadout slot, while the composer or a chat is in view.
      if ((MAC ? e.ctrlKey && e.metaKey : e.ctrlKey && e.altKey) && /^Digit[1-5]$/.test(e.code)) {
        e.preventDefault();
        if (!ov && !inTerm && view === "chat") pickSlot(Number(e.code.slice(5)) - 1);
        return;
      }
      const c = mod && !e.altKey ? cmds.find((x) => x.key === k) : undefined;
      if (c && !(c.id === "settings" && ov?.k === "settings")) { // open settings take ⌘, (to close)
        e.preventDefault();
        e.stopPropagation();
        if (!ov && !c.off) c.run();
        return;
      }
      if (mod && !e.altKey && !(e.ctrlKey && e.metaKey) && !ov && /^[1-9]$/.test(k)) {
        const x = wsOrder[Number(k) - 1];
        if (x) pickWs(x.h.name, x.w.id);
        return e.preventDefault();
      }
      // settings guards its draft; a form waits for its submit
      if (e.key === "Escape" && ov && ov.k !== "settings" && !(ov.k === "host" && ov.busy) && !document.querySelector(".modal[aria-busy=true]")) return setOverlay(null);
      if (ov || inTerm) return;
      if (e.key === "F2" && !editable && !cmd("rename").off) return (e.preventDefault(), cmd("rename").run());
      if (e.key === "Escape" && view !== "chat") return toChat();
      if (e.key === "Escape" && compose && cur) return setCompose(false);
      if (mod && e.altKey && e.key === "ArrowDown") return (nextWaiting(), e.preventDefault());
      if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        if (editable && (t as HTMLTextAreaElement).value) return; // typing there: the text's own ⌥↑ / ⌥↓ (macOS paragraphs)
        const all = rows();
        const i = all.findIndex((x) => x.key === state.selected) + (e.key === "ArrowUp" ? -1 : 1);
        const r = all[(i + all.length) % all.length];
        if (r) pickChat(r.host.name, r.session);
        return e.preventDefault();
      }
      const answer = view === "chat" && !composing && pending && !hostDown ? approvalKey(e, editable, !!pending.always) : null;
      if (answer) {
        e.preventDefault();
        if (answer === "askAlways") return askAlways(pending!);
        approve(answer);
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  // Right-click and the hover ⋯ button open the same menu.
  const menuOn = (items: () => MenuItems) => ({
    onMouseDown: (e: React.MouseEvent) => e.button === 2 && e.preventDefault(), // keep focus (the composer) for the menu to return it
    onContextMenu: (e: React.MouseEvent) => (e.preventDefault(), e.stopPropagation(), setCtx({ at: { x: e.clientX, y: e.clientY }, items: items() })),
  });
  const dots = (items: () => MenuItems) => (
    <IconButton icon="more" className="dots reveal" label={t("menu.more")} onClick={(e) => (e.stopPropagation(), setCtx({ at: e.currentTarget.getBoundingClientRect(), items: items() }))} />
  );
  // A host's logins: each LOGINS kind, and on a remote host codex's device code.
  const loginsOf = (h: HostState) => [...LOGINS.map((a) => ({ a, device: false })), ...(h.name === "local" ? [] : [{ a: "codex" as const, device: true }])];
  const hostMenu = (h: HostState): MenuItems => [
    ...(!h.connected && h.error ? [{ label: h.error, glyph: <Icon name="alert" />, disabled: true }, null] : []),
    ...(!h.connected ? [{ label: t("menu.reconnect"), act: () => run(client.reconnectHost(h.name)) }] : []),
    ...(h.outdated && h.connected ? [{ label: `${t(h.outdated === "hostd" ? "side.outdated" : "side.clientOlder")}: ${t(h.outdated === "hostd" ? "side.restartHostd" : "side.restartAnyway")}`,
      act: () => setOverlay({ k: "confirm", text: t(h.outdated === "hostd" ? "confirm.restartHostd" : "confirm.restartNewerHostd", { name: h.name }), act: () => client.call(h.name, "host.shutdown", { force: true }) }) }, null] : []),
    { label: t("menu.addProjectHere"), disabled: !h.connected, act: () => addProject(h.name) },
    { label: t("menu.hostSettings"), act: () => settings("agents", { host: h.name }) },
    ...loginsOf(h).map(({ a, device }) => ({ label: device ? t("menu.loginDevice") : t("menu.login", { agent: loginName(a) }), disabled: !h.connected, act: () => login(h.name, a, device) })),
    ...(h.name === "local" ? [] : [null, { label: t("side.removeHost"), danger: true, act: () => setOverlay({ k: "confirm", text: t("confirm.removeHost", { name: h.name }), act: () => client.removeHost(h.name) }) }]),
  ];
  // The switcher: a row per host (picking one switches), the current host's menu, Add host.
  const hostItems = (): MenuItems => [
    ...state.hosts.map((h) => {
      const { dot, word } = hostSt(h), n = waitingOf(h).length, working = h.sessions.filter((s) => s.status === "working").length;
      return {
        label: h.name, checked: h.name === curHost, title: h.error, act: () => h.name !== curHost && switchHost(h), glyph: <span className={`dot ${dot}`} />,
        note: !h.connected ? [h.downSince ? t("side.quietAt", { at: fmtTime(h.downSince) }) : word, ...(h.error ? [sshReason(h.error)] : [])].join(" · ")
          : <>{[word, ...(working ? [tn("side.working", working)] : [])].join(" · ")}{n > 0 && <> · <span className="badge solid">{n}</span> {tn("side.needYou", n)}</>}</>,
        end: !h.connected && <button className="sm" onClick={() => run(client.reconnectHost(h.name))}>{t("menu.reconnect")}</button>,
      };
    }),
    null,
    ...(curH ? [{ label: t("side.hostActions", { host: curHost }), sub: hostMenu(curH) }] : []),
    { label: t("cmd.addHost"), glyph: <Icon name="plus" />, act: addHost },
  ];
  // One line per other host with chats waiting: a click switches there and opens the first (an asking one first).
  const waitingLine = ({ h, w }: (typeof others)[number], cls: string) => {
    const failed = w.every((x) => x.m === "error");
    return (
      <button key={h.name} className={`ghost ${cls}`} title={t(failed ? "side.failedOnTip" : "side.waitingOnTip", { host: h.name })} onClick={() => pickChat(h.name, w[0]!.s)}>
        <span className="badge solid">{w.length}</span><span className="lnk">{tn(failed ? "side.failedOn" : "side.waitingOn", w.length, { host: h.name })}</span><span className="go"><Icon name="chevronRight" size={12} /></span>
      </button>
    );
  };
  const setTrust = (h: string, p: Project, mode: TrustMode) => call(h, "project.setTrust", { project: p.id, mode });
  const projectMenu = (h: HostState, p: Project): MenuItems => {
    const add = canAddWs(h, p) && h.connected;
    return [
      { label: t("menu.newWs"), disabled: !add, act: () => quickWs(h.name, p) },
      { label: t("menu.newWsDetails"), kbd: kbd("N"), disabled: !add, act: () => createFrom(h.name, p) },
      { label: t("menu.openEditor"), act: () => openEditor(h.name, p.path) },
      { label: t("menu.copyPath"), act: () => copy(`${h.name}:${p.path}`) },
      { label: t("menu.trust"), disabled: !h.connected, sub: (["ask", "trusted", "unsafe"] as const).map((m) => ({
        label: t(`trust.mode.${m}`), checked: p.trustMode === m,
        // trusted applies later edits unseen: confirm it like the TUI does
        act: () => (m === "trusted" ? setOverlay({ k: "confirm", text: t("confirm.trusted", { name: p.name }), label: t("trust.mode.trusted"), act: () => setTrust(h.name, p, m) }) : run(setTrust(h.name, p, m))),
      })) },
      { label: t("menu.projectSettings"), act: () => projectSettings(h.name, p) },
      null,
      { label: t("side.removeProject"), danger: true, act: () => removeProject(h, p) },
    ];
  };
  const removeProject = (h: HostState, p: Project) => {
    const wss = h.workspaces.filter((w) => w.projectId === p.id);
    setOverlay({
      k: "confirm",
      text: wss.length ? tn("confirm.removeProjectWs", wss.length, { name: p.name }) : t("confirm.removeProject", { name: p.name }),
      act: () => call(h.name, "project.remove", { id: p.id, force: true }),
    });
  };
  // A project on several hosts asks which one gets the new workspace (the selected workspace's host, else local, first).
  const addable = (g: Group) => g.on.filter(({ h, p }) => h.connected && canAddWs(h, p));
  const hostPick = (g: Group, go: (h: HostState, p: Project) => void): MenuItems => {
    const on = addable(g), first = on.find((x) => x.h.name === wsRow?.host.name) ?? on.find((x) => x.h.name === "local") ?? on[0];
    return [...on.filter((x) => x === first), ...on.filter((x) => x !== first)].map(({ h, p }) => ({ label: t("side.onHost", { host: h.name }), act: () => go(h, p) }));
  };
  const newWs = (g: Group, details: boolean, at: Anchor) => {
    const go = (h: HostState, p: Project) => (details ? createFrom(h.name, p) : quickWs(h.name, p));
    const on = addable(g);
    if (on.length === 1) go(on[0]!.h, on[0]!.p);
    else if (on.length) setCtx({ at, items: hostPick(g, go) });
  };
  // Not set up there: a clone of the origin (the new project joins this one), else a folder picked on that host.
  const addTo = (g: Group, host: string) => {
    const p = addToHost(call, g, host);
    if (!p) return addProject(host);
    notify(t("side.cloning", { name: g.name, host }));
    run(p.then((x) => ok(t("side.cloned", { name: x.name, host }))));
  };
  const groupMenu = (g: Group): MenuItems => {
    const on = everywhere(state.hosts, g).on, missing = state.hosts.filter((h) => h.connected && !on.some((x) => x.h.name === h.name));
    const add = { label: t("side.addToHost"), disabled: !missing.length, sub: missing.map((h) => ({ label: h.name, act: () => addTo(g, h.name) })) };
    if (g.on.length === 1) {
      const items = projectMenu(g.on[0]!.h, g.on[0]!.p), i = items.indexOf(null);
      return [...items.slice(0, i), add, ...items.slice(i)];
    }
    const none = !addable(g).length;
    return [
      { label: t("menu.newWs"), disabled: none, sub: hostPick(g, (h, p) => quickWs(h.name, p)) },
      { label: t("menu.newWsDetails"), disabled: none, sub: hostPick(g, (h, p) => createFrom(h.name, p)) },
      add,
      // settings and remove per host up here too, not only in the host's submenu
      ...g.on.map(({ h, p }) => ({ label: t("menu.projectSettingsOn", { host: h.name }), act: () => projectSettings(h.name, p) })),
      null,
      ...g.on.map(({ h, p }) => ({ label: h.name, sub: projectMenu(h, p) })),
      null,
      ...g.on.map(({ h, p }) => ({ label: t("side.removeProjectFrom", { host: h.name }), danger: true, act: () => removeProject(h, p) })),
    ];
  };
  // A dirty tree is saved to a checkpoint either way.
  const removeWs = (h: HostState, w: Workspace) => unlessBusy((force) => call(h.name, "workspace.remove", { id: w.id, ...(force && { force }) }),
    t("confirm.removeWsBusy", { name: wsLabel(w) }), t("confirm.removeWsForce"));
  // Groups and pins (sidebar.ts): read at act time, a menu may outlive a change.
  const putWs = (k: string, to: Place) => (setPrefs(place(prefs(), k, to)), flashWs(k));
  const editGroup = (id: string, p: Partial<UserGroup>) => setPrefs({ groups: prefs().groups.map((g) => (g.id === id ? { ...g, ...p } : g)) });
  const newGroup = (k?: string) => {
    const gs = prefs().groups, id = `g${Date.now().toString(36)}`;
    setPrefs({ groups: [...gs, { id, name: t("side.groupName"), color: (gs.length % 6) + 1, members: [] }] });
    if (k) putWs(k, id);
    setRenaming(`g${id}`);
  };
  const shelfItems = (k: string): MenuItems => {
    const at = placeOf(prefs(), k);
    return [
      { label: t(at === "pin" ? "menu.unpin" : "menu.pin"), kbd: kbd("P"), act: () => putWs(k, at === "pin" ? null : "pin") },
      { label: t("menu.addToGroup"), sub: [...prefs().groups.map((g) => ({ label: g.name, checked: g.id === at, glyph: <span className={`tag t-${g.color}`} />, act: () => putWs(k, g.id) })),
        null, { label: t("menu.newGroup"), act: () => newGroup(k) }] },
      ...(at && at !== "pin" ? [{ label: t("menu.removeFromGroup"), act: () => putWs(k, null) }] : []),
    ];
  };
  const userGroupMenu = (g: UserGroup): MenuItems => [
    { label: t("menu.rename"), act: () => setRenaming(`g${g.id}`) },
    { label: t("menu.color"), sub: [1, 2, 3, 4, 5, 6].map((c) => ({ label: `${t("menu.color")} ${c}`, bare: true, checked: g.color === c, glyph: <span className={`tag t-${c}`} />, act: () => editGroup(g.id, { color: c }) })) },
    null,
    { label: t("menu.deleteGroup"), danger: true, act: () => setOverlay({ k: "confirm", text: t("confirm.deleteGroup", { name: g.name }), label: t("menu.deleteGroup"),
      act: async () => setPrefs({ groups: prefs().groups.filter((x) => x.id !== g.id) }) }) },
  ];
  // HTML5 drag and drop: a workspace row or pin onto pinned, a group or a project (back to its own).
  const DND = "application/x-duckdock-ws";
  const dragWs = (k: string) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => (e.dataTransfer.setData(DND, k), (e.dataTransfer.effectAllowed = "move"), setOver("")),
    onDragEnd: () => setOver(null),
  });
  const dropOn = (id: string, to: Place) => ({
    onDragOver: (e: React.DragEvent) => over !== null && (e.preventDefault(), over !== id && setOver(id)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      const k = e.dataTransfer.getData(DND);
      if (k) putWs(k, to);
      setOver(null);
    },
  });
  // Pin and group, archive or restore, move: the row's menu and the crumb's.
  const placeItems = (h: HostState, w: Workspace): MenuItems => {
    const to = state.hosts.filter((x) => x.connected && x.name !== h.name);
    return [
      ...(w.archivedAt ? [] : shelfItems(key(h.name, w.id))),
      ...(w.mode !== "worktree" ? [] : w.archivedAt ? [{ label: t("side.restore"), disabled: !h.connected, act: () => restoreWs(h, w) }]
        : [{ label: t("cmd.archive"), kbd: kbd("A"), disabled: !h.connected, act: () => archiveWs(h, w) }]),
      ...(w.mode === "worktree" && !w.archivedAt && to.length
        ? [{ label: t("move.menu"), disabled: !h.connected, sub: to.map((x) => ({ label: x.name, act: () => setOverlay({ k: "move", host: h.name, ws: w, to: x.name }) })) }] : []),
    ];
  };
  const wsMenu = (h: HostState, w: HostState["workspaces"][number]): MenuItems => {
    const ss = rows().filter((r) => r.host.name === h.name && r.session.workspace.id === w.id);
    const here = key(h.name, w.id) === wsKey;
    return [
      { label: t("cmd.newChat"), kbd: kbd("n"), disabled: !h.connected, act: () => (pickWs(h.name, w.id), setCompose(true)) },
      { label: t("cmd.shell"), kbd: kbd("t"), disabled: !h.connected, act: () => (pickWs(h.name, w.id), dock.add({ host: h.name, id: w.id, dir: w.dir })) },
      { label: t("menu.openEditor"), kbd: kbd("e"), act: () => openEditor(h.name, w.dir) },
      ...(here && scripts.length ? [{ label: t("menu.run"), sub: scriptItems() }] : []),
      { label: t("menu.rename"), disabled: !h.connected, act: () => setRenaming(`w${key(h.name, w.id)}`) },
      { label: t("menu.copyPath"), act: () => copy(w.dir) },
      ...(w.branch ? [{ label: t("menu.copyBranch"), act: () => copy(w.branch!) }] : []),
      { label: t("menu.showChanges"), kbd: kbd("d"), act: () => (pickWs(h.name, w.id), setPanel("changes")) },
      null,
      ...placeItems(h, w),
      null,
      { label: t("side.removeWs"), danger: true, act: () => setOverlay({
        k: "confirm",
        text: (ss.length ? tn("confirm.removeWsChats", ss.length, { name: wsLabel(w) }) : t("confirm.removeWs", { name: wsLabel(w) })) + (w.mode === "worktree" ? t("confirm.removeWsTree", { dir: w.dir }) : ""),
        act: () => removeWs(h, w),
      }) },
    ];
  };
  // A workspace named as its project (the folder workspace) goes by its branch, in mono: no "app / app".
  const byBranch = (p: Project, w: Workspace) => wsLabel(w) === p.name && !!w.branch;
  // A workspace row's hover card (WsPeek): after 400 ms of a mouse over it or keyboard focus on it (not touch); gone on
  // leaving, a press or Esc.
  const peekSoon = (k: string, el: HTMLElement) => (clearTimeout(peekTimer.current), (peekTimer.current = setTimeout(() => setCard({ k, at: el.getBoundingClientRect() }), 400)));
  const unpeek = () => (clearTimeout(peekTimer.current), setCard(null));
  const peekAt = card && state.hosts.flatMap((h) => h.workspaces.map((w) => ({ h, w }))).find((x) => key(x.h.name, x.w.id) === card.k);
  // A workspace's row (a project's or a group's), draggable. Its end: the PR (opens the PR tab; stays on hover), else the
  // diff vs base, which hover covers with the age; on hover the actions.
  const wsLine = ({ h, p, w }: { h: HostState; p: Project; w: Workspace }) => {
    const k = key(h.name, w.id), ss = h.sessions.filter((s) => s.workspace.id === w.id);
    const { mark: m, unread } = marksOf(h.name, ss);
    const allReleased = !!ss.length && ss.every((s) => s.status === "released");
    const pr = prFor(h.name, w), d = w.diff, tk = ticketOf(p.origin, w.branch);
    const label = wsLabel(w), at = wsActive(h, w), rk = `w${k}`;
    const showWsRun = () => (pickWs(h.name, w.id), showRun());
    return (
      <div key={k} className={`row ws${h.connected ? "" : " off"}${m ? ` mk-${m}` : allReleased ? " st-released" : ""}${k === wsKey ? " sel" : ""}${k === flash ? " flash" : ""}`} onClick={() => pickWs(h.name, w.id)}
        {...menuOn(() => wsMenu(h, w))} {...(renaming !== rk && dragWs(k))} tabIndex={0} aria-describedby={card?.k === k ? "ws-peek" : undefined}
        onPointerEnter={(e) => e.pointerType === "mouse" && peekSoon(k, e.currentTarget)} onPointerLeave={unpeek} onPointerDown={unpeek}
        onFocus={(e) => e.target === e.currentTarget && e.currentTarget.matches(":focus-visible") && peekSoon(k, e.currentTarget)} onBlur={unpeek}
        onKeyDown={(e) => e.target === e.currentTarget && (e.key === "Escape" ? unpeek() : e.key === "Enter" && pickWs(h.name, w.id))}>
        <MarkGlyph m={m} n={unread} released={allReleased} />
        {renaming === rk ? <Rename value={label} label={t("rename.ws")} done={() => setRenaming(null)} save={(v) => call(h.name, "workspace.rename", { id: w.id, label: v })} />
          : <span className="name" onDoubleClick={() => h.connected && setRenaming(rk)}>{byBranch(p, w) ? <span className="branch">{w.branch}</span> : <b>{label}</b>}</span>}
        {h.name !== curHost && <span className="remote" title={t("side.onHost", { host: h.name })} aria-label={t("side.onHost", { host: h.name })}><Icon name="server" size={12} /></span>}
        {w.setup?.state === "failed" && (
          <span className="badge err" title={t("side.setupFailedTip", { state: setupText(w.setup) })} {...pressKeys(showWsRun)}
            onClick={(e) => (e.stopPropagation(), showWsRun())}><Icon name="x" size={10} />{t("side.setupFailed")}</span>
        )}
        {w.setup?.state === "running" && <span className="dim small" title={t("side.setupRunningTip")}>{t("side.setupRunning")}</span>}
        {w.running ? <span className="runs small" title={tn("side.scriptsRunning", w.running)} aria-label={tn("side.scriptsRunning", w.running)} {...pressKeys(showWsRun)}
          onClick={(e) => (e.stopPropagation(), showWsRun())}><Icon name="play" size={10} /> {w.running}</span> : null}
        {unread ? <UnreadBadge n={unread} /> : null}
        {tk && <button type="button" className="pr-btn" onClick={(e) => (e.stopPropagation(), pickWs(h.name, w.id), setPanel("ticket"))}><TicketBadge x={tk} /></button>}
        {pr && <button type="button" className="pr-btn" onClick={(e) => (e.stopPropagation(), pickWs(h.name, w.id), setPanel("pr"))}><PrBadge pr={pr} /></button>}
        {/* the hover actions cover this cell from its right edge: nothing left of it moves or hides */}
        <span className="ws-end">
          {!pr && d && (d.added || d.removed) ? <Stat className="ws-diff" add={d.added} del={d.removed} /> : null}
          <span className="ws-acts">
            {at && !pr ? <span className="small age">{ago(Date.now() - at)}</span> : null}
            <IconButton icon="pin" className={placeOf(prefs(), k) === "pin" ? "on" : ""} aria-pressed={placeOf(prefs(), k) === "pin"} label={`${t(placeOf(prefs(), k) === "pin" ? "menu.unpin" : "menu.pin")} (${kbd("P")})`}
              onClick={(e) => (e.stopPropagation(), putWs(k, placeOf(prefs(), k) === "pin" ? null : "pin"))} />
            {w.mode === "worktree" && h.connected && <IconButton icon="archive" label={`${t("cmd.archive")} (${kbd("A")})`} onClick={(e) => (e.stopPropagation(), archiveWs(h, w))} />}
            {dots(() => wsMenu(h, w))}
          </span>
        </span>
      </div>
    );
  };
  const chatMenu = (r: Row): MenuItems => [
    { label: t("cmd.native"), kbd: kbd("o"), act: () => (pickChat(r.host.name, r.session), run(native(r))) },
    { label: t("cmd.shell"), kbd: kbd("t"), act: () => (pickChat(r.host.name, r.session), dock.add({ host: r.host.name, id: r.session.workspace.id, dir: r.session.workspace.dir })) },
    { label: t("cmd.interrupt"), kbd: kbd("."), disabled: r.session.status !== "working", act: () => interrupt(r) },
    { label: t("cmd.handoff"), disabled: busy(r), hint: busy(r) ? t("handoff.busy") : undefined, act: () => continueWith(r) },
    { label: t("menu.rename"), disabled: !r.host.connected, act: () => setRenaming(`c${r.key}`) },
    { label: t("menu.copyId"), act: () => copy(r.session.id) },
    null,
    { label: t("cmd.removeChat"), kbd: kbd("Backspace"), danger: true, act: () => remove(r) },
  ];

  // Palette: everything findable, in group order; recent workspaces first.
  function paletteItems(q: string): (PickItem & { run: () => void })[] {
    const wss = state.hosts.flatMap((h) => h.workspaces.map((w) => ({ h, w, p: h.projects.find((p) => p.id === w.projectId) })));
    const wsItem = (group: string) => ({ h, w, p }: (typeof wss)[number]) => ({
      id: `${group}${key(h.name, w.id)}`, group, label: `${p?.name ?? "?"} › ${wsLabel(w)}`, hint: `${h.name}${w.branch ? ` · ${w.branch}` : ""}`,
      keywords: `${h.name} ${w.name}`, run: () => pickWs(h.name, w.id), glyph: <MarkGlyph m={marksOf(h.name, h.sessions.filter((s) => s.workspace.id === w.id)).mark} />,
    });
    const found = find(q), now = Date.now();
    return [
      ...(q.startsWith("/") || q.startsWith("~") ? [{ id: "addAt", group: t("pal.actions"), label: t("pal.addAt", { path: q, host: curHost }), keywords: "", run: () => addProject(curHost, q) }] : []),
      ...prefs().recent.flatMap((k) => wss.filter((x) => key(x.h.name, x.w.id) === k)).map(wsItem(t("pal.recent"))),
      // find's order: best match, then most recent.
      ...found.flatMap((x) => (x.session ? [{
        id: `c${x.key}`, group: t("pal.chats"), label: hitPath(x), hint: `${x.host.name} · ${x.session.agent} · ${ago(now - x.at)}`,
        glyph: <MarkGlyph m={x.mark} released={x.session.status === "released"} />, cls: `st-${x.session.status}`,
        keywords: `${x.host.name} ${x.ws.name} ${x.ws.branch ?? ""} ${x.session.id} ${x.session.agent}`, run: ((s) => () => pickChat(x.host.name, s))(x.session),
      }] : [])),
      ...found.filter((x) => !x.session && !x.ws.archivedAt).map((x) => ({
        id: `${t("pal.workspaces")}${x.key}`, group: t("pal.workspaces"), label: hitPath(x), hint: `${x.host.name}${x.ws.branch ? ` · ${x.ws.branch}` : ""}${x.at ? ` · ${ago(now - x.at)}` : ""}`,
        glyph: <MarkGlyph m={x.mark} n={x.unread} />, keywords: `${x.host.name} ${x.ws.name}`, run: () => pickWs(x.host.name, x.ws.id),
      })),
      // Open PRs: one in this workspace's stack switches here, one some workspace has opens it, else a new one.
      ...state.hosts.flatMap((h) => (h.connected ? h.projects : []).flatMap((p) => prsOf(h.name, p.id).filter((x) => x.state === "open").map((x) => {
        const w = h.workspaces.find((w) => w.projectId === p.id && !w.archivedAt && prOf([x], w.branch, w.createdAt));
        const sw = !w && wsRow?.host.name === h.name && curStack?.includes(x);
        return {
          id: `pr${h.name}/${p.id}#${x.number}`, group: t("pal.prs"), label: `#${x.number} ${x.title}`,
          hint: `${p.name} · ${x.head} · ${w ? t("pal.prOpen", { name: wsLabel(w) }) : sw ? t("pal.prSwitch") : t("pal.prCreate")}`,
          glyph: <span className={`dot ${x.draft ? "" : "ok"}`} />, keywords: `${h.name} ${p.name} ${x.head} ${x.author} pr`,
          run: () => (w ? pickWs(h.name, w.id) : sw ? run(switchPr(h, wsRow!.ws, x)) : run(createWs(h.name, p, { mode: "worktree", pr: x.number }))),
        };
      }))),
      ...cmds.filter((c) => !c.off && c.id !== "palette").map((c) => ({ id: c.id, group: t("pal.actions"), label: c.label, kbd: kbd(c.key), keywords: c.keywords, run: c.run })),
      ...state.hosts.flatMap((h) => h.projects.flatMap((p) => [
        ...(canAddWs(h, p) && h.connected ? [{ id: `nw${h.name}/${p.id}`, label: t("pal.newWsIn", { name: p.name }), hint: h.name, run: () => quickWs(h.name, p) }] : []),
        { id: `ps${h.name}/${p.id}`, label: t("pal.projectSettings", { name: p.name }), hint: h.name, run: () => projectSettings(h.name, p) },
      ]).map((x) => ({ ...x, group: t("pal.projects"), keywords: h.name }))),
      ...state.hosts.flatMap((h) => [
        ...(h.connected ? [{ id: `ap${h.name}`, label: t("pal.addProjectOn", { host: h.name }), run: () => addProject(h.name) }] : []),
        { id: `hs${h.name}`, label: t("pal.hostSettings", { host: h.name }), run: () => settings("agents", { host: h.name }) },
        ...(h.connected ? loginsOf(h).map(({ a, device }) => ({ id: `${device ? "ld" : "li"}${h.name}${a}`, label: device ? t("pal.loginDevice", { host: h.name }) : t("pal.login", { agent: loginName(a), host: h.name }), run: () => login(h.name, a, device) })) : []),
      ].map((x) => ({ ...x, group: t("pal.hosts") }))),
    ];
  }

  const chatKeys = new Set(chats.map((c) => c.key));
  const wsTabs = tabs.filter((t) => !t.k || chatKeys.has(t.k));
  const activeTab = wsTabs.find((t) => view === `t${t.id}`);
  const noProjects = state.hosts.every((h) => !h.projects.length);
  const connecting = !curH || (!curH.connected && !curH.error && !curH.projects.length); // nothing to list until it answers
  const localSt = noProjects ? peekStatus("local") : null; // first launch: say when no agent is installed
  const behind = overlay?.k === "settings"; // full screen: what it covers takes no focus, keys or clicks
  const noSend = (missing && !bang) || offline || hostDown;
  const sendTip = offline ? t("chat.sendOffline") : hostDown ? t("chat.sendHostDown", { host: wsRow!.host.name }) : noSend ? t("loadout.notInstalled", { agent: sendAgent!, host: wsRow!.host.name }) : undefined;
  const sendWarn = missing && !bang && wsRow && sendAgent && (
    <div className="banner warn agent-missing" role="alert">
      <span className="grow">{t("chat.agentMissing", { agent: sendAgent, host: wsRow.host.name })}</span>
      {installable(sendAgent) && <button onClick={() => install(wsRow.host.name, sendAgent)}>{t("install.button")}</button>}
      <button className="link" onClick={() => settings("agents", { host: wsRow.host.name, agent: sendAgent })}>{t("chat.agentSettings")}</button>
    </div>
  );
  // What both composers share; why: a refused Send's reason under it (a missing agent has the banner above).
  const composer = { warn: sendWarn, slash, att, input, text, setText, send, keys: () => setOverlay({ k: "keys" }), sendOff: noSend, sendTip, why: offline ? sendTip : undefined }; // a down host: the banner over the chat

  return (
    <div className="app">
      <aside className="side" inert={behind} style={{ width: prefs().sideWidth }}>
        <Resizer edge="right" set={(w) => setPrefs({ sideWidth: w })} min={180} max={() => 480} label={t("side.resize")} />
        <div className="side-head" data-tauri-drag-region>
          <MenuButton className="ghost host-sw" title={[curH ? `${curHost} · ${hostSt(curH).word}` : curHost, ...(otherN ? [tn("side.otherWaiting", otherN)] : [])].join("\n")} items={hostItems}>
            {curH && <span className={`dot ${hostSt(curH).dot}`} />}<span className="name">{curHost}</span>
            {otherN > 0 && <span className="badge solid">{otherN}</span>}<Icon name="chevronDown" size={12} />
          </MenuButton>
          <span className="grow" />
          <IconButton icon="settings" label={`${t("cmd.settings")} (${kbd(",")})`} onClick={() => settings()} />
        </div>
        {/* typing or a click opens the palette with that text; + adds a workspace to the open project, else a project */}
        <div className="side-cmd">
          <label className="cmd-field">
            <span className="prompt">›</span>
            <input value="" placeholder={t("side.search")} aria-label={t("cmd.palette")} onChange={(e) => setOverlay({ k: "palette", q: e.target.value })}
              onMouseDown={(e) => (e.preventDefault(), setOverlay({ k: "palette", q: "" }))} />
            <kbd>{kbd("k")}</kbd>
          </label>
          {here && here.h.name === curHost
            ? <IconButton icon="plus" label={t("side.newWsTip")} disabled={!here.h.connected || !canAddWs(here.h, here.p)}
                onClick={(e) => (e.altKey ? createFrom : quickWs)(here.h.name, here.p)} />
            : <IconButton icon="plus" label={`${t("side.addProjectTip")} (${kbd("O")})`} onClick={() => addProject()} />}
        </div>
        <div className={`side-list${over !== null ? " dragging" : ""}`} onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && over && setOver("")}>
          {needs.length + others.length > 0 && (
            <div className="needs">
              <div className="needs-head">{t("side.needsYou")}{needs.length > 0 && <span className="dim">{needs.length}</span>}</div>
              {listed.shown.map(({ h, p, w, s, m }) => {
                const ask = m === "input" && pendingApproval(key(h.name, s.id));
                return (
                  <div key={key(h.name, s.id)} className={`row need mk-${m}`} onClick={() => pickChat(h.name, s)} {...pressKeys(() => pickChat(h.name, s))} title={`${h.name} · ${s.title || s.id}`}>
                    {m === "input" ? <span className="glyph" /> : <MarkGlyph m={m} />}
                    <span className="name"><span>{p.name} / {byBranch(p, w) ? <b className="mono">{w.branch}</b> : <b>{wsLabel(w)}</b>}</span><span className="why">{ask ? `${ask.tool} ${summary(ask.input)}` : t(`mark.${m}`)}</span></span>
                    <span className="small age">{ago(Date.now() - lastActive(h.name, s))}</span>
                  </div>
                );
              })}
              {listed.more > 0 && <button className="ghost need-other" onClick={() => setAllUnread(true)}><span className="lnk">{tn("side.moreUnread", listed.more)}</span></button>}
              {others.map((x) => waitingLine(x, "need-other"))}
            </div>
          )}
          {connecting && (
            <div className="connecting" role="status" aria-busy="true">
              <div className="row dim"><span className="glyph"><span className="spin" /></span><span className="name">{t("side.connectingTo", { host: curHost })}</span></div>
              {[70, 50, 60].map((w) => <div key={w} className="row skel" aria-hidden="true"><span className="glyph" /><span className="skel-bar" style={{ width: `${w}%` }} /></div>)}
            </div>
          )}
          {(pinned.length > 0 || over !== null) && (
            <div className={`pinned${over === "pin" ? " over" : ""}`} {...dropOn("pin", "pin")}>
              <div className="sec-h">{t("side.pinned")}</div>
              <div className="pins">
                {pinned.map(({ h, p, w }) => {
                  const k = key(h.name, w.id), m = marksOf(h.name, h.sessions.filter((s) => s.workspace.id === w.id)).mark;
                  if (renaming === `w${k}`) return <Rename key={k} value={wsLabel(w)} label={t("rename.ws")} done={() => setRenaming(null)} save={(v) => call(h.name, "workspace.rename", { id: w.id, label: v })} />;
                  return (
                    <button key={k} type="button" className={`chip${k === wsKey ? " on" : ""}${k === flash ? " flash" : ""}`} title={`${wsLabel(w)}${w.branch ? ` · ${w.branch}` : ""}`}
                      onClick={() => pickWs(h.name, w.id)} {...menuOn(() => wsMenu(h, w))} {...dragWs(k)}>
                      <Icon name="pin" size={12} />{(m === "input" || m === "error") && <MarkGlyph m={m} />}<span className={`name${byBranch(p, w) ? " mono" : ""}`}>{byBranch(p, w) ? w.branch : wsLabel(w)}</span>
                    </button>
                  );
                })}
                {!pinned.length && <div className="dropzone">{t("side.dropPin")}</div>}
              </div>
            </div>
          )}
          {ugs.length > 0 && <div className="sec-h">{t("side.groups")}</div>}
          {ugs.map((g) => {
            const { here, elsewhere } = membersOn(g, curHost, isLive), mine = here.flatMap(wsAt), gid = `g${g.id}`;
            return (
              <div key={g.id} className={`ugroup${over === gid ? " over" : ""}`} {...dropOn(gid, g.id)}>
                {/* the name's clicks are its double-click rename's: only the rest of the row collapses */}
                <div className="proj-name grp-h" role="button" tabIndex={0} aria-expanded={!g.collapsed} {...menuOn(() => userGroupMenu(g))} onClick={() => editGroup(g.id, { collapsed: !g.collapsed })}
                  onKeyDown={(e) => e.target === e.currentTarget && (e.key === "Enter" || e.key === " ") && (e.preventDefault(), editGroup(g.id, { collapsed: !g.collapsed }))}>
                  <span className={`tag t-${g.color}`} />
                  {renaming === gid ? <Rename value={g.name} label={t("rename.group")} done={() => setRenaming(null)} save={async (v) => editGroup(g.id, { name: v })} />
                    : <span className="name" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => (e.stopPropagation(), setRenaming(gid))}>{g.name}</span>}
                  <Chev />
                  <span className="count">{mine.length}</span>
                  {dots(() => userGroupMenu(g))}
                </div>
                {!g.collapsed && mine.map(wsLine)}
                {!g.collapsed && !mine.length && (elsewhere ? <div className="grp-elsewhere">{tn("side.otherHosts", elsewhere)}</div> : <div className="dropzone">{t("side.dropHere")}</div>)}
              </div>
            );
          })}
          <button type="button" className="ghost sm new-group" onClick={() => newGroup()}><Icon name="plus" size={12} /> {t("side.groupName")}</button>
          <div className="sec-h">{t("side.projects")}<IconButton icon="plus" className="reveal" label={`${t("side.addProjectTip")} (${kbd("O")})`} onClick={() => addProject()} /></div>
          {side.map((g) => {
            const all = groupWss(g), live = projWss(g), archived = all.filter((x) => x.w.archivedAt), pid = `p${g.key}`;
            const { h: h0, p: p0 } = g.on[0]!;
            return (
              <div key={g.key} className={`project${g.on.some((x) => x.h.connected) ? "" : " off"}${over === pid ? " over" : ""}`} {...dropOn(pid, null)}>
                <div className={`proj-name${g.on.some(({ h, p }) => key(h.name, p.id) === projSel) ? " sel" : ""}`} title={g.on.map(({ h, p }) => `${h.name}:${p.path}`).join("\n")}
                  {...menuOn(() => groupMenu(g))} onClick={() => !all.length && pickProject(h0.name, p0.id)} {...(!all.length && pressKeys(() => pickProject(h0.name, p0.id)))}>
                  <TrustDot p={p0} open={() => projectSettings(h0.name, p0)} />
                  <span className="name">{g.name}</span>
                  {!all.some((x) => !x.w.archivedAt) && <Marks on={g.on.map(({ h, p }) => ({ h, ss: h.sessions.filter((s) => s.workspace.projectId === p.id) }))} />}
                  {addable(g).length > 0 && (
                    <IconButton icon="plus" className="add-ws reveal" label={t("side.newWsTip")} onClick={(e) => (e.stopPropagation(), newWs(g, e.altKey, e.currentTarget.getBoundingClientRect()))} />
                  )}
                  {dots(() => groupMenu(g))}
                </div>
                {live.map(wsLine)}
                {archived.length > 0 && (
                  <details className="archived">
                    <summary className="row ws">{t("side.archived", { n: archived.length })}</summary>
                    {archived.map(({ h, w }) => (
                      <div key={key(h.name, w.id)} className={`row ws${key(h.name, w.id) === wsKey ? " sel" : ""}`} onClick={() => pickWs(h.name, w.id)} {...pressKeys(() => pickWs(h.name, w.id))}
                        {...menuOn(() => wsMenu(h, w))} title={`${h.name} · ${w.branch} · ${w.dir}`}>
                        <StatusDot />
                        <span className="name">{wsLabel(w)}{w.movedTo && <span className="dim small"> {t("move.movedTo", { host: w.movedTo.host })}</span>}</span>
                        <span className="ws-end">
                          <span className="ws-acts">
                            {h.connected && <IconButton icon="undo" label={t("side.restore")} onClick={(e) => (e.stopPropagation(), restoreWs(h, w))} />}
                            {dots(() => wsMenu(h, w))}
                          </span>
                        </span>
                      </div>
                    ))}
                  </details>
                )}
              </div>
            );
          })}
        </div>
      </aside>

      <main className="main" inert={behind}>
        <div className="bar" data-tauri-drag-region>
          {wsRow && !(activeTab && !activeTab.k) && ( // a host's tab (login, install) is no workspace's
            <MenuButton className="crumb ghost sm" title={`${wsRow.host.name} · ${wsRow.ws.dir}`} items={() => [
              { label: wsRow.host.name, hint: cur && !composing ? `${cur.session.agent} · ${cur.session.permission}` : undefined, title: t("menu.hostSettings"), act: () => settings("agents", { host: wsRow.host.name }) },
              { label: tilde(wsRow.host.name, wsRow.ws.dir), title: t("bar.copyPathTip", { path: wsRow.ws.dir }), act: () => copy(wsRow.ws.dir) },
              ...(wsRow.ws.port !== undefined ? [{ label: `:${wsRow.ws.port}`, title: t("bar.portTip", { port: wsRow.ws.port }), act: () => links.open(`http://localhost:${wsRow.ws.port}`, wsRow.host.name) }] : []),
              ...(scripts.length ? [null, { label: t("bar.scripts"), sub: [...scriptItems(), null, { label: t("bar.stopAll"), disabled: !scripts.some((s) => s.running), act: stopAll }] }] : []),
              null,
              ...(cur && !composing ? [{ label: t(remoteBusy.has(cur.key) ? "remote.switching" : "remote.title"), checked: !!cur.session.remote, disabled: remoteBusy.has(cur.key), title: t(cur.session.remote ? "remote.offTip" : "remote.onTip"), act: cmd("remote").run },
                ...(cur.session.remote ? [{ label: cur.session.remote.replace(/^https:\/\//, ""), title: t("remote.linkTip"), act: () => links.open(cur.session.remote!, cur.host.name) }] : [])] : []),
              { label: cmd("width").label, title: t("bar.widthTip", { width: t(`bar.width.${prefs().chatWidth}`) }), act: cmd("width").run },
              null,
              { label: t("bar.openIn", { editor: EDITORS[prefs().editor]() }), title: t("bar.openEditorTip"), kbd: kbd("e"), act: cmd("editor").run },
              { label: t("bar.editorTip"), sub: editorItems(wsRow.host.name, wsRow.ws.dir) },
              null,
              ...placeItems(wsRow.host, wsRow.ws),
            ]}>
              {project && <TrustDot p={project} open={() => projectSettings(wsRow.host.name, project)} />}
              <span className="tt">{wsLabel(wsRow.ws) === project?.name ? project.name : `${project?.name ?? "?"} / ${wsLabel(wsRow.ws)}`}</span>
              {wsRow.ws.branch && wsRow.ws.branch !== wsLabel(wsRow.ws) && <span className="tt dim">{wsRow.ws.branch}</span>}
              <Icon name="chevronDown" size={12} />
            </MenuButton>
          )}
          <div className="tabrow">
          <Tabs>
            {chats.map((c) => {
              const m = chatMark(c.host.name, c.session);
              const title = c.session.title.replace(/\s+/g, " ").trim() || c.session.id; // one line, also for titles made before hostd kept only the first
              if (renaming === `c${c.key}`) return <Rename key={c.key} value={c.session.title} label={t("rename.chat")} done={() => setRenaming(null)} save={(v) => call(c.host.name, "session.rename", { session: c.session.id, title: v })} />;
              const on = view === "chat" && !composing && c === cur;
              return (
                // a mark's glyph only when there is one (an idle tab keeps no slot); working is the underline's sweep instead.
                // close: remove() asks first; Delete on the tab does the same
                <Tab key={c.key} on={on} close={c.host.connected ? () => remove(c) : undefined} closeLabel={t("cmd.removeChat")} onDoubleClick={() => c.host.connected && setRenaming(`c${c.key}`)}
                  className={`chat-tab st-${c.session.status}${m ? ` mk-${m}` : ""}${dragChat?.to === c.key && dragChat.k !== c.key ? (dragChat.after ? " drop-r" : " drop-l") : ""}`}
                  title={`${title}\n${c.session.agent} · ${t(`status.${c.session.status}`)} ·${ago(Date.now() - lastActive(c.host.name, c.session))}\n${t("rename.tip")}`}
                  draggable onDragStart={(e) => ((e.dataTransfer.effectAllowed = "move"), e.dataTransfer.setData("text/x-dd-chat", c.key), setDragChat({ k: c.key }))}
                  onDragOver={(e) => {
                    if (!dragChat) return;
                    e.preventDefault();
                    const r = e.currentTarget.getBoundingClientRect(), after = e.clientX > r.left + r.width / 2;
                    if (dragChat.to !== c.key || dragChat.after !== after) setDragChat({ ...dragChat, to: c.key, after });
                  }}
                  onDrop={(e) => (e.preventDefault(), dropChat())} onDragEnd={() => setDragChat(null)}
                  onClick={() => pickChat(c.host.name, c.session)} {...menuOn(() => chatMenu(c))}
                  onKeyDown={(e) => c.host.connected && (e.key === "Delete" || e.key === "Backspace") && (e.preventDefault(), remove(c))}>
                  {m && m !== "working" && <MarkGlyph m={m} />}<span className="tt">{title}</span>
                </Tab>
              );
            })}
            {wsTabs.map((x) => <Tab key={x.id} on={view === `t${x.id}`} onClick={() => setView(`t${x.id}`)} close={() => closeTab(x.id)}>{t(...x.title)}</Tab>)}
          </Tabs>
          <button className={`new-chat${composing && view === "chat" ? " on" : ""}`} disabled={!wsRow} aria-label={t("cmd.newChat")} title={`${t("cmd.newChat")} (${kbd("n")})`} onClick={newChat}><Icon name="plus" /></button>
          </div>
          <div className="acts">
            {waiting.length > 0 && (
              <button className="waiting sm" title={`${t("keys.nextApproval")} (${MOD}${ALT}↓)`} onClick={nextWaiting}>
                <MarkGlyph m="input" />{tn("ap.waitingShort", waiting.length)}
              </button>
            )}
            {/* the right column (panel over dock) as one: shown if either is; ⌘D and ⌘J still toggle each */}
            <IconButton icon="panelRight" className={rightOpen ? "on" : ""} aria-pressed={rightOpen} disabled={!wsRow} label={t("bar.side")}
              onClick={() => narrow ? (setUnfold(!rightOpen), !rightOpen && !panel && !prefs().dockOpen && setPanel("changes"))
                : (setPanel(rightOpen ? null : "changes"), setPrefs({ dockOpen: !rightOpen }))} />
            <MenuButton className="sm" label={t("menu.more")} items={() => [
              ...(["shell", "native", "interrupt", "handoff", "import", "notices"] as const).map((id) => ({ label: cmd(id).label, kbd: kbd(cmd(id).key), disabled: cmd(id).off, act: cmd(id).run,
                ...(id === "handoff" && cur && busy(cur) && { hint: t("handoff.busy") }) })),
              null,
              { label: cmd("remove").label, kbd: kbd("Backspace"), danger: true, disabled: cmd("remove").off, act: () => remove() },
            ]}><Icon name="more" /></MenuButton>
          </div>
        </div>
        {!client.connected() && <div className="banner warn flat">{t("bar.disconnected")}</div>}
        {client.connected() && hostDown && (
          <div className="banner warn flat" role="status"><span className="grow">{t("chat.hostDown", { host: wsRow!.host.name })}</span><button className="sm" onClick={() => run(client.reconnectHost(wsRow!.host.name))}>{t("menu.reconnect")}</button></div>
        )}
        {wsRow?.ws.archivedAt && (
          <div className="banner warn flat">{wsRow.ws.movedTo ? t("move.archivedNote", { host: wsRow.ws.movedTo.host }) : t("side.archivedNote")} <button className="link" disabled={!wsRow.host.connected} onClick={() => restoreWs(wsRow.host, wsRow.ws)}>{t("side.restore")}</button></div>
        )}
        {view === "chat" && (composing ? (
          <div className="compose">
            <div className="empty-chat">
              <span className="logo" role="img" aria-label="duckdock" />
              <p>{t("chat.listening")}</p>
            </div>
            <Composer {...composer} rows={4} placeholder={t("chat.whatToDo", { name: wsLabel(wsRow!.ws) })}
              // the first chat ever: say once what the default means and where it changes
              note={!prefs().bypassNoted && (perm || defPerm) === "bypass" && <div className="small bypass-note">{t("chat.bypassFirst")}</div>}
              chips={<>
                <PermChip value={perm} set={setPerm} def={defPerm} prefix={t("common.permission")} />
                <span className="dim small hint">{t(cur ? "chat.composeHintBack" : "chat.composeHint")}</span>
              </>}
              model={<>
                <ModelMenu call={call} host={wsRow!.host.name} project={project?.id} value={pickSel} set={setSel} editLoadout={() => settings("models")} openAgent={(a) => settings("agents", { host: wsRow!.host.name, agent: a })} />
                <ContextChip client={client} host={wsRow!.host.name} agent={pickSel.agent} open={overlay?.k === "usage"} setOpen={(o) => setOverlay(o ? { k: "usage" } : null)} keyHint={kbd("u")!}
                  details={() => settings("agents", { host: wsRow!.host.name, agent: pickSel.agent })} />
              </>} />
          </div>
        ) : cur ? (
          <>
            <HostDown.Provider value={hostDown}><LinkHost.Provider value={cur.host.name}><OpenEvent.Provider value={(seq) => void run(openEvent(seq))}><Chat key={cur.key} k={cur.key} events={events} agent={cur.session.agent} status={cur.session.status} ws={wsLabel(wsRow!.ws)} dir={tilde(cur.host.name, cur.session.workspace.dir)} approve={answer} changes={() => setPanel("changes")}
              link={chatLink} from={cur.session.handoffFrom} fork={forkAt(cur)} image={(id) => call(cur.host.name, "session.image", { session: cur.session.id, id })} strip={pending?.id} hidden={!!overlay && overlay.k !== "usage"} /></OpenEvent.Provider></LinkHost.Provider>
            {pending && <ApprovalStrip key={pending.id} ask={pending} approve={answer} waiting={waiting.length ? { n: waiting.length, jump: nextWaiting } : undefined} />}</HostDown.Provider>
            <Composer {...composer} rows={3} placeholder={pending ? t("chat.approvalPlaceholder") : t("chat.placeholder")}
              strip={<RunningStrip client={client} host={cur.host.name} session={cur.session} events={events} scripts={scripts.filter((x) => x.running)} showRun={showRun} />}
              onKey={(e) => {
                if (e.key === "Escape" && pending) return (e.currentTarget.blur(), true); // y / n / a answer from outside the text
                histKey(e);
              }}
              chips={<>
                {bang && <span className="dim small hint">{t("shell.mode")}</span>}
                {prefs().showCost && cost !== undefined && <span className="chat-cost dim small mono" title={t("chat.costTip")}>{t("chat.cost", { usd: usd(cost) })}</span>}
              </>}
              model={<>
                <ModelMenu call={call} host={cur.host.name} project={project?.id} fixed={cur.session.agent} value={chatSel(cur)} set={(m) => switchModel(cur, m)}
                  busy={busy(cur) ? t("handoff.busy") : undefined} handoff={handoffReq?.k === cur.key ? handoffReq.n : undefined}
                  editLoadout={() => settings("models")} openAgent={(a) => settings("agents", { host: cur.host.name, agent: a })} note={noted === cur.key ? t("models.nextTurn") : undefined} />
                <ContextChip client={client} host={cur.host.name} agent={cur.session.agent} session={cur.session} open={overlay?.k === "usage"} setOpen={(o) => setOverlay(o ? { k: "usage" } : null)} keyHint={kbd("u")!}
                  compact={busy(cur) ? undefined : () => run(call(cur.host.name, "session.compact", { session: cur.session.id }))}
                  details={() => settings("agents", { host: cur.host.name, agent: cur.session.agent })} />
              </>}
              stop={(cur.session.status === "working" || shellOn) && !text.trim() && !att.atts.length
                && <button className="danger sm" title={`${t("cmd.interrupt")} (${kbd(".")})`} onClick={() => interrupt()}>{t("chat.stop")}<Icon name="stop" size={10} /></button>} />
          </>
        ) : (
          <div className="empty">
            {bare ? (
              <>
                <p><b>{bare.p.name}</b> <span className="dim">{bare.h.name}:{bare.p.path}</span></p>
                <p className="dim">{t("empty.noWs")}</p>
                <div className="actions">
                  <button className="primary" disabled={!bare.h.connected || !canAddWs(bare.h, bare.p)} onClick={() => quickWs(bare.h.name, bare.p)}><Icon name="plus" size={12} /> {t("empty.newWs")}</button>
                  <button disabled={!bare.h.connected || !canAddWs(bare.h, bare.p)} onClick={() => createFrom(bare.h.name, bare.p)}>{t("menu.newWsDetails")} <kbd>{kbd("N")}</kbd></button>
                </div>
              </>
            ) : connecting ? <p className="dim">{t("side.connectingTo", { host: curHost })}</p> : noProjects ? <p>{t("empty.noProjects")}</p> : <p className="dim">{t("chat.pick")}</p>}
            {!bare && <div className="actions">
              <button className="primary" autoFocus={noProjects} onClick={() => addProject("local")}>{t("empty.addLocal")} <kbd>{kbd("O")}</kbd></button>
              <button onClick={addHost}>{t("cmd.addHost")}</button>
            </div>}
            {noProjects && localSt && !AGENTS.some((a) => localSt.tools[a]) && (
              <p className="dim agents-none">{t("empty.noAgents")} <button className="link" onClick={() => settings("agents", { host: "local" })}>{t("chat.agentSettings")}</button></p>
            )}
            <p className="dim">{t("empty.paletteHint")}</p>
          </div>
        ))}
        <div className="terms" style={{ display: activeTab ? "flex" : "none" }}>
          {tabs.map((x) => (
            <Term key={x.id} client={client} host={x.host} argv={x.argv} relay={x.relay} active={x === activeTab} focusLine={x.title[0] === "tab.login"}
              onExit={(code) => (patchTab(x.id, { note: x.note ?? ["tab.exited", { code }] }), x.onExit?.(code))} />
          ))}
          {activeTab?.note && (
            <div className="banner warn flat">
              <span className="grow">{t(...activeTab.note)}</span>
              {activeTab.retry && <button onClick={activeTab.retry}>{t("tab.retry")}</button>}
            </div>
          )}
        </div>
      </main>

      <Side client={client} d={dock} host={wsRow?.host.name} ws={wsRow?.ws} tick={tick} inert={behind} folded={folded} acts={defScript && (
        <button className="x" title={`${t("bar.runTip", { name: scriptTitle(defScript), command: defScript.command })} (${kbd("r")})`} aria-label={cmd("run").label} onClick={cmd("run").run}>
          {defScript.running ? <span className="ok"><Icon name="stop" size={12} /></span> : <Icon name="play" size={12} />}
        </button>
      )} panel={panel && wsRow && (
        <Panel client={client} host={wsRow.host.name} ws={wsRow.ws} chat={cur && { id: cur.session.id, k: cur.key }} tick={tick}
          tab={panel} setTab={setPanel} editor={(file) => openEditor(wsRow.host.name, wsRow.ws.dir, file)}
          confirm={(text, label, act) => setOverlay({ k: "confirm", text, label, act })}
          refresh={() => (setTick((n) => n + 1), project?.git && loadPrs(client, wsRow.host.name, project.id, true))}
          pr={{
            list: project && state.prs.get(key(wsRow.host.name, project.id)), others: wsRow.host.workspaces.filter((w) => w.projectId === wsRow.ws.projectId),
            switchTo: (x) => run(switchPr(wsRow.host, wsRow.ws, x)), jump: (w) => pickWs(wsRow.host.name, w.id), archive: () => archiveWs(wsRow.host, wsRow.ws),
          }}
          ticket={curTicket && tl && !tl.unset ? { key: curTicket, view: () => client.tickets.view(curTicket, project?.origin ?? undefined) } : undefined} />
      )} />

      <footer className="statusbar" inert={behind}>
        {curH && <span className="sbtn" title={curH.error}><span className={`dot ${hostSt(curH).dot}`} /><span className="mono">{curHost}</span><span className="dim">{hostSt(curH).word}</span></span>}
        {others.map((x) => waitingLine(x, "sbtn attn"))}
        {wsRow && (() => {
          const su = wsRow.ws.setup;
          return (
            <>
              {defScript && (
                <button className={`ghost sbtn${defScript.running ? "" : " dim"}`} onClick={showRun}>
                  {defScript.running && <span className="dot ok" />}{scriptTitle(defScript)}{defScript.running ? (wsRow.ws.port !== undefined ? ` · :${wsRow.ws.port}` : "") : ` · ${t("sbar.idle")}`}
                </button>
              )}
              {su && <button className={`ghost sbtn ${su.state === "failed" ? "err" : "dim"}`} onClick={showRun}>{t("dock.setup")} · {setupText(su)}</button>}
            </>
          );
        })()}
        <span className="grow" />
        <span className="hints dim" aria-label={t("cmd.keys")}>
          <span><kbd>{kbd("k")}</kbd>{t("sbar.commands")}</span><span><kbd>{kbd("j")}</kbd>{t("bar.dock")}</span><span><kbd>{kbd("d")}</kbd>{t("bar.panel")}</span>
        </span>
      </footer>
      {ctx && <Menu anchor={ctx.at} items={ctx.items} close={() => setCtx(null)} />}
      {card && peekAt && <WsPeek h={peekAt.h} w={peekAt.w} pr={prFor(peekAt.h.name, peekAt.w)} at={card.at} close={unpeek} />}
      {overlay?.k === "palette" && (
        <Dialog className="palette" onClose={() => setOverlay(null)}>
          <PickList items={paletteItems(overlay.q)} q={overlay.q} setQ={(q) => setOverlay({ k: "palette", q })} placeholder={t("pal.placeholder")} empty={t("pal.empty")}
            onPick={(x) => (setOverlay(null), x.run())} />
        </Dialog>
      )}
      {overlay?.k === "keys" && (
        <Dialog className="keymap" onClose={() => setOverlay(null)}>
            <h3>{t("keys.title")}<IconButton icon="x" label={`${t("settings.close")} (esc)`} onClick={() => setOverlay(null)} /></h3>
            <dl>
              {cmds.filter((c) => c.key).map((c) => <Fragment key={c.id}><dt><kbd>{kbd(c.key)}</kbd></dt><dd>{c.label}</dd></Fragment>)}
              {([[`${MOD}1…9`, "keys.ws"], ["F2", "cmd.renameWs"], [`${SLOT_KEY}1…5`, "keys.slot"], [`${ALT}↑ ${ALT}↓`, "keys.switch"], [`${MOD}${ALT}↓`, "keys.nextApproval"], ["y n a", "keys.approve"], ["esc", "keys.back"], [`${MOD}F`, "keys.settingsSearch"], [`${MOD}S`, "keys.settingsSave"]] as const).map(([k, m]) => (
                <Fragment key={k}><dt><kbd>{k}</kbd></dt><dd>{t(m)}</dd></Fragment>
              ))}
            </dl>
            <p className="dim small">{t(MAC ? "keys.noteMac" : "keys.note")}</p>
        </Dialog>
      )}
      {overlay?.k === "notices" && (
        <Dialog className="notices" onClose={() => setOverlay(null)}>
          <h3>{t("cmd.notices")}</h3>
          {!notices().length ? <p className="dim">{t("notices.empty")}</p> : (
            <ul className="notice-log">
              {notices().toReversed().map((x) => (
                <li key={x.id} className={x.level}>
                  <span className="dim small mono">{new Date(x.ts).toLocaleTimeString()}</span> {x.text}{x.count > 1 && <span className="badge">×{x.count}</span>}
                </li>
              ))}
            </ul>
          )}
        </Dialog>
      )}
      {overlay?.k === "settings" && (
        <Settings client={client} tickets={client.tickets} init={overlay} close={() => setOverlay(null)} login={login} install={install} addHost={addHost} reconnect={(h) => run(client.reconnectHost(h))}
          openFile={(host, path) => openEditor(host, ...split(path))} fileItems={(host, path) => editorItems(host, ...split(path))} />
      )}
      {overlay?.k === "confirm" && <ConfirmDialog text={overlay.text} label={overlay.label} act={() => run(overlay.act())} close={() => setOverlay(null)} />}
      {overlay?.k === "project" && (
        <AddProject call={call} host={overlay.host} q={overlay.q} set={(host, q) => setOverlay({ k: "project", host, q })} add={addProjectAt} close={() => setOverlay(null)} />
      )}
      {overlay?.k === "workspace" && (
        <NewWorkspace client={client} host={overlay.host} p={overlay.project} close={() => setOverlay(null)} create={(v) => createWs(overlay.host, overlay.project, v)}
          jump={(w) => pickWs(overlay.host, w.id)} filled={(w, x) => void fillTicket(overlay.host, overlay.project, w, x)} />
      )}
      {overlay?.k === "handoff" && (
        <HandoffModal call={call} r={overlay.r} slot={overlay.slot} close={() => setOverlay(null)} done={(s) => pickChat(overlay.r.host.name, s)}
          def={defaultPerm(hostSettings, overlay.slot.agent, project?.trustMode === "unsafe")} />
      )}
      {overlay?.k === "move" && (
        <MoveModal client={client} host={overlay.host} w={overlay.ws} to={overlay.to} close={() => setOverlay(null)}
          done={(to, w, warn) => (setPrefs(rekey(prefs(), key(overlay.host, overlay.ws.id), key(to, w.id))), setOverlay(null), ok([t("move.done", { name: wsLabel(overlay.ws), host: to }), ...warn].join(" · ")), pickWs(to, w.id))} />
      )}
      {overlay?.k === "import" && (
        <ImportModal call={call} hosts={hostNames} host={curHost} close={() => setOverlay(null)} done={(h, s) => pickChat(h, s)} />
      )}
      {overlay?.k === "host" && (
        <Dialog>
          <form onSubmit={(e) => {
            e.preventDefault();
            const o = { ...overlay, busy: true, log: "", err: undefined };
            setOverlay(o);
            const log = (s: string) => setOverlay((x) => (x?.k === "host" ? { ...x, log: x.log + s + (s.endsWith("\n") ? "" : "\n") } : x));
            client.addHost(o.alias.trim(), log).then(
              () => setOverlay(null),
              (err) => setOverlay((x) => (x?.k === "host" ? { ...x, busy: false, err: String(err?.message ?? err) } : x)),
            );
          }}>
            <label>{t("modal.sshAlias")} <input autoFocus list="ssh-aliases" value={overlay.alias} disabled={overlay.busy} onChange={(e) => setOverlay({ ...overlay, alias: e.target.value })} /></label>
            <datalist id="ssh-aliases">{aliases.map((a) => <option key={a} value={a} />)}</datalist>
            {overlay.err && <div className="banner warn host-err">{t("modal.addHostFailed", { host: overlay.alias.trim(), why: sshReason(overlay.err) })}<br />{t("modal.addHostHint")}</div>}
            {(overlay.log || overlay.err) && (
              <details open={overlay.busy}><summary className="dim small"><Chev />{t("modal.details")}</summary><pre className="log">{overlay.log}{overlay.err && <span className="err">{overlay.err}</span>}</pre></details>
            )}
            <div className="actions">
              <button type="button" disabled={overlay.busy} onClick={() => setOverlay(null)}>{t("common.cancel")}</button>
              <button type="submit" className="primary" disabled={overlay.busy || !overlay.alias.trim()}>{overlay.busy ? t("modal.deploying") : t("cmd.addHost")}</button>
            </div>
          </form>
        </Dialog>
      )}
      {asks[0] && (() => {
        const a = asks[0];
        return <OpenAsk key={`${a.pty}:${a.url}`} {...a} close={() => setAsks((x) => x.slice(1))}
          go={(how) => how === "copy" ? copy(a.url) : how === "host" ? run(client.openUrl(a.url, { host: a.host, pty: a.pty })) : sysOpen(client, a.url)} />;
      })()}
      <div className="toasts" role="status" aria-live="polite">
        {shownNotices(notices()).map((x) => (
          <div key={x.id} className={`toast ${x.level}`} role={x.level === "error" ? "alert" : undefined}>
            <Icon name={x.level === "error" ? "alert" : x.level === "ok" ? "check" : "info"} />
            <span className="grow">{x.text}{x.count > 1 && <span className="badge">×{x.count}</span>}</span>
            <IconButton icon="x" className="rm" label={t("toast.dismiss")} onClick={() => dismiss(x.id)} />
          </div>
        ))}
      </div>
    </div>
  );
}

const NARROW = 1024;
const onResize = (f: () => void) => (addEventListener("resize", f), () => removeEventListener("resize", f));

// deploy's errors lead with the ssh argv ("ssh -o … box uname -sm: ssh: Could not resolve …"): the reason only.
const sshReason = (e: string) => (/^ssh /.test(e) && e.includes(": ") ? e.slice(e.indexOf(": ") + 2) : e).replace(/^ssh: /, "");

const SEEN_KEY = "duckdock.seen"; // store.ts SeenStore
const root = createRoot(document.getElementById("root")!);
endpoint().then(
  ({ port, token }) => {
    const client = createWsClient(`ws://127.0.0.1:${port}/?token=${token}`);
    client.ready.catch(() => client.reconnect()); // serve not up yet: keep retrying
    connect(client, {
      load: () => { try { return JSON.parse(localStorage.getItem(SEEN_KEY)!) ?? undefined; } catch {} },
      save: (seen) => { try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch {} },
    });
    addEventListener("pagehide", flushSeen); // also fires on close and reload
    // Hidden, the window keeps its events (approval notifications; tauri.conf.json throttles, never suspends) but no
    // spinner or pulse runs.
    const hidden = () => document.documentElement.toggleAttribute("data-hidden", document.hidden);
    document.addEventListener("visibilitychange", hidden);
    syncLoadout(client);
    root.render(<App client={client} />);
  },
  (e) => root.render(<div className="pad err">{t("err.serve", { err: String(e?.message ?? e) })}</div>),
);
