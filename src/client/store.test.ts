import { expect, test } from "bun:test";
import { setLang } from "../i18n/index.ts";
import type { AgentEvent, Project, Session, SessionEvent, SessionStatus, Workspace } from "../protocol.ts";
import { ago, connect, lastActive, ctxLevel, find, hitPath, wsLabel, flushSeen, ctxPct, isUnread, lastLines, markOf, marksOf, runningTasks, select, span, state, taskList, tokens, type SeenStore } from "./store.ts";
import type { Client, ClientUpdate, HostState } from "./types.ts";

test("context ring: warn from 80%, err from 95%; percent capped at 100", () => {
  expect([0, 79, 80, 94, 95, 100].map(ctxLevel)).toEqual(["", "", "warn", "warn", "err", "err"]);
  expect(ctxPct({ used: 693_000, window: 1_000_000 })).toBe(69);
  expect(ctxPct({ used: 250_000, window: 200_000 })).toBe(100);
});

test("token counts and durations read short", () => {
  expect([999, 693_000, 1_000_000, 1_050_000].map(tokens)).toEqual(["999", "693k", "1M", "1.1M"]);
  expect([0, 37 * 60e3, 226 * 60e3, 180 * 60e3, (2 * 24 + 4) * 3600e3, -5].map(span)).toEqual(["0m", "37m", "3h46m", "3h", "2d4h", "0m"]);
  setLang("ru");
  expect(span(226 * 60e3)).toBe("3ч46м");
  setLang("en");
});

test("background tasks: running count (none from older hostds), running listed first, output's last lines", () => {
  const task = (id: string, status: "running" | "completed", startedAt: number) => ({ id, kind: "bash" as const, description: id, status, startedAt });
  const s = { tasks: [task("a", "completed", 3), task("b", "running", 1), task("c", "running", 2)] } as Session;
  expect(runningTasks(s)).toBe(2);
  expect(runningTasks({} as Session)).toBe(0);
  expect(taskList(s).map((x) => x.id)).toEqual(["c", "b", "a"]);
  expect(lastLines("\x1b[31m1\x1b[0m\n2\n3\n\n", 2)).toBe("2\n3");
});

test("chat marks: input over working over error over unread; aggregates take the most urgent and count unread", () => {
  expect((["needs-approval", "working", "error", "idle", "released"] as SessionStatus[]).map((s) => markOf(s, true))).toEqual(["input", "working", "error", "unread", "unread"]);
  expect(markOf("idle", false)).toBeUndefined();
  expect(marksOf("nohost", [])).toEqual({ mark: undefined, unread: 0 });
  const ss = (["idle", "working", "needs-approval"] as SessionStatus[]).map((status, i) => ({ id: `m${i}`, status }) as Session);
  expect(marksOf("nohost", ss)).toEqual({ mark: "input", unread: 0 });
});

// A client whose chats have a backlog; emit() delivers a live event as conn.ts would.
function fake(host: string, logs: Record<string, AgentEvent[]>) {
  const fns = new Set<(u: ClientUpdate) => void>();
  const ev = (session: string, e: AgentEvent, seq: number) => ({ ...e, session, seq, ts: seq * 10 }) as SessionEvent;
  const sessions = Object.keys(logs).map((id) => ({ id, status: "idle", workspace: { id: "w" } }) as Session);
  const client = {
    hosts: () => [{ name: host, connected: true, projects: [], workspaces: [], sessions }],
    on: (fn: (u: ClientUpdate) => void) => (fns.add(fn), () => void fns.delete(fn)),
    call: async (_h: string, _m: string, p: { session: string }) => logs[p.session]!.map((e, i) => ev(p.session, e, i + 1)),
  } as unknown as Client;
  const emit = (session: string, e: AgentEvent, seq: number) => fns.forEach((fn) => fn({ type: "event", host, event: ev(session, e, seq) }));
  // A chat made after the host first connected (another client's, say), and the hosts update announcing it.
  const add = (id: string, log: AgentEvent[]) => ((logs[id] = log), sessions.push({ id, status: "idle", workspace: { id: "w" } } as Session), fns.forEach((fn) => fn({ type: "hosts" })));
  return { client, emit, add };
}
const store = (saved?: Record<string, number>) => {
  const saves: Record<string, number>[] = [];
  return { saves, s: { load: () => saved, save: (o) => saves.push(o) } satisfies SeenStore as SeenStore };
};
const reply: AgentEvent[] = [{ type: "user", text: "hi" }, { type: "assistant_text", text: "hello" }, { type: "turn_end", turn: 1 }];

