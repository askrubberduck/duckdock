// A factory item's views (factory.ts viewsAt): accept's in its worktree as it enters inspecting, gate's in a detached
// worktree of origin's head; a failed view never moves the item. Scripted agents, the view's own beside them.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { AdapterFactory, AdapterStart, FactoryItem, Workspace } from "../protocol.ts";
import { cleanup, fakeGh, line, until } from "./hostd-harness.ts";

afterEach(cleanup);
fakeGh();

const SERVE = "python3 -m http.server $PORT --bind 127.0.0.1";
// Builder and inspector chats have duckdock's MCP server; a view's has none: its turn ends, or "!exit" fails it.
// "hold": its turn ends once the test calls held's.
const held: (() => void)[] = [];
const viewing =
  (seen: (AdapterStart & { text?: string })[]) =>
  (f: AdapterFactory): AdapterFactory =>
  async (o) =>
    o.mcp
      ? f(o)
      : ((me) => (
          seen.push(me),
          {
            agentSessionId: null,
            interrupt: async () => {},
            approve: () => {},
            stop: async () => {},
            send: (text: string) =>
              void ((me.text = text),
              text === "hold"
                ? held.push(() => o.emit({ type: "turn_complete" }))
                : setTimeout(() =>
                    o.emit(text === "!exit" ? { type: "exit", message: "view died" } : { type: "turn_complete" }),
                  )),
          }
        ))({ ...o } as AdapterStart & { text?: string });
const ids = (prompt: string) => [...prompt.matchAll(/^- (c\d+): /gm)].map((m) => m[1]!);

test("accept: views run as the item enters inspecting; a failed one leaves its path as it was", async () => {
  const seen: (AdapterStart & { text?: string })[] = [];
  const { c, p, a, enqueue, item, list, reach } = await line("commit", { inspector: {} }, undefined, viewing(seen));
  await c.call("settings.setLocal", {
    project: p.id,
    patch: {
      views: {
        map: { at: ["accept"], serve: SERVE, prompt: "{stage} {range} {ticket}" },
        bad: { at: ["accept"], serve: SERVE, prompt: "!exit" },
        off: { serve: SERVE, prompt: "x" },
      },
    },
  });
  await enqueue("ENG-1");
  const views = await until(
    async () =>
      ((x) => (x?.length === 2 && x.every((v) => v.state !== "building") ? x : null))((await item("ENG-1"))?.views),
    10_000,
    "both views built",
  );
  expect(views.find((v) => v.name === "map")).toEqual({ name: "map", state: "ready", stage: "accept" });
  expect(views.find((v) => v.name === "bad")).toEqual({
    name: "bad",
    state: "failed",
    stage: "accept",
    log: "view died",
  });
  const it = await item("ENG-1"),
    dir = (await c.call<Workspace[]>("workspace.list", { project: p.id })).find((w) => w.id === it.workspace)!.dir;
  expect(seen.map((o) => [o.cwd, o.permission])).toEqual([
    [dir, "bypass"],
    [dir, "bypass"],
  ]);
  expect(seen.find((o) => o.text !== "!exit")!.text).toMatch(/^accept [0-9a-f]{40}\.\.[0-9a-f]{40} ENG-1: do it$/);

  const i = await until(() => (a.insp[0]?.sends.length ? a.insp[0]! : null), 10_000, "the inspector's prompt");
  await c.call("factory.verdict", {
    token: i.token,
    criteria: ids(i.sends[0]!).map((id) => ({ id, pass: true, evidence: "ok" })),
    notes: "",
  });
  i.emits.at(-1)!({ type: "turn_complete" });
  await reach("ENG-1", "pr");
  expect((await list()).log.filter((l) => l.from !== l.to).map((l) => l.to)).toEqual([
    "proposed",
    "queued",
    "working",
    "claimed",
    "inspecting",
    "pr",
  ]);
  await expect(c.call("view.open", { project: p.id, key: "ENG-1", name: "bad" })).rejects.toThrow(
    "bad failed: view died",
  );
});

test("gate: a proposed item's view runs in a detached worktree, gone once the item leaves the gate", async () => {
  const seen: (AdapterStart & { text?: string })[] = [];
  const { c, p, enqueue, item } = await line("commit", {}, undefined, viewing(seen));
  await c.call("settings.setLocal", {
    project: p.id,
    patch: { views: { map: { at: ["gate"], serve: SERVE, prompt: "{stage}[{range}]" } } },
  });
  expect((await enqueue("ENG-2", "x", { kind: null })).state).toBe("proposed"); // not ready: it waits at the gate
  await until(
    async () => ((await item("ENG-2")).views?.[0]?.state === "ready" ? true : null),
    10_000,
    "the gate view built",
  );
  const dir = seen[0]!.cwd;
  expect(existsSync(dir)).toBe(true);
  expect(seen[0]!.text).toBe("gate[]");
  const { port } = await c.call<{ port: number }>("view.open", { project: p.id, key: "ENG-2", name: "map" });
  expect((await fetch(`http://127.0.0.1:${port}/README.md`)).status).toBe(200); // origin's head, checked out
  await c.call<FactoryItem>("factory.gate", { project: p.id, key: "ENG-2", verdict: "kill" });
  await until(() => (existsSync(dir) ? null : true), 10_000, "the gate worktree removed");
});

