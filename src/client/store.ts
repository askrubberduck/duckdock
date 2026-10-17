// UI state (TUI and web app): host/session rows from the client, events per session, what each chat has seen.
import { t } from "../i18n/index.ts";
import type { AgentKind, BgTask, ContextUsage, PermissionMode, Project, Result, Session, SessionEvent, SessionStatus, SetupState, UsageWindow, Workspace, WorkspaceMode } from "../protocol.ts";
import type { Client, HostState } from "./types.ts";

export type Key = string; // "host/sessionId"
export const key = (host: string, id: string): Key => `${host}/${id}`;

export const state = {
  hosts: [] as HostState[],
  events: new Map<Key, SessionEvent[]>(),
  seen: new Map<Key, number>(), // the last reply seq the user has looked at; see SeenStore
  selected: null as Key | null,
  notice: "",
  prs: new Map<Key, Result<"pr.list">>(), // "host/projectId"; see loadPrs
};

let version = 0;
const subs = new Set<() => void>();
export const subscribe = (fn: () => void) => (subs.add(fn), () => void subs.delete(fn));
export const getVersion = () => version;
export const changed = () => { version++; subs.forEach((fn) => fn()); };

export function rows(): { host: HostState; session: Session; key: Key }[] {
  return state.hosts.flatMap((host) => host.sessions.map((session) => ({ host, session, key: key(host.name, session.id) })));
}
export const selectedRow = () => rows().find((r) => r.key === state.selected);

export function select(k: Key | undefined) {
  if (!k) return;
  state.selected = k;
  see(k);
  changed();
}

export const fuzzy = (q: string, s: string) => {
  let i = 0;
  for (const ch of s.toLowerCase()) if (ch === q[i]) i++;
  return i === q.length;
};

export function summary(input: unknown): string {
  if (typeof input === "string") return input.slice(0, 60);
  if (input && typeof input === "object") {
    const o = input as Record<string, unknown>;
    const v = o.command ?? o.file_path ?? o.path ?? o.pattern ?? o.url ?? Object.values(o).find((x) => typeof x === "string");
    if (typeof v === "string") return v.split("\n")[0]!.slice(0, 60);
  }
  return "";
}

