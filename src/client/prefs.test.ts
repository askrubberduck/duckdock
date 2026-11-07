import { afterAll, expect, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBell, readLabs, readLoadout, watchLoadout, writeLinks, writeLoadout } from "./prefs.ts";
import { until } from "../test-hostd.ts";

const dir = await mkdtemp(join(tmpdir(), "dd-prefs-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

test("loadout file: absent, round trip, atomic write, corrupt or invalid falls back to seeding", () => {
  const f = join(dir, "sub", "prefs.json");
  const logs: string[] = [];
  expect(readLoadout(f, (s) => logs.push(s))).toBeUndefined();
  expect(logs).toEqual([]); // a missing file is not an error
  const l = [
    { agent: "claude" as const, model: "opus", effort: "high", fast: true },
    { agent: "codex" as const, model: "gpt" },
  ];
  writeLoadout(l, f);
  expect(readLoadout(f)).toEqual(l);
  expect(readdirSync(join(dir, "sub"))).toEqual(["prefs.json"]); // no temp file left
  writeLoadout([], f);
  expect(readLoadout(f)).toEqual([]); // emptied on purpose: not reseeded
  for (const bad of ["{oops", '{"loadout":[{"agent":"vim","model":"x"}]}', '{"loadout":"opus"}']) {
    writeFileSync(f, bad);
    expect(readLoadout(f, (s) => logs.push(s))).toBeUndefined();
  }
  expect(logs.length).toBe(3);
});

test("watchLoadout sees a write from elsewhere", async () => {
  const f = join(dir, "w.json");
  let n = 0;
  const stop = watchLoadout(() => n++, f);
  await Bun.sleep(50);
  writeLoadout([{ agent: "claude", model: "opus" }], f);
  await until(() => n, 3000, "the watcher").finally(stop);
});

test("bell: on unless false; a loadout write keeps it", () => {
  const f = join(dir, "bell.json");
  expect(readBell(f)).toBe(true);
  writeFileSync(f, '{"bell":false}');
  writeLoadout([{ agent: "claude", model: "opus" }], f);
  expect([readBell(f), readLoadout(f)]).toEqual([false, [{ agent: "claude", model: "opus" }]]);
});

test("labs: off unless listed; unknown ids and a non-array dropped; written beside the rest", () => {
  const f = join(dir, "labs.json");
  expect(readLabs(f)).toEqual([]);
  for (const [labs, want] of [
    [["nope", "factory"], ["factory"]],
    ["factory", []],
    [{ factory: true }, []],
  ] as const) {
    writeFileSync(f, JSON.stringify({ labs, bell: false }));
    expect(readLabs(f)).toEqual(want as never);
  }
  writeLinks({ labs: ["factory"] }, f);
  expect([readLabs(f), readBell(f)]).toEqual([["factory"], false]);
});
