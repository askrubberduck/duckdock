// Views (views.ts) of a workspace: the fake agent builds (its turn appends the prompt to fake.txt), python serves.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Project, Workspace } from "../protocol.ts";
import { checkProject } from "./settings.ts";
import { cleanup, client, repo, start, temp } from "./hostd-harness.ts";

afterEach(cleanup);

const SERVE = "python3 -m http.server $PORT --bind 127.0.0.1";

test("[views]: serve with $PORT, at within gate and accept, keep inside the repo, a prompt", () => {
  const views = (v: object) => () => checkProject({ views: v }, "local");
  expect(views({ map: { serve: SERVE, prompt: "p", at: ["gate", "accept"], keep: "floorplan", agent: "codex", model: "m" } })).not.toThrow();
  expect(views({ map: { serve: "python3 -m http.server 8000", prompt: "p" } })).toThrow("views.map.serve must be a shell command with $PORT");
  expect(views({ map: { serve: SERVE, prompt: "p", at: ["merge"] } })).toThrow('views.map.at must be a list of "gate", "accept"');
  expect(views({ map: { serve: SERVE, prompt: "p", keep: "../x" } })).toThrow("views.map.keep must be a directory relative to the repo");
  expect(views({ map: { serve: SERVE } })).toThrow("views.map.prompt must be set");
  expect(views({ Map: { serve: SERVE, prompt: "p" } })).toThrow("a view is named in lower case");
});

test("a workspace's view: keep copied, built once, served on its last port, reused; run builds again; a failure is its log", async () => {
  const home = await temp(), src = await repo({ ".gitignore": "kept/\n" });
  mkdirSync(join(src, "kept"));
  writeFileSync(join(src, "kept", "base.txt"), "from main\n");
  const s = await start(home);
  const c = await client(s.path);
  const p = await c.call<Project>("project.add", { path: src });
  await c.call("settings.setLocal", { project: p.id, patch: { views: { map: { serve: SERVE, prompt: "map {stage}{ticket}", keep: "kept" }, bad: { serve: SERVE, prompt: "!exit" } } } });
  expect((await c.call<Project[]>("project.list")).find((x) => x.id === p.id)!.views).toEqual(["map", "bad"]);
  const w = await c.call<Workspace>("workspace.create", { project: p.id, mode: "worktree" });

  const { port } = await c.call<{ port: number }>("view.open", { workspace: w.id, name: "map" });
  expect(port).toBe(w.port! + 9);
  const get = async (f: string) => (await fetch(`http://127.0.0.1:${port}/${f}`)).text();
  expect(await get("fake.txt")).toBe("map manual\n");
  expect(await get("kept/base.txt")).toBe("from main\n");

  expect((await c.call<{ port: number }>("view.open", { workspace: w.id, name: "map" })).port).toBe(port); // no new build, the same serve
  expect(readFileSync(join(w.dir, "fake.txt"), "utf8")).toBe("map manual\n");
  expect(await c.call("view.run", { workspace: w.id, name: "map" })).toEqual({ name: "map", state: "ready", stage: "manual" });
  expect(await get("fake.txt")).toBe("map manual\nmap manual\n");

  const bad = await c.call("view.run", { workspace: w.id, name: "bad" });
  expect(bad).toMatchObject({ name: "bad", state: "failed", stage: "manual" });
  expect(bad.log).toContain("fake died");
  await expect(c.call("view.open", { workspace: w.id, name: "bad" })).rejects.toThrow("bad failed: fake died");
  await expect(c.call("view.open", { workspace: w.id, name: "nope" })).rejects.toThrow("no view nope");
});
