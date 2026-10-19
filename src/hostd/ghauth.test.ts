import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownHome, stopHostd } from "../test-hostd.ts";

// host.status reports gh's github.com login from a real hostd start, with a gh stand-in on the login shell's PATH
// that answers `auth status --json` as gh does (state, account, token source; never a token).
test("host.status: gh logged in or not, asked without --show-token, cached 60 s unless refreshed, bounded, old gh named", async () => {
  const dir = mkdtempSync(join(tmpdir(), "duckdock-ghauth-"));
  const bin = join(dir, "bin"), home = ownHome(join(dir, "home")), sh = join(dir, "loginsh");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$1" in --version) echo "gh version 2.102.0 (2026-09-30)"; exit 0;; esac
printf '%s\\n' "$*" >> "${dir}/gh.calls"
[ -f "${dir}/slow" ] && sleep 20
[ -f "${dir}/old" ] && echo "unknown flag: --json" >&2 && exit 1
[ -f "${dir}/bad-token" ] && printf 'error\\t\\tGH_TOKEN\\n' && exit 0
[ -f "${dir}/logged-in" ] && printf 'success\\toctocat\\tkeyring\\n'
exit 0
`);
  writeFileSync(sh, `#!/bin/sh\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`);
  for (const f of [join(bin, "gh"), sh]) chmodSync(f, 0o755);
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "../main.ts"), "hostd", "--bridge"], {
    env: { HOME: process.env.HOME, DUCKDOCK_HOME: home, PATH: "/usr/bin:/bin", SHELL: sh },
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
    const out = await ask(1);
    expect(out.gh).toMatchObject({ auth: "missing" });
    writeFileSync(join(dir, "logged-in"), "");
    expect((await ask(2)).gh).toMatchObject({ auth: "missing" }); // cached
    expect((await ask(3, { refresh: true })).gh).toEqual({ auth: "ok", detail: "octocat", info: [["version", "gh version 2.102.0 (2026-09-30)"], ["account", "octocat"], ["credentials", "keyring"]] });
    writeFileSync(join(dir, "bad-token"), "");
    expect((await ask(4, { refresh: true })).gh).toMatchObject({ auth: "missing", detail: "token: error" });
    writeFileSync(join(dir, "old"), "");
    expect((await ask(5, { refresh: true })).gh).toMatchObject({ auth: "unknown", detail: "gh auth status failed (needs a gh with --json)" });
    rmSync(join(dir, "old"));
    writeFileSync(join(dir, "slow"), "");
    const t0 = Date.now();
    expect((await ask(6, { refresh: true })).gh).toMatchObject({ auth: "unknown", detail: "gh auth status timed out" });
    expect(Date.now() - t0).toBeLessThan(9000);
    const calls = readFileSync(join(dir, "gh.calls"), "utf8").trim().split("\n");
    expect(calls.length).toBe(5);
    expect(calls.every((c) => c.startsWith("auth status --active --hostname github.com --json hosts --jq") && !c.includes("--show-token"))).toBe(true);
  } finally {
    p.stdin.write('{"id":9,"method":"host.shutdown","params":{"force":true}}\n');
    p.stdin.end();
    await p.exited;
    await Bun.sleep(300);
    await stopHostd(home); // the bridge started it; shutdown above may not have run
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
