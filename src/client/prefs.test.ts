import { afterAll, expect, test } from "bun:test";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draftsFile, readBell, readLoadout, readShelf, seenFile, updateShelf, watchLoadout, writeLoadout } from "./prefs.ts";

const dir = await mkdtemp(join(tmpdir(), "dd-prefs-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

test("loadout file: absent, round trip, atomic write, corrupt or invalid falls back to seeding", () => {
  const f = join(dir, "sub", "prefs.json");
  const logs: string[] = [];
  expect(readLoadout(f, (s) => logs.push(s))).toBeUndefined();
  expect(logs).toEqual([]); // a missing file is not an error
  const l = [{ agent: "claude" as const, model: "opus", effort: "high", fast: true }, { agent: "codex" as const, model: "gpt" }];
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
  for (const end = Date.now() + 3000; !n && Date.now() < end; ) await Bun.sleep(20);
  stop();
  expect(n).toBeGreaterThan(0);
});

test("seen file: never saved, round trip, corrupt counts as never saved", () => {
  const f = join(dir, "s", "seen.json");
  expect(seenFile(f).load()).toBeUndefined();
  seenFile(f).save({ "local/a3f9": 12 });
  expect(seenFile(f).load()).toEqual({ "local/a3f9": 12 });
  writeFileSync(f, "{oops");
  expect(seenFile(f).load()).toBeUndefined();
});

test("bell: on unless false; a loadout write keeps it", () => {
  const f = join(dir, "bell.json");
  expect(readBell(f)).toBe(true);
  writeFileSync(f, '{"bell":false}');
  writeLoadout([{ agent: "claude", model: "opus" }], f);
  expect([readBell(f), readLoadout(f)]).toEqual([false, [{ agent: "claude", model: "opus" }]]);
});

test("shared files: seen keeps the higher seq, drafts are patched (0600), the shelf sits beside the loadout", () => {
  const seen = seenFile(join(dir, "m", "seen.json"));
  seen.save({ "local/a": 5, "local/b": 1 });
  seen.save({ "local/a": 2, "local/c": 4 }); // another client's older view
  expect(seen.load()).toEqual({ "local/a": 5, "local/b": 1, "local/c": 4 });
  const f = join(dir, "m", "drafts.json"), drafts = draftsFile(f);
  expect(drafts.load()).toBeUndefined(); // never saved: the app seeds it
  drafts.patch({ "local/a": "mine", "local/b": "theirs" });
  drafts.patch({ "local/a": "" });
  expect(drafts.load()).toEqual({ "local/b": "theirs" });
  expect(statSync(f).mode & 0o777).toBe(0o600);
  const p = join(dir, "m", "prefs.json");
  expect(readShelf(p)).toBeUndefined();
  writeLoadout([{ agent: "claude", model: "opus" }], p);
  updateShelf([{ op: "rekey", from: "a/w1", to: "b/w1" }], undefined, p);
  expect(readShelf(p)).toBeUndefined(); // nothing changed: still none, the app seeds it
  updateShelf([{ op: "place", k: "local/w1", to: "g1" }], { groups: [{ id: "g1", name: "work", color: 1, members: [] }], pins: [] }, p);
  updateShelf([], { groups: [], pins: ["x/y"] }, p); // a seed once there is one: ignored
  expect([readShelf(p)?.groups[0]?.members, readShelf(p)?.pins, readLoadout(p)]).toEqual([["local/w1"], [], [{ agent: "claude", model: "opus" }]]);
});

test("two processes writing different keys at once: every key lands (the lock spans each read-merge-write)", async () => {
  const d = join(dir, "race"), prefs = join(import.meta.dir, "prefs.ts");
  const writer = (tag: string) => Bun.spawn(["bun", "-e", `
    const { seenFile, draftsFile, updateShelf } = await import(${JSON.stringify(prefs)});
    const seen = seenFile(${JSON.stringify(join(d, "seen.json"))}), drafts = draftsFile(${JSON.stringify(join(d, "drafts.json"))});
    for (let i = 0; i < 60; i++) {
      seen.save({ ["${tag}/" + i]: i + 1 });
      drafts.patch({ ["${tag}/" + i]: "text" });
      updateShelf([{ op: "place", k: "${tag}/" + i, to: "pin" }], undefined, ${JSON.stringify(join(d, "prefs.json"))});
    }`], { stderr: "inherit" });
  const ps = [writer("tui"), writer("serve")];
  expect(await Promise.all(ps.map((p) => p.exited))).toEqual([0, 0]);
  expect(Object.keys(seenFile(join(d, "seen.json")).load()!).length).toBe(120);
  expect(Object.keys(draftsFile(join(d, "drafts.json")).load()!).length).toBe(120);
  expect(readShelf(join(d, "prefs.json"))!.pins.length).toBe(120);
  expect(readdirSync(d).sort()).toEqual(["drafts.json", "prefs.json", "seen.json"]); // no lock or temp file left
}, 30_000);
