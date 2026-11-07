// `bun scripts/dev-stop-check.ts app|tui [fast]`: runs a dev script from .duckdock/settings.toml as hostd does (login
// shell, own process group), stops it as Stop does (SIGTERM to the group, SIGKILL after 5 s), then reports whether its
// tmp/home hostd (and the tui's TUI) outlived it. fast: Stop 0.3 s after start, before the TUI is up. Exit 1 on a leak.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const [name, mode] = process.argv.slice(2) as [string, string?];
const cmd = Bun.TOML.parse(readFileSync(".duckdock/settings.toml", "utf8")) as {
  scripts: { run: Record<string, { command: string }> };
};
const command = cmd.scripts.run[name]?.command;
if (!command || !["app", "tui"].includes(name)) throw new Error("usage: bun scripts/dev-stop-check.ts app|tui [fast]");
const alive = (p: number) => {
  try {
    return process.kill(p, 0);
  } catch {
    return false;
  }
};
const pid = (f: string) => {
  try {
    return Number(readFileSync(`tmp/home/${f}.pid`, "utf8"));
  } catch {
    return 0;
  }
};
const hostdBefore = pid("hostd");
if (hostdBefore && alive(hostdBefore)) throw new Error(`stale hostd ${hostdBefore} already runs on tmp/home`);

const child = spawn(process.env.SHELL || "/bin/sh", ["-lc", command], { detached: true, stdio: "ignore" });
if (mode === "fast") await Bun.sleep(300);
else for (let i = 0; i < 300 && !(pid("hostd") && (name === "app" || pid("tui"))); i++) await Bun.sleep(200);
const hostd = pid("hostd"),
  tui = name === "tui" ? pid("tui") : 0;
console.log(
  `${name}${mode ? ` ${mode}` : ""}: up: hostd ${hostd || "-"}${name === "tui" ? `, tui ${tui || "-"}` : ""}`,
);

process.kill(-child.pid!, "SIGTERM");
const t = Date.now();
while (alive(child.pid!) && Date.now() - t < 5000) await Bun.sleep(100);
try {
  process.kill(-child.pid!, "SIGKILL");
} catch {}
await Bun.sleep(8000); // a TUI still launching at Stop would have started its hostd by now
const left = [pid("hostd"), pid("tui"), hostd, tui].filter((p) => p && alive(p));
console.log(
  `${name}${mode ? ` ${mode}` : ""}: stopped: ${left.length ? `LEAK ${[...new Set(left)].join(" ")}` : "nothing left"}`,
);
// Terminal may run the TUI command any time later; it starts the TUI only by taking tui.go.
const late = existsSync("tmp/home/tui.go");
if (late) console.log(`${name}: tui.go left: a late Terminal launch would start a TUI`);
const never = mode !== "fast" && !hostd;
if (never) console.log(`${name}: hostd never started`);
process.exit(left.length || late || never ? 1 : 0);
