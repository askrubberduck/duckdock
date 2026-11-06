import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { t } from "../i18n/index.ts";
import { until } from "../test-hostd.ts";
import { endLogins, freePort, hostForward, resetLoginsForTests } from "./hostlogin.ts";

// hostForward (a view's port, for the app's iframe): ssh stand-ins. One takes -L's local port as ssh would, and records
// its argv and pid per start.
const dir = mkdtempSync(join(tmpdir(), "dd-forward-"));
const sh = (name: string, body: string) => (writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 }), join(dir, name));
const tunnel = sh("ssh-forward", `printf '%s\\n' "$@" > "${dir}/args"
while [ $# -gt 0 ]; do [ "$1" = -L ] && p=\${2#127.0.0.1:} && p=\${p%%:*}; shift; done
echo "$$ $p" >> "${dir}/starts"
exec "${process.execPath}" -e "Bun.listen({ hostname: '127.0.0.1', port: $p, socket: { data() {} } }); setInterval(() => {}, 1e9)"`);
const was = process.env.DUCKDOCK_SSH;
process.env.DUCKDOCK_SSH = tunnel;
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  if (was === undefined) delete process.env.DUCKDOCK_SSH;
  else process.env.DUCKDOCK_SSH = was;
});
afterEach(async () => (await endLogins(), resetLoginsForTests()));
const starts = () => readFileSync(join(dir, "starts"), "utf8").trimEnd().split("\n").map((l) => l.split(" ").map(Number) as [number, number]);
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

test("a host's port forwarded here on the same number, one ssh -L per host and port while it is up; a client exiting closes it", async () => {
  rmSync(join(dir, "starts"), { force: true });
  const port = freePort();
  const [a, b] = await Promise.all([hostForward("box", port), hostForward("box", port)]);
  expect([a, b]).toEqual([port, port]);
  expect(readFileSync(join(dir, "args"), "utf8").trimEnd().split("\n").slice(-6)).toEqual(["-N", "-L", `127.0.0.1:${port}:127.0.0.1:${port}`, "-o", "ExitOnForwardFailure=yes", "box"]);
  expect(await hostForward("box", port)).toBe(port);
  expect(starts().length).toBe(1);

  const [pid] = starts()[0]!;
  process.kill(pid); // it died: the next open starts another
  await until(() => !alive(pid), 5000, "the tunnel to exit");
  await Bun.sleep(50);
  expect(await hostForward("box", port)).toBe(port);
  expect(starts().length).toBe(2);
  const [again] = starts()[1]!;
  await endLogins();
  expect(alive(again)).toBe(false);
}, 15000);

test("the port taken here: another one; ssh failing: why", async () => {
  rmSync(join(dir, "starts"), { force: true });
  const busy = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  try {
    const at = await hostForward("box", busy.port);
    expect(at).not.toBe(busy.port);
    expect(starts()[0]![1]).toBe(at);
  } finally {
    busy.stop(true);
  }
  process.env.DUCKDOCK_SSH = sh("ssh-fails", "echo 'Permission denied (publickey).' >&2; exit 255");
  try {
    await expect(hostForward("box", freePort())).rejects.toThrow(t("open.tunnelFailed", { host: "box", error: "Permission denied (publickey)." }));
  } finally {
    process.env.DUCKDOCK_SSH = tunnel;
  }
}, 15000);
