import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bridge } from "./hostd-harness.ts";

// host.status reports gh's github.com login from a real hostd start, with a gh stand-in on the login shell's PATH
// that answers `auth status --json` as gh does (state, account, token source; never a token).
test("host.status: gh logged in or not, asked without --show-token, cached 60 s unless refreshed, bounded, old gh named", async () => {
  const dir = mkdtempSync(join(tmpdir(), "duckdock-ghauth-"));
  const bin = join(dir, "bin"),
    sh = join(dir, "loginsh");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh
case "$1" in --version) echo "gh version 2.102.0 (2026-09-30)"; exit 0;; esac
printf '%s\\n' "$*" >> "${dir}/gh.calls"
[ -f "${dir}/slow" ] && sleep 20
[ -f "${dir}/old" ] && echo "unknown flag: --json" >&2 && exit 1
[ -f "${dir}/bad-token" ] && printf 'error\\t\\tGH_TOKEN\\n' && exit 0
[ -f "${dir}/logged-in" ] && printf 'success\\toctocat\\tkeyring\\n'
exit 0
`,
  );
  writeFileSync(sh, `#!/bin/sh\nPATH=${bin}:/usr/bin:/bin; eval "$2"\n`);
  for (const f of [join(bin, "gh"), sh]) chmodSync(f, 0o755);
  const b = bridge(dir, { SHELL: sh });
  try {
    const out = await b.ask("host.status");
    expect(out.gh).toMatchObject({ auth: "missing" });
    writeFileSync(join(dir, "logged-in"), "");
    expect((await b.ask("host.status")).gh).toMatchObject({ auth: "missing" }); // cached
    expect((await b.ask("host.status", { refresh: true })).gh).toEqual({
      auth: "ok",
      detail: "octocat",
      info: [
        ["version", "gh version 2.102.0 (2026-09-30)"],
        ["account", "octocat"],
        ["credentials", "keyring"],
      ],
    });
    writeFileSync(join(dir, "bad-token"), "");
    expect((await b.ask("host.status", { refresh: true })).gh).toMatchObject({
      auth: "missing",
      detail: "token: error",
    });
    writeFileSync(join(dir, "old"), "");
    expect((await b.ask("host.status", { refresh: true })).gh).toMatchObject({
      auth: "unknown",
      detail: "gh auth status failed (needs a gh with --json)",
    });
    rmSync(join(dir, "old"));
    writeFileSync(join(dir, "slow"), "");
    const t0 = Date.now();
    expect((await b.ask("host.status", { refresh: true })).gh).toMatchObject({
      auth: "unknown",
      detail: "gh auth status timed out",
    });
    expect(Date.now() - t0).toBeLessThan(9000);
    const calls = readFileSync(join(dir, "gh.calls"), "utf8").trim().split("\n");
    expect(calls.length).toBe(5);
    expect(
      calls.every(
        (c) =>
          c.startsWith("auth status --active --hostname github.com --json hosts --jq") && !c.includes("--show-token"),
      ),
    ).toBe(true);
  } finally {
    await b.stop();
  }
}, 30_000);