// Script output is shown as plain text: escape sequences and CRs dropped, the last 200 KB kept.
export const ANSI = /\x1b\[[0-?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]|\r/g;
const CAP = 200_000;
export const tail = (s: string) => (s.length > CAP ? s.slice(-CAP) : s);
export const setupText = (s?: SetupState | null) =>
  !s ? t("script.notRun") : s.state === "failed" ? t("script.failed", { why: s.code == null ? t("script.killed") : t("script.exit", { code: s.code }) }) : t(`script.${s.state}`);

// An image chip's parts: "png", "340 KB".
export const imgExt = (mime: string) => mime.slice(6).replace("jpeg", "jpg");
export const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`;

// Context and plan-limit display, shared by the app's ring and popover and the TUI status line.
export const ctxPct = (c: ContextUsage) => Math.min(100, Math.round((c.used / c.window) * 100));
export const ctxLevel = (pct: number) => (pct >= 95 ? "err" : pct >= 80 ? "warn" : "");
export const windowLevel = (w: UsageWindow) => (w.status === "rejected" || (w.usedPercent ?? 0) >= 100 ? "err" : (w.usedPercent ?? 0) >= 80 ? "warn" : "");
// 693000 -> "693k", 1000000 -> "1M", 1050000 -> "1.1M"
export const tokens = (n: number) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
// A duration, two units at most: "37m", "3h46m", "2d4h".
export function span(ms: number) {
  const m = Math.max(0, Math.round(ms / 60_000)), h = Math.floor(m / 60);
  const u = (k: "dur.m" | "dur.h" | "dur.d", n: number) => (n ? t(k, { n }) : "");
  return m < 60 ? t("dur.m", { n: m }) : m < 1440 ? u("dur.h", h) + u("dur.m", m % 60) : u("dur.d", Math.floor(h / 24)) + u("dur.h", h % 24);
}

export function fmtDuration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return t("dur.s", { s });
  if (s < 3600) return t("dur.ms", { m: Math.floor(s / 60), s: s % 60 });
  return t("dur.hm", { h: Math.floor(s / 3600), m: String(Math.floor(s / 60) % 60).padStart(2, "0") });
}
// Since when, in one unit: "now", "3m", "2h", "5d".
export function ago(ms: number) {
  const m = Math.floor(ms / 60_000), h = Math.floor(m / 60);
  return m < 1 ? t("dur.now") : m < 60 ? t("dur.m", { n: m }) : h < 24 ? t("dur.h", { n: h }) : t("dur.d", { n: Math.floor(h / 24) });
}
// Background tasks (Session.tasks; absent from older hostds): the running count, and the list running first, newest first.
export const runningTasks = (s: Session) => s.tasks?.filter((x) => x.status === "running").length ?? 0;
export const taskList = (s: Session) => [...(s.tasks ?? [])].sort((a, b) => Number(b.status === "running") - Number(a.status === "running") || b.startedAt - a.startedAt);
export const taskAge = (x: BgTask, now: number) => fmtDuration((x.endedAt ?? now) - x.startedAt);
// The last n lines of a task's output tail, as plain text.
export const lastLines = (s: string, n = 20) => s.replace(ANSI, "").trimEnd().split("\n").slice(-n).join("\n");
// A subagent launcher (claude's Agent, formerly Task; opencode's task): its result may be a placeholder.
export const isAgentTool = (name: string) => /^(agent|task)$/i.test(name);
// claude frames an Agent result as "[Subagent hand-back] …The report follows:" and the report indented two spaces.
const FOLLOWS = "The report follows:";
export function report(s: string) {
  const i = s.indexOf("[Subagent hand-back]"), j = s.indexOf(FOLLOWS, i);
  return i < 0 || j < 0 ? s : s.slice(j + FOLLOWS.length).replace(/^\n/, "").replace(/^  /gm, "");
}
// Composer history: ↑ on the first line, ↓ on the last, step through the chat's sent messages (index 0 the newest;
// -1 the draft). null: the key stays the textarea's (a line to move to, or nothing further back or forward).
export function recall(n: number, i: number, up: boolean, row: number, rows: number): number | null {
  if (up ? row > 0 : row < rows - 1) return null;
  const j = Math.max(-1, Math.min(n - 1, i + (up ? 1 : -1)));
  return j === i ? null : j;
}

export function notify(msg: string) {
  state.notice = msg;
  changed();
}

// When a live turn_start reached this UI ("host/session#seq"), for the running-turn timer.
// ponytail: never pruned; one entry per turn.
export const received = new Map<string, number>();

// A chat's mark, most urgent first (TUI and app). unread: a reply after the seen seq, so the user's own messages,
// status and tool events never count; derived from the events, so older hostds need nothing new.
export const MARKS = ["input", "working", "error", "unread"] as const;
export type Mark = (typeof MARKS)[number];
export const markOf = (status: SessionStatus, unread: boolean): Mark | undefined =>
  status === "needs-approval" ? "input" : status === "working" ? "working" : status === "error" ? "error" : unread ? "unread" : undefined;
// A workspace, project or host: its chats' most urgent mark, and how many chats are unread.
export function marksOf(host: string, ss: Session[]) {
  const ms = ss.map((s) => chatMark(host, s));
  return { mark: MARKS.find((m) => ms.includes(m)), unread: ms.filter((m) => m === "unread").length };
}
const REPLY = new Set(["assistant_text", "approval_request", "turn_end", "error"]);
const lastReply = (k: Key) => state.events.get(k)?.findLast((e) => REPLY.has(e.type))?.seq ?? 0;
export const isUnread = (k: Key) => lastReply(k) > (state.seen.get(k) ?? 0);
export const chatMark = (host: string, s: Session) => markOf(s.status, isUnread(key(host, s.id)));

export const wsLabel = (w: Workspace) => w.label || w.name; // label: absent from older hostds
// A chat's last message sent or turn ended (hostd's clock; not every event, so rows hold still mid-turn), else its
// creation; a workspace's: its chats' latest (0: none).
export const lastActive = (host: string, s: Session) => active.get(key(host, s.id)) ?? s.createdAt;
const active = new Map<Key, number>(); // kept by append
export const wsActive = (h: HostState, w: Workspace) => Math.max(0, ...h.sessions.filter((s) => s.workspace.id === w.id).map((s) => lastActive(h.name, s)));
// Within each project, the most recently active workspace first (sort is stable: ties keep hostd's order).
export const byActivity = (h: HostState, wss: Workspace[]) => wss.map((w) => [w, wsActive(h, w)] as const).sort((a, b) => b[1] - a[1]).map(([w]) => w);

// The finder (TUI ctrl+k, app palette): every chat, and every workspace, matched against its title, workspace label,
// name and branch, project and host. Best field first: exact, then prefix (of the field or a word in it), substring,
// fuzzy over all; ties (with nothing typed: input, then unread first) by last activity.
export interface Hit { host: HostState; project: Project; ws: Workspace; session?: Session; key: Key; mark?: Mark; unread: number; at: number }
export function find(q: string, hosts = state.hosts): Hit[] {
  q = q.trim().toLowerCase();
  const rank = (fields: (string | null | undefined)[]) => {
    const fs = fields.filter((f): f is string => !!f).map((f) => f.toLowerCase());
    if (!q) return 1;
    if (fs.includes(q)) return 4;
    if (fs.some((f) => f.startsWith(q) || f.split(/[\s/._-]+/).some((w) => w.startsWith(q)))) return 3;
    return fs.some((f) => f.includes(q)) ? 2 : fuzzy(q, fs.join(" ")) ? 1 : 0;
  };
  const hits = hosts.flatMap((h) => h.workspaces.flatMap((w) => {
    const project = h.projects.find((p) => p.id === w.projectId);
    if (!project) return [];
    const where = [wsLabel(w), w.name, w.branch, project.name, h.name];
    const ss = h.sessions.filter((s) => s.workspace.id === w.id);
    return [
      { host: h, project, ws: w, key: key(h.name, w.id), ...marksOf(h.name, ss), at: wsActive(h, w), r: rank(where) },
      ...ss.map((s) => ({ host: h, project, ws: w, session: s, key: key(h.name, s.id), mark: chatMark(h.name, s), unread: 0, at: lastActive(h.name, s), r: rank([s.title, s.id, ...where]) })),
    ];
  }));
  // Nothing typed: waiting for input, then unread, ahead of the rest.
  const prio = (x: (typeof hits)[number]) => (q ? 0 : x.mark === "input" ? 2 : x.mark === "unread" || x.unread ? 1 : 0);
  return hits.filter((x) => x.r).sort((a, b) => b.r - a.r || prio(b) - prio(a) || b.at - a.at).map(({ r: _, ...x }) => x);
}
// "project › workspace › chat"
export const hitPath = (x: Hit) => [x.project.name, wsLabel(x.ws), x.session?.title].filter(Boolean).join(" › ");

// Where seen seqs outlive the client (TUI: a file in its config dir; app: localStorage). load: undefined when
// never saved, and then the chats a host has when it first connects count as seen, so a first run does not flag
// every old chat. ponytail: never pruned, one entry per chat ever seen; prune against the hosts' lists if it grows.
export interface SeenStore { load(): Record<Key, number> | undefined; save(seen: Record<Key, number>): void }
let seenStore: SeenStore | undefined, saving: ReturnType<typeof setTimeout> | undefined;
const toSeed = new Set<Key>();
function see(k: Key) {
  const n = lastReply(k);
  if (n <= (state.seen.get(k) ?? 0)) return;
  state.seen.set(k, n);
  clearTimeout(saving);
  if (seenStore) saving = setTimeout(flushSeen, 300);
}
// Saves now what see() would save shortly; on quit and window close.
export function flushSeen() {
  clearTimeout(saving);
  seenStore?.save(Object.fromEntries(state.seen));
}

function append(k: Key, evs: SessionEvent[], live: boolean) {
  // Live events can arrive before the backlog reply, so merge by seq instead of appending.
  const arr = state.events.get(k) ?? [];
  const seen = new Set(arr.map((e) => e.seq));
  const fresh = evs.filter((e) => !seen.has(e.seq));
  if (live) for (const e of fresh) if (e.type === "turn_start") received.set(`${k}#${e.seq}`, Date.now());
  state.events.set(k, [...arr, ...fresh].sort((a, b) => a.seq - b.seq));
  for (const e of fresh) if ((e.type === "user" || e.type === "turn_end") && e.ts > (active.get(k) ?? 0)) active.set(k, e.ts);
  const seeding = !live && toSeed.delete(k);
  if (k === state.selected || seeding) see(k);
}

