import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diffWorking, gitSigning, head } from "./git.ts";
import { limits } from "./limits.ts";

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("diff stat: renames name the new path; spaces and untracked files survive", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dd-git-"));
  temps.push(dir);
  const git = (...a: string[]) =>
    Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir });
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
    { path: "new.txt", from: "old.txt", added: 1, removed: 0 },
    { path: "sp ace.txt", added: 1, removed: 0 },
    { path: "untracked.txt", added: 1, removed: 0 },
  ]);
  expect(d.patch).toContain("rename from old.txt");
});

test("diff stat: a tab in a name is kept whole", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dd-git-"));
  temps.push(dir);
  const git = (...a: string[]) =>
    Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir });
  git("init", "-q");
  writeFileSync(join(dir, "tab\tname"), "x\n");
  git("add", ".");
  git("commit", "-qm", "init");
  writeFileSync(join(dir, "tab\tname"), "x\ny\n");
  writeFileSync(join(dir, "new\tone"), "n\n");
  const d = await diffWorking(dir, await head(dir), tmpdir());
  expect(d.stat).toEqual([
    { path: "new\tone", added: 1, removed: 0 },
    { path: "tab\tname", added: 1, removed: 0 },
  ]);
});

// A lockfile or generated file: its header alone (no hunks) and stat cut, so the reply stays small; once the total
// is spent, every later file too. The stat still counts every file's lines.
test("diff: a file past diffFileBytes, and files past diffBytes, are sent as their header alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dd-git-"));
  temps.push(dir);
  const git = (...a: string[]) =>
    Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir });
  git("init", "-q");
  for (const f of ["a.txt", "big.lock", "c.txt", "d.txt"]) writeFileSync(join(dir, f), "x\n");
  git("add", ".");
  git("commit", "-qm", "init");
  writeFileSync(join(dir, "a.txt"), "y\n".repeat(10));
  writeFileSync(join(dir, "big.lock"), "z\n".repeat(5000));
  writeFileSync(join(dir, "c.txt"), "y\n".repeat(10));
  writeFileSync(join(dir, "d.txt"), "w\n".repeat(400));
  const saved = { ...limits };
  Object.assign(limits, { diffFileBytes: 2000, diffBytes: 1000 });
  try {
    const d = await diffWorking(dir, await head(dir), tmpdir());
    expect(d.stat.map((s) => [s.path, s.added, !!s.cut])).toEqual([
      ["a.txt", 10, false],
      ["big.lock", 5000, true],
      ["c.txt", 10, false],
      ["d.txt", 400, true],
    ]);
    const parts = d.patch.split(/^(?=diff --git )/m);
    expect(parts.map((p) => /^@@/m.test(p))).toEqual([true, false, true, false]);
    expect(parts[1]).toContain("+++ b/big.lock");
    expect(d.patch.length).toBeLessThan(1500);
  } finally {
    Object.assign(limits, saved);
  }
});

test("git.signing: commit.gpgsign, gpg.format and user.signingkey from the host's config", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dd-sign-"));
  temps.push(dir);
  const cfg = join(dir, "gitconfig"),
    env = { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: "1" };
  writeFileSync(cfg, "");
  expect(await gitSigning(env)).toEqual({ on: false, format: "openpgp", key: null });
  writeFileSync(
    cfg,
    "[commit]\n\tgpgsign = yes\n[gpg]\n\tformat = ssh\n[user]\n\tsigningkey = ~/.ssh/id_ed25519.pub\n",
  );
  expect(await gitSigning(env)).toEqual({ on: true, format: "ssh", key: "~/.ssh/id_ed25519.pub" });
});
