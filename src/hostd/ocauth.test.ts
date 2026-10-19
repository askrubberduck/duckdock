import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NEEDS_V2 } from "../protocol.ts";
import { ownHome, stopHostd } from "../test-hostd.ts";

// host.status reports opencode's sign-in from a real hostd start, with an opencode stand-in on the login shell's PATH:
// a v1 is named as too old (and not asked), a v2 is asked with --standalone (a plain `auth list` would start opencode's
// background server and leave it running) for its JSON listing.
test("host.status: opencode v1 needs v2; v2's auth list asked standalone, as JSON", async () => {
  const dir = mkdtempSync(join(tmpdir(), "duckdock-ocauth-"));
  const bin = join(dir, "bin"), home = ownHome(join(dir, "home")), sh = join(dir, "loginsh");
  mkdirSync(bin);
  writeFileSync(join(dir, "version"), "1.19.3");
  writeFileSync(join(bin, "opencode"), `#!/bin/sh
case "$1" in --version) cat "${dir}/version"; exit 0;; esac
printf '%s\\n' "$*" >> "${dir}/calls"
echo '[{"id":"anthropic","name":"Anthropic","connections":[{"type":"env","name":"ANTHROPIC_API_KEY"}]}]'
`);
  writeFileSync(sh, `#!/bin/sh\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`);
  for (const f of [join(bin, "opencode"), sh]) chmodSync(f, 0o755);
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "../main.ts"), "hostd", "--bridge"], {
    env: { HOME: process.env.HOME, DUCKDOCK_HOME: home, PATH: "/usr/bin:/bin", SHELL: sh },
    stdin: "pipe", stdout: "pipe", stderr: "ignore",
  });
  const reader = p.stdout.getReader();
  let buf = "";
  const ask = async (id: number) => {
    p.stdin.write(`{"id":${id},"method":"host.status","params":{}}\n`);
    p.stdin.flush();
    for (;;) {
      const line = buf.split("\n").find((l) => l.includes(`"id":${id}`));
      if (line) return JSON.parse(line).result;
      buf += new TextDecoder().decode((await reader.read()).value);
    }
  };
  try {
    expect((await ask(1)).agents.opencode).toMatchObject({ auth: "unknown", detail: NEEDS_V2("1.19.3") });
    writeFileSync(join(dir, "version"), "opencode v2.0.32");
    expect((await ask(2)).agents.opencode).toMatchObject({ auth: "ok", detail: "Anthropic", info: [["version", "opencode v2.0.32"], ["credentials", "0"], ["envKeys", "1"]] });
    expect(readFileSync(join(dir, "calls"), "utf8").trim().split("\n")).toEqual(["auth list --standalone --format json"]);
  } finally {
    p.stdin.write('{"id":9,"method":"host.shutdown","params":{"force":true}}\n');
    p.stdin.end();
    await p.exited;
    await Bun.sleep(300);
    await stopHostd(home); // the bridge started it; shutdown above may not have run
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
