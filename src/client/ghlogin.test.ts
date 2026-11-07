import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exitOf } from "../hostd/proc.ts";
import { hostLogin, loginLimits } from "./hostlogin.ts";
import { loginCmd } from "./native.ts";
import { until } from "../test-hostd.ts";

// The GitHub login as the app runs it on a remote host: loginCmd("gh") through the relay, in a PTY, over an ssh
// stand-in that runs the remote command line with sh.
const dir = mkdtempSync(join(tmpdir(), "dd-ghlogin-"));
const sh = (name: string, body: string) => (
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 }),
  join(dir, name)
);
const was = process.env.DUCKDOCK_SSH;
process.env.DUCKDOCK_SSH = sh("ssh", `export HOME="${dir}"\nfor a; do :; done\nsh -c "$a"`); // the login's shims go under ~/.duckdock
// gh stand-in: records its calls. `auth login --web` shows a device code, waits for Enter, opens the device page
// with $GH_BROWSER (before $BROWSER, as gh does), then polls for the user's approval (no callback: device flow).
const gh = sh(
  "gh",
  `printf '%s\\n' "$*" >> "${dir}/gh.calls"
echo "! First copy your one-time code: ABCD-1234"
printf 'Press Enter to open https://github.com/login/device in your browser... '
read x
"\${GH_BROWSER:-$BROWSER}" https://github.com/login/device
for i in 1 2 3 4 5 6 7 8 9 10; do [ -f "${dir}/approved" ] && exit 0; sleep 0.2; done
echo "authorization timed out"; exit 1`,
);
// The user's browser: records the URL and approves the device.
const browser = {
  id: "fake",
  name: "Fake",
  exe: sh("browser", `for u; do :; done\necho "$u" > "${dir}/browser.url"\ntouch "${dir}/approved"\nexec sleep 30`),
  profile: "once" as const,
};
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  if (was === undefined) delete process.env.DUCKDOCK_SSH;
  else process.env.DUCKDOCK_SSH = was;
});

// pause: how long the user takes to press Enter at gh's prompt.
async function login(withBrowser: boolean, pause = 0) {
  for (const f of ["gh.calls", "browser.url", "approved"]) rmSync(join(dir, f), { force: true });
  let out = "";
  const r = hostLogin(
    "box",
    loginCmd("gh", gh),
    (b) => void (out += Buffer.from(b).toString()),
    withBrowser ? browser : null,
  );
  // A host where GH_BROWSER is set to something else: the login's own wins.
  const p = Bun.spawn(r.argv, {
    env: { ...process.env, GH_BROWSER: "/bin/false" },
    terminal: { cols: 200, rows: 24, data: (_, b) => r.data(b) },
  });
  await until(() => out.includes("Press Enter"), 5000, "gh's prompt");
  await Bun.sleep(pause);
  const early = existsSync(join(dir, "browser.url"));
  p.terminal!.write("\r");
  const code = await exitOf(p);
  await r.close();
  return { code, out, early, calls: readFileSync(join(dir, "gh.calls"), "utf8").trim().split("\n") };
}

test("GitHub login: the device page opens through the relay, the code stays visible, nothing runs after it", async () => {
  const { code, out, calls } = await login(true);
  expect(code).toBe(0);
  expect(readFileSync(join(dir, "browser.url"), "utf8").trim()).toBe("https://github.com/login/device");
  expect(out).toContain("ABCD-1234");
  expect(out).not.toContain("1337;Duckdock");
  expect(calls).toEqual(["auth login --web --git-protocol https --hostname github.com"]); // git: gh's own question decides
}, 15000);

// gh polls for the device only after its Enter: a page opened before (the printed-URL fallback did, 3 s in) got
// approved while gh sat on its prompt, and the tab showed nothing more until something was typed.
test("GitHub login: the page waits for gh's Enter, however long that takes", async () => {
  const { code, early } = await login(true, loginLimits.fallbackMs + 1000);
  expect(early).toBe(false);
  expect(code).toBe(0);
  expect(readFileSync(join(dir, "browser.url"), "utf8").trim()).toBe("https://github.com/login/device");
}, 15000);

test("GitHub login that fails", async () => {
  const { code, out, calls } = await login(false); // nobody approves the device
  expect(code).toBe(1);
  expect(out).toContain("https://github.com/login/device"); // gh's own prompt
  expect(out).not.toContain("duckdock");
  expect(existsSync(join(dir, "approved"))).toBe(false);
  expect(calls).toEqual(["auth login --web --git-protocol https --hostname github.com"]);
}, 15000);