test("seen seqs: a first run counts old replies as seen; new replies are unread until viewed, the user's own messages never", async () => {
  const { client, emit, add } = fake("h", { a: reply, b: reply, c: [] });
  const { s, saves } = store(undefined);
  connect(client, s);
  await Bun.sleep(10);
  expect(["h/a", "h/b", "h/c"].map(isUnread)).toEqual([false, false, false]);
  emit("b", { type: "assistant_text", text: "more" }, 4);
  emit("c", { type: "user", text: "typed elsewhere" }, 1);
  emit("a", { type: "turn_end", turn: 2 }, 4); // a is selected: seen as it arrives
  expect(["h/a", "h/b", "h/c"].map(isUnread)).toEqual([false, true, false]);
  select("h/b");
  expect(isUnread("h/b")).toBe(false);
  flushSeen();
  expect(saves.at(-1)).toEqual({ "h/a": 4, "h/b": 4 });
  add("d", reply); // first run still, but new: not seeded
  await Bun.sleep(10);
  expect(isUnread("h/d")).toBe(true);
});

test("seen seqs: saved ones load; a chat missing from a saved store is unread", async () => {
  const { client } = fake("g", { x: [], y: reply, z: reply });
  connect(client, store({ "g/y": 3 }).s);
  await Bun.sleep(10);
  expect(state.seen.get("g/y")).toBe(3);
  expect(["g/y", "g/z"].map(isUnread)).toEqual([false, true]);
});

test("finder: exact, then prefix (also of a word), substring, fuzzy; ties by last activity; label falls back to name", () => {
  const p = { id: "p1", name: "duckdock" } as Project;
  const ws = (id: string, o: Partial<Workspace> = {}) => ({ id, projectId: "p1", name: id, branch: `duckdock/${id}`, ...o }) as Workspace;
  const wa = ws("e441d159", { label: "Login redirect" }), wb = ws("25436d0c"), wc = ws("feature", { branch: "fix/login" });
  const chat = (id: string, title: string, workspace: Workspace, createdAt: number) => ({ id, title, workspace, createdAt, status: "idle" }) as Session;
  const h = { name: "local", connected: true, projects: [p], workspaces: [wa, wb, wc], sessions: [
    chat("a0bf", "Fix the login loop", wa, 1), chat("b1", "logs", wb, 3), chat("d3", "login", wb, 0), chat("c2", "blog post", wc, 2)] } as HostState;
  const ids = (q: string) => find(q, [h]).map((x) => x.session?.id ?? `w:${x.ws.id}`);
  expect([wsLabel(wa), wsLabel(wb)]).toEqual(["Login redirect", "25436d0c"]);
  expect(ids("")).toEqual(["w:25436d0c", "b1", "w:feature", "c2", "w:e441d159", "a0bf", "d3"]); // by activity
  expect(ids("LOGIN")).toEqual(["d3", "w:feature", "c2", "w:e441d159", "a0bf"]); // exact, then prefixes (branch word, title word, label) by activity
  expect(ids("edirect")).toEqual(["w:e441d159", "a0bf"]); // substring
  expect(ids("logs")).toEqual(["b1", "c2"]); // exact, then fuzzy (b-log p-o-s-t)
  expect(ids("zzz")).toEqual([]);
  const waiting = { ...h, sessions: h.sessions.map((x) => (x.id === "d3" ? { ...x, status: "needs-approval" as const } : x)) };
  state.events.set("local/a0bf", [{ type: "assistant_text", text: "hi", session: "a0bf", seq: 1, ts: 0 }]); // unread
  expect(find("", [waiting]).map((x) => x.session?.id ?? `w:${x.ws.id}`)).toEqual(["w:25436d0c", "d3", "w:e441d159", "a0bf", "b1", "w:feature", "c2"]);
  expect(find("login", [waiting])[0]!.session?.id).toBe("d3");
  state.events.delete("local/a0bf");
  expect(find("25436", [h]).map((x) => x.key)).toEqual(["local/25436d0c", "local/b1", "local/d3"]); // a workspace by its id
  expect(hitPath(find("a0bf", [h])[0]!)).toBe("duckdock › Login redirect › Fix the login loop");
});

test("activity: a chat's last send or turn end, not events mid-turn; else its creation", async () => {
  const { client, emit } = fake("act", { a: [{ type: "user", text: "go" }, { type: "assistant_text", text: "…" }] });
  expect(lastActive("act", { id: "a", createdAt: 5 } as Session)).toBe(5);
  connect(client);
  await Bun.sleep(10);
  expect(lastActive("act", { id: "a", createdAt: 5 } as Session)).toBe(10); // the backlog's user event (seq 1)
  emit("a", { type: "assistant_text", text: "more" }, 3);
  expect(lastActive("act", { id: "a", createdAt: 5 } as Session)).toBe(10);
  emit("a", { type: "turn_end", turn: 1 }, 4);
  expect(lastActive("act", { id: "a", createdAt: 5 } as Session)).toBe(40);
});

test("ages read in one unit", () => {
  expect([0, 59e3, 3 * 60e3, 2 * 3600e3 + 5, 5 * 86400e3].map(ago)).toEqual(["now", "now", "3m", "2h", "5d"]);
});