test("gate: two views and a click at once share one worktree, the only one made", async () => {
  const seen: (AdapterStart & { text?: string })[] = [];
  const { c, p, home, enqueue, item } = await line("commit", {}, undefined, viewing(seen));
  await c.call("settings.setLocal", {
    project: p.id,
    patch: {
      views: { a: { at: ["gate"], serve: SERVE, prompt: "a" }, b: { at: ["gate"], serve: SERVE, prompt: "b" } },
    },
  });
  await enqueue("ENG-3", "x", { kind: null });
  const click = c.call("view.run", { project: p.id, key: "ENG-3", name: "a" });
  await until(
    async () => ((await item("ENG-3")).views?.filter((v) => v.state === "ready").length === 2 ? true : null),
    10_000,
    "both built",
  );
  await click;
  expect(new Set(seen.map((o) => o.cwd)).size).toBe(1);
  expect(readdirSync(join(home, "views"))).toHaveLength(1);
  expect((await item("ENG-3")).state).toBe("proposed");
});

test("gate: a builder's proposal gets no view by itself; the human's click builds it", async () => {
  const seen: (AdapterStart & { text?: string })[] = [];
  const { c, p, a, enqueue, reach, item } = await line("hang", {}, undefined, viewing(seen));
  await c.call("settings.setLocal", {
    project: p.id,
    patch: { views: { map: { at: ["gate"], serve: SERVE, prompt: "m" } } },
  });
  await enqueue("ENG-4");
  await reach("ENG-4", "working");
  const token = await until(() => a.tokens[0] ?? null, 10_000, "the builder's agent");
  const { key } = await c.call<{ key: string }>("factory.propose", { token, title: "more", prompt: "do more" });
  expect((await reach(key, "proposed")).source).toBe("agent");
  await Bun.sleep(300);
  expect([seen.length, (await item(key)).views]).toEqual([0, undefined]);
  expect(await c.call("view.run", { project: p.id, key, name: "map" })).toEqual({
    name: "map",
    state: "ready",
    stage: "gate",
  });
  expect(seen).toHaveLength(1);
});

test("gate: a view taken out of the settings while its build waits ends failed, never left building", async () => {
  const seen: (AdapterStart & { text?: string })[] = [];
  const { c, p, enqueue, item } = await line("commit", {}, undefined, viewing(seen));
  await c.call("settings.setLocal", {
    project: p.id,
    patch: {
      views: { a: { at: ["gate"], serve: SERVE, prompt: "hold" }, b: { at: ["gate"], serve: SERVE, prompt: "b" } },
    },
  });
  await enqueue("ENG-5", "x", { kind: null });
  await until(() => (held.length ? true : null), 10_000, "a's build holding the gate");
  expect((await item("ENG-5")).views?.find((v) => v.name === "b")?.state).toBe("building"); // queued behind it
  await c.call("settings.setLocal", { project: p.id, patch: { views: { b: null } } });
  held.splice(0).forEach((f) => f());
  const b = await until(
    async () =>
      ((x) => (x && x.state !== "building" ? x : null))((await item("ENG-5")).views?.find((v) => v.name === "b")),
    10_000,
    "b ended",
  );
  expect(b).toMatchObject({ state: "failed", log: "no view b in this project's settings" });
  expect(seen.map((o) => o.text)).toEqual(["hold"]);
});

test("gate: a build still queued when its item is killed leaves no entry, never left building", async () => {
  const seen: (AdapterStart & { text?: string })[] = [];
  const { c, p, enqueue, item } = await line("commit", {}, undefined, viewing(seen));
  await c.call("settings.setLocal", {
    project: p.id,
    patch: {
      views: { a: { at: ["gate"], serve: SERVE, prompt: "hold" }, b: { at: ["gate"], serve: SERVE, prompt: "b" } },
    },
  });
  await enqueue("ENG-6", "x", { kind: null });
  await until(() => (held.length ? true : null), 10_000, "a's build holding the gate");
  expect((await item("ENG-6")).views?.find((v) => v.name === "b")?.state).toBe("building");
  await c.call<FactoryItem>("factory.gate", { project: p.id, key: "ENG-6", verdict: "kill" });
  held.splice(0).forEach((f) => f());
  await until(
    async () => ((await item("ENG-6")).views?.some((v) => v.name === "b") ? null : true),
    10_000,
    "b's entry dropped",
  );
  expect(seen.map((o) => o.text)).toEqual(["hold"]);
});
