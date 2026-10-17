import { expect, test } from "bun:test";
import { setLang } from "../i18n/index.ts";
import type { AgentEvent, Session, SessionEvent, SessionStatus } from "../protocol.ts";
import { connect, ctxLevel, flushSeen, ctxPct, isUnread, lastLines, markOf, marksOf, runningTasks, select, span, state, taskList, tokens, type SeenStore } from "./store.ts";
import type { Client, ClientUpdate } from "./types.ts";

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
  const ev = (session: string, e: AgentEvent, seq: number) => ({ ...e, session, seq, ts: 0 }) as SessionEvent;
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
