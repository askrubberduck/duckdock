import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostStatus } from "../protocol.ts";
import { INSTALL_KEYS, INSTALLABLE, installCmd, installDone, type Installable } from "./install.ts";

// Each install command runs as the terminal tab runs it (sh -c on the "host"), with a PATH of stand-ins only: no real
// curl, wget, sudo, package manager or brew is reachable (/opt/homebrew/bin and /usr/local/bin are checked below).
const dir = mkdtempSync(join(tmpdir(), "dd-install-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const REAL = ["sh", "bash", "mktemp", "rm", "cat", "env", "grep", "tar", "cp", "mkdir", "sha256sum", "shasum", "unzip", "gzip", "basename", "perl"];

function host(name: string, fakes: Record<string, string>, uid = 1000, missing: string[] = []) {
  const root = join(dir, name), bin = join(root, "bin"), home = join(root, "home");
  mkdirSync(bin, { recursive: true });
  mkdirSync(home, { recursive: true });
  for (const r of REAL.filter((x) => !missing.includes(x))) {
    const p = Bun.which(r);
    if (p && !existsSync(join(bin, r))) symlinkSync(p, join(bin, r));
  }
  const all = { uname: 'case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; esac', id: `echo ${uid}`, ...fakes };
  for (const [n, body] of Object.entries(all)) writeFileSync(join(bin, n), `#!/bin/sh\nprintf '%s\\n' "${n} $*" >> "${root}/calls"\n${body}\n`, { mode: 0o755 });
  const run = (tool: Installable) => {
    const r = Bun.spawnSync(installCmd(tool), { env: { PATH: bin, HOME: home }, cwd: root });
    const calls = existsSync(join(root, "calls")) ? readFileSync(join(root, "calls"), "utf8").trim().split("\n").filter((l) => !/^(uname|id) /.test(l)) : [];
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString(), calls, home };
  };
  return { run, root, bin };
}

test("every install command is one line with no '!', for csh login shells", () => {
  for (const t of INSTALLABLE) for (const a of installCmd(t)) expect([t, a.includes("\n") || a.includes("!")]).toEqual([t, false]);
});

test("git/tmux: the package manager through sudo; as root without it; no sudo: what to ask the admin", () => {
  const sudo = host("apt-sudo", { "apt-get": "", sudo: "" });
  expect(sudo.run("git").code).toBe(0);
  expect(sudo.run("git").calls.at(-1)).toBe("sudo sh -c apt-get update && apt-get install -y git");

  const root = host("apt-root", { "apt-get": "" }, 0);
  const r = root.run("tmux");
  expect(r.code).toBe(0);
  expect(r.calls).toEqual(["apt-get update", "apt-get install -y tmux"]);

  const none = host("apt-nosudo", { "apt-get": "" });
  const n = none.run("tmux");
  expect(n.code).toBe(1);
  expect(n.out).toContain("Ask your admin to run: apt-get update && apt-get install -y tmux");
  expect(n.calls).toEqual([]);

  for (const [pm, cmd] of [["dnf", "dnf install -y git"], ["apk", "apk add git"], ["pacman", "pacman -S --noconfirm git"], ["zypper", "zypper install -y git"]]) {
    expect(host(`pm-${pm}`, { [pm!]: "", sudo: "" }).run("git").calls.at(-1)).toBe(`sudo sh -c ${cmd}`);
  }
  const bare = host("no-pm", { sudo: "" }).run("git");
  expect([bare.code, bare.out.includes("Ask your admin to install the package git")]).toEqual([1, true]);
});

test("git/tmux on macOS: brew without sudo; no Homebrew: a note, nothing run", () => {
  const brew = host("mac-brew", { uname: 'case "$1" in -s) echo Darwin ;; -m) echo arm64 ;; esac', brew: "" });
  const b = brew.run("tmux");
  expect([b.code, b.calls]).toEqual([0, ["brew install tmux"]]);
  if (existsSync("/opt/homebrew/bin/brew") || existsSync("/usr/local/bin/brew")) return; // this machine's own brew would answer
  const none = host("mac-nobrew", { uname: 'case "$1" in -s) echo Darwin ;; -m) echo arm64 ;; esac' }).run("git");
  expect([none.code, none.out.includes("no Homebrew on this Mac")]).toEqual([1, true]);
});

test("claude and codex: the vendors' installers, downloaded then run (codex non-interactive); a failed download stops", () => {
  // curl stand-in: writes a script that records how it was run.
  const root = join(dir, "agents");
  const ok = host("agents", { curl: `while [ $# -gt 0 ]; do [ "$1" = -o ] && o=$2; shift; done; echo 'echo "ran $0 CODEX_NON_INTERACTIVE=$CODEX_NON_INTERACTIVE" >> ${root}/ran' > "$o"` });
  ok.run("claude");
  ok.run("codex");
  const calls = readFileSync(join(root, "calls"), "utf8");
  expect(calls).toContain("curl -fsSL https://claude.ai/install.sh -o ");
  expect(calls).toContain("curl -fsSL https://chatgpt.com/codex/install.sh -o ");
  const ran = readFileSync(join(root, "ran"), "utf8").trim().split("\n");
  expect(ran.map((l) => l.replace(/ \/\S+/, " F"))).toEqual(["ran F CODEX_NON_INTERACTIVE=", "ran F CODEX_NON_INTERACTIVE=1"]);

  const fail = host("offline", { curl: "exit 22" }).run("claude");
  expect([fail.code, fail.out.trim()]).toEqual([1, "duckdock: could not download https://claude.ai/install.sh"]); // no "wget: not found"
  const neither = host("no-curl", {}).run("codex");
  expect([neither.code, neither.out.trim()]).toEqual([1, "duckdock: downloading needs curl or wget"]);
  const nobash = host("no-bash", { curl: "exit 0" }, 1000, ["bash"]).run("claude");
  expect([nobash.code, nobash.out.trim(), nobash.calls]).toEqual([1, "duckdock: Anthropic's installer needs bash", []]);
});

test("gh: the release archive, checked against the release's checksums, into ~/.local/bin; a bad checksum installs nothing", () => {
  const files = join(dir, "release");
  mkdirSync(join(files, "gh_9.9.9_linux_amd64/bin"), { recursive: true });
  writeFileSync(join(files, "gh_9.9.9_linux_amd64/bin/gh"), '#!/bin/sh\necho "gh version 9.9.9"\n', { mode: 0o755 });
  Bun.spawnSync(["tar", "czf", "gh_9.9.9_linux_amd64.tar.gz", "gh_9.9.9_linux_amd64"], { cwd: files });
  const sum = new Bun.CryptoHasher("sha256").update(readFileSync(join(files, "gh_9.9.9_linux_amd64.tar.gz"))).digest("hex");
  // curl stand-in: the latest-release redirect, and -O downloads from the fixture dir.
  const curl = (sums: string) => `case "$*" in *-w*) printf %s https://github.com/cli/cli/releases/tag/v9.9.9 ;; *-fsSLO*) for u; do :; done; f=\${u##*/}; ` +
    `if [ "$f" = gh_9.9.9_checksums.txt ]; then printf '%s\\n' '${sums}' > "$f"; else cp "${files}/$f" .; fi ;; esac`;
  const good = host("gh-good", { curl: curl(`${sum}  gh_9.9.9_linux_amd64.tar.gz`) }).run("gh");
  expect(good.code).toBe(0);
  expect(good.out).toContain("gh version 9.9.9");
  expect(existsSync(join(good.home, ".local/bin/gh"))).toBe(true);

  const bad = host("gh-bad", { curl: curl(`${"0".repeat(64)}  gh_9.9.9_linux_amd64.tar.gz`) }).run("gh");
  expect(bad.code).not.toBe(0);
  expect(existsSync(join(bad.home, ".local/bin/gh"))).toBe(false);

  // The latest-release redirect didn't land on a tag (a changed page, a captive portal): no version, no guessing.
  const tagless = host("gh-notag", { curl: 'case "$*" in *-w*) printf %s https://github.com/cli/cli/releases ;; *) exit 22 ;; esac' }).run("gh");
  expect([tagless.code, tagless.out.trim()]).toEqual([1, "duckdock: could not find gh's latest release (got https://github.com/cli/cli/releases)"]);
});

test("after the install tab: hostd re-reads its PATH (refresh), then whether the tool is there", async () => {
  const asked: unknown[] = [];
  const client = (found: boolean) => ({ call: async (_h: string, _m: string, p: unknown) => (asked.push(p), { tools: { git: found ? { path: "/usr/bin/git", version: "2" } : null } } as unknown as HostStatus) }) as never;
  expect(await installDone(client(true), "box", "git", 0)).toBe("ok");
  expect(asked).toEqual([{ refresh: true }]);
  expect(await installDone(client(false), "box", "git", 0)).toBe("missing");
  expect(await installDone(client(false), "box", "git", 100)).toBe("fail");
  expect(await installDone(client(true), "box", "git", -1)).toBe("lost");
});

test("the TUI's install keys don't clash with each other or the login keys 1-4", () => {
  const keys = Object.values(INSTALL_KEYS);
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys.filter((k) => /^[1-4]$/.test(k))).toEqual([]);
  expect(Object.keys(INSTALL_KEYS).sort()).toEqual([...INSTALLABLE].sort());
});

