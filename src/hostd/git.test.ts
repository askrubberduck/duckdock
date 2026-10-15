import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diffWorking, head } from "./git.ts";

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("diff stat: renames name the new path; spaces and untracked files survive", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dd-git-"));
  temps.push(dir);
  const git = (...a: string[]) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir });
  git("init", "-q");
  writeFileSync(join(dir, "old.txt"), "a\nb\nc\n");
  writeFileSync(join(dir, "sp ace.txt"), "x\n");
  git("add", ".");
  git("commit", "-qm", "init");
  git("mv", "old.txt", "new.txt");
  writeFileSync(join(dir, "new.txt"), "a\nb\nc\nd\n");
  writeFileSync(join(dir, "sp ace.txt"), "x\ny\n");
  writeFileSync(join(dir, "untracked.txt"), "n\n");
  const d = await diffWorking(dir, await head(dir), tmpdir());
  expect(d.stat).toEqual([
    { path: "new.txt", added: 1, removed: 0 },
    { path: "sp ace.txt", added: 1, removed: 0 },
    { path: "untracked.txt", added: 1, removed: 0 },
  ]);
  expect(d.patch).toContain("rename from old.txt");
});
