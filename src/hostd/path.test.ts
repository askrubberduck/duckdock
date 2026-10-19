import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownHome, stopHostd } from "../test-hostd.ts";

// hostd started the way a client starts it (`duckdock hostd --bridge` over ssh: a bare PATH, no login shell) finds
// an agent only the login shell's PATH has, and runs it. Bun resolves executables against the PATH a process
// started with, so this goes through a real start, not loginPath alone.
test("hostd started over a bare ssh PATH finds agents on the login shell's PATH", async () => {
  const dir = mkdtempSync(join(tmpdir(), "duckdock-path-"));
  const bin = join(dir, "agentbin"), home = ownHome(join(dir, "home")), sh = join(dir, "loginsh");
  require("node:fs").mkdirSync(bin);
  writeFileSync(join(bin, "claude"), '#!/bin/sh\necho "9.9.9 (Claude Code)"\n');
  writeFileSync(sh, `#!/bin/sh\necho "welcome banner"\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`);
  for (const f of [join(bin, "claude"), sh]) chmodSync(f, 0o755);
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "../main.ts"), "hostd", "--bridge"], {
    env: { HOME: process.env.HOME, DUCKDOCK_HOME: home, PATH: "/usr/bin:/bin", SHELL: sh },
    stdin: "pipe", stdout: "pipe", stderr: "ignore",
  });
  try {
    p.stdin.write('{"id":1,"method":"host.status","params":{}}\n');
    p.stdin.flush();
    let out = "";
    for await (const c of p.stdout) if ((out += new TextDecoder().decode(c)).includes("\n")) break;
    const st = JSON.parse(out).result;
    expect(st.tools.claude).toEqual({ path: join(bin, "claude"), version: "9.9.9 (Claude Code)" });
    expect(st.tools.git?.path).toBe("/usr/bin/git"); // the bare PATH's entries stay
  } finally {
    p.stdin.write('{"id":2,"method":"host.shutdown","params":{"force":true}}\n');
    p.stdin.end();
    await p.exited;
    await Bun.sleep(300);
    await stopHostd(home); // the bridge started it; shutdown above may not have run
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

// An install into a dir the login shell's PATH only gains afterwards (claude's ~/.local/bin, opencode's own dir): a
// host.status refresh re-reads that PATH and finds the tool, with no hostd restart. Bun resolves bare names against
// the PATH it started with, so this only passes when the lookup is given the current one.
test("host.status refresh: a tool installed into a dir new to the login PATH is found without restarting hostd", async () => {
  const dir = mkdtempSync(join(tmpdir(), "duckdock-path-"));
  const bin = join(dir, "newbin"), home = ownHome(join(dir, "home")), sh = join(dir, "loginsh"), marker = join(dir, "installed");
  require("node:fs").mkdirSync(bin);
  writeFileSync(join(bin, "codex"), '#!/bin/sh\necho "codex-cli 9.9.9"\n');
  writeFileSync(sh, `#!/bin/sh\nPATH=/usr/bin:/bin; [ -f ${marker} ] && PATH=${bin}:$PATH; eval "$2"\n`);
  for (const f of [join(bin, "codex"), sh]) chmodSync(f, 0o755);
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "../main.ts"), "hostd", "--bridge"], {
    env: { HOME: home, DUCKDOCK_HOME: home, PATH: "/usr/bin:/bin", SHELL: sh },
    stdin: "pipe", stdout: "pipe", stderr: "ignore",
  });
  const reader = p.stdout.getReader();
  let buf = "";
  const ask = async (id: number, params: object = {}) => {
    p.stdin.write(`{"id":${id},"method":"host.status","params":${JSON.stringify(params)}}\n`);
    p.stdin.flush();
    for (;;) {
      const line = buf.split("\n").find((l) => l.includes(`"id":${id}`));
      if (line) return JSON.parse(line).result;
      buf += new TextDecoder().decode((await reader.read()).value);
    }
  };
  try {
    expect((await ask(1)).tools.codex).toBeNull();
    writeFileSync(marker, ""); // the install: the login shell's PATH now has the dir
    expect((await ask(2)).tools.codex).toBeNull(); // a plain status doesn't re-read it
    expect((await ask(3, { refresh: true })).tools.codex).toEqual({ path: join(bin, "codex"), version: "codex-cli 9.9.9" });
  } finally {
    p.stdin.write('{"id":9,"method":"host.shutdown","params":{"force":true}}\n');
    p.stdin.end();
    await p.exited;
    await Bun.sleep(300);
    await stopHostd(home); // the bridge started it; shutdown above may not have run
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