export function pendingApproval(k: Key) {
  // Requests die with their turn (hostd drops them on turn end, stop and restart).
  const evs = state.events.get(k) ?? [];
  const turn = evs.slice(evs.findLastIndex((e) => e.type === "turn_end") + 1);
  const resolved = new Set(turn.flatMap((e) => (e.type === "approval_resolved" ? [e.id] : [])));
  return turn.findLast((e): e is Extract<SessionEvent, { type: "approval_request" }> => e.type === "approval_request" && !resolved.has(e.id));
}

// The UI asks when a project opens or a workspace is picked, each 60 s while it has focus, and on refresh (which
// skips hostd's 30 s cache). A failed call is kept as the listing's error, shown as is.
export async function loadPrs(client: Client, host: string, project: string, refresh = false) {
  const r = await client.call(host, "pr.list", { project, ...(refresh && { refresh }) })
    .catch((e: Error) => ({ prs: [], error: e.message, fetchedAt: Date.now() }));
  state.prs.set(key(host, project), r);
  changed();
  return r;
}

// Old-style "new session at path": add (or reuse) the project, reuse its folder workspace or make a
// worktree, then start a chat there. ponytail: stands in until the UI grows project/workspace views.
export async function newChat(
  client: Client,
  host: string,
  p: { path: string; mode: WorkspaceMode; branch?: string; pr?: number; agent: AgentKind; permission?: PermissionMode; prompt?: string; model?: string; effort?: string; fast?: boolean },
): Promise<Session> {
  const project = await client.call(host, "project.add", { path: p.path });
  const folder = p.mode === "folder" ? (await client.call(host, "workspace.list", { project: project.id })).find((w) => w.mode === "folder") : undefined;
  const ws = folder ?? (await client.call(host, "workspace.create", { project: project.id, mode: p.mode, ...(p.branch && { branch: p.branch }), ...(p.pr && { pr: p.pr }) }));
  return client.call(host, "session.create", { workspace: ws.id, agent: p.agent, ...(p.permission && { permission: p.permission }), ...(p.prompt && { prompt: p.prompt }),
    ...(p.model && { model: p.model }), ...(p.effort && { effort: p.effort }), ...(p.fast && { fast: true }) });
}