test("through a csh login shell, as ssh hands the quoted line to it, the command runs the same", () => {
  const h = host("csh", { "apt-get": "", sudo: "" });
  const line = installCmd("git").map((a) => `'${a.replaceAll("'", `'\\''`)}'`).join(" "); // conn.ts terminalArgv's quoting
  for (const shell of ["csh", "tcsh"]) {
    const p = Bun.which(shell);
    if (!p) continue;
    if (!existsSync(join(h.bin, shell))) symlinkSync(p, join(h.bin, shell));
    rmSync(join(h.root, "calls"), { force: true });
    const r = Bun.spawnSync([shell, "-c", line], { env: { PATH: h.bin, HOME: join(h.root, "home") } });
    expect([shell, r.exitCode, readFileSync(join(h.root, "calls"), "utf8").trim().split("\n").at(-1)]).toEqual([shell, 0, "sudo sh -c apt-get update && apt-get install -y git"]);
  }
});

test("every command reaches the host's sh byte for byte through csh and tcsh", () => {
  const bin = join(dir, "argv-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "sh"), `#!/bin/sh\nshift\nprintf '%s' "$1" > "${dir}/script"\n`, { mode: 0o755 });
  for (const shell of ["csh", "tcsh"]) {
    const p = Bun.which(shell);
    if (!p) continue;
    for (const t of INSTALLABLE) {
      const line = installCmd(t).map((a) => `'${a.replaceAll("'", `'\\''`)}'`).join(" ");
      Bun.spawnSync([p, "-c", line], { env: { PATH: bin } });
      expect([shell, t, readFileSync(join(dir, "script"), "utf8")]).toEqual([shell, t, installCmd(t)[2]!]);
    }
  }
});

test("opencode: its v2 installer (bash), with a warning only when it replaces a v1", () => {
  const curl = (root: string) => `while [ $# -gt 0 ]; do [ "$1" = -o ] && o=$2; shift; done; echo 'echo "ran $0"' > "$o"; printf '%s\\n' "$*" >> ${root}/curl`;
  const over = host("oc-v1", { opencode: 'echo "1.19.3"', curl: curl(join(dir, "oc-v1")) }).run("opencode");
  expect(over.code).toBe(0);
  expect(over.out).toContain("duckdock: this replaces opencode 1.19.3 with v2. Once v2 has run, v1 can't open its sessions any more");
  expect(over.out).toMatch(/ran \S+/);
  expect(readFileSync(join(dir, "oc-v1", "calls"), "utf8")).toContain("curl -fsSL https://opencode.ai/v2/install -o ");
  const fresh = host("oc-new", { opencode: 'echo "opencode v2.0.32"', curl: curl(join(dir, "oc-new")) }).run("opencode");
  expect([fresh.code, fresh.out.includes("replaces")]).toEqual([0, false]);
  const nobash = host("oc-nobash", { curl: "exit 0" }, 1000, ["bash"]).run("opencode");
  expect([nobash.code, nobash.out.trim()]).toEqual([1, "duckdock: opencode's installer needs bash"]);
});
