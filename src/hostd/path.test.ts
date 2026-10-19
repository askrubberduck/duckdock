import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// hostd started the way a client starts it (`duckdock hostd --bridge` over ssh: a bare PATH, no login shell) finds
// an agent only the login shell's PATH has, and runs it. Bun resolves executables against the PATH a process
// started with, so this goes through a real start, not loginPath alone.
test("hostd started over a bare ssh PATH finds agents on the login shell's PATH", async () => {
  const dir = mkdtempSync(join(tmpdir(), "duckdock-path-"));
  const bin = join(dir, "agentbin"), home = join(dir, "home"), sh = join(dir, "loginsh");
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
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