export function connect(client: Client, seen?: SeenStore) {
  const saved = (seenStore = seen)?.load();
  const seeded = new Set<string>(); // first run: hosts whose chats were added to toSeed
  for (const [k, n] of Object.entries(saved ?? {})) if (typeof n === "number") state.seen.set(k, n);
  const subscribed = new Set<Key>();
  const sync = () => {
    state.hosts = client.hosts();
    if (seen && !saved) for (const h of state.hosts) if (h.connected && !seeded.has(h.name)) {
      seeded.add(h.name);
      for (const s of h.sessions) toSeed.add(key(h.name, s.id));
    }
    for (const { host, session, key: k } of rows()) {
      if (subscribed.has(k) || !host.connected) continue;
      subscribed.add(k);
      const since = state.events.get(k)?.at(-1)?.seq ?? 0;
      client.call(host.name, "session.events", { session: session.id, since })
        .then((evs) => { append(k, evs, false); changed(); })
        .catch((err) => { subscribed.delete(k); notify(String(err.message ?? err)); });
    }
    // Resubscribe on reconnect is the client's job (conn.ts replays events(since)).
    const live = new Set(rows().map((r) => r.key));
    for (const k of subscribed) if (!live.has(k)) (subscribed.delete(k), state.events.delete(k), active.delete(k));
    if (!state.selected || !selectedRow()) {
      state.selected = rows()[0]?.key ?? null;
      if (state.selected) see(state.selected);
    }
    changed();
  };
  client.on((u) => {
    if (u.type === "hosts") return sync();
    if (u.type === "notice") return notify(u.text);
    if (u.type !== "event") return; // script output: not shown in the TUI yet
    append(key(u.host, u.event.session), [u.event], true);
    changed();
  });
  sync();
}
