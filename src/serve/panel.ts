// Where the remote panel (serve --remote) runs, a setting of the client's (prefs "remoteAt"): this machine, or one
// connected host that stays up when a MacBook sleeps. Settings › Devices and the TUI's /devices go through here: on a
// host each is `duckdock remote … --json` over ssh, run by the full build deployed beside its hostd (PANEL).
// move checks the target first and refuses with every missing thing; then the new one takes the devices (and, on a host,
// the client's prefs, hosts and trackers) and starts if the old one ran; only then is the old one handed over (its
// phones told the new origin) and stopped. A failed start stops the new one again: never half-moved.
import { readFileSync } from "node:fs";
import { buildFor, ssh, TARGETS, upload } from "../client/deploy.ts";
import { readHosts } from "../client/hosts.ts";
import { readPrefs, readRemote, TRACKERS, writePrefs } from "../client/prefs.ts";
import { runFile } from "../hostd/proc.ts";
import { type Device, node, noHttps, openDevices, tailscale } from "./devices.ts";
import { type Bundle, exportDevices, give, issue, type RemoteStatus, remoteStatus, setRemote, take } from "./remote-cli.ts";
import type { Issued } from "./wire.ts";

// ponytail: deployed on each move only; a newer client build reaches a host's panel at the next move.
export const PANEL = "~/.duckdock/bin/duckdock-panel";
// One command on a host (sh -c there), stdin given; out: stdout, else why it failed.
export type Run = (alias: string, cmd: string, stdin?: string | Blob, timeoutMs?: number) => Promise<{ ok: boolean; out: string }>;
const sshRun: Run = async (alias, cmd, stdin, timeoutMs = 60_000) => {
  const r = await runFile([...ssh(), alias, cmd], { stdin, timeoutMs });
  return { ok: r.code === 0, out: (r.code === 0 ? r.stdout : r.stderr.trim().split("\n").at(-1) || (r.code === null ? "no answer" : `exit ${r.code}`)).trim() };
};
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
// tailscale on a host: PATH's, else the Mac app's (its binary is the CLI only with TERM set).
const TS = `T=$(command -v tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale); TERM=\${TERM:-dumb} "$T"`;
export type Moved = { missing: string[]; status?: RemoteStatus };

export function panel(run: Run = sshRun, deploy = deployPanel, build = (target: string) => buildFor(target, false)) {
  const on = async (alias: string, args: string, stdin?: string) => {
    const r = await run(alias, `${PANEL} remote ${args}`, stdin);
    if (!r.ok) throw new Error(`${alias}: ${r.out}`);
    return r.out;
  };
  const json = async <T>(alias: string, args: string, stdin?: string) => JSON.parse(await on(alias, args, stdin)) as T;
  const at = () => readRemote().at ?? "local";
  // The machine's side: this one in-process, a host through its panel binary.
  const side = (m: string) => m === "local"
    ? {
        status: async () => remoteStatus(),
        setOn: async (v: boolean) => setRemote(v),
        export: async () => exportDevices(),
        take: async (b: Bundle, v: boolean) => take(b, v),
        give: (origin: string) => give(origin),
      }
    : {
        status: () => json<RemoteStatus>(m, "status --json"),
        setOn: (v: boolean) => json<RemoteStatus>(m, `${v ? "enable" : "disable"} --json`),
        export: () => on(m, "export"),
        take: (b: Bundle, v: boolean) => json<RemoteStatus>(m, `take${v ? " --on" : ""}`, JSON.stringify(b)),
        give: (origin: string) => json<RemoteStatus>(m, `give ${q(origin)}`),
      };

  // What the target lacks to run the panel (none: it can), and its origin, its platform for a host.
  async function check(to: string): Promise<{ missing: string[]; origin?: string; target?: string }> {
    if (to === "local") {
      if (process.env.DUCKDOCK_MOCK) return { missing: [], origin: node().origin };
      const why = noHttps(tailscale("status", "--json").out), origin = node().origin;
      return { missing: [why, !why && !origin && "no tailnet address: is Tailscale up?"].filter((x): x is string => !!x), origin };
    }
    if (!readHosts().includes(to)) return { missing: [`${to} is not one of the hosts`] };
    const others = readHosts().filter((h) => h !== to);
    const [uname, ts, svc, ...reach] = await Promise.all([
      run(to, "uname -sm"),
      run(to, `${TS} status --json`),
      run(to, `[ "$(uname -s)" != Linux ] || { systemctl --user show-environment >/dev/null && loginctl show-user "$(id -un)" -p Linger --value; }`),
      ...others.map((h) => run(to, `ssh -o BatchMode=yes -o ConnectTimeout=10 ${q(h)} true`, undefined, 30_000)),
    ]);
    if (!uname.ok) return { missing: [`${to}: ${uname.out}`] };
    const target = TARGETS[uname.out], missing: string[] = [];
    if (!target) missing.push(`unsupported platform "${uname.out}"`);
    else if (!build(target)) missing.push(`no duckdock-${target} build here to deploy (bun run dist)`);
    let origin: string | undefined;
    if (!ts.ok) missing.push(`Tailscale: ${ts.out || "not installed"}`);
    else {
      const no = noHttps(ts.out);
      if (no) missing.push(no);
      try { const n = JSON.parse(ts.out)?.Self?.DNSName; if (typeof n === "string" && n) origin = `https://${n.replace(/\.$/, "")}`; } catch {}
      if (!no && !origin) missing.push("no tailnet address: is Tailscale up there?");
    }
    if (target?.startsWith("linux")) {
      if (!svc.ok) missing.push(`systemd --user: ${svc.out || "not available"}`);
      else if (svc.out !== "yes") missing.push(`lingering is off, the panel would stop at logout: run loginctl enable-linger`);
    }
    reach.forEach((r, i) => !r.ok && missing.push(`ssh to ${others[i]}: ${r.out}`));
    return { missing, origin, target };
  }

  return {
    at,
    check,
    status: async (): Promise<RemoteStatus> => ({ ...(await side(at()).status()), at: at() }),
    setOn: async (v: boolean): Promise<RemoteStatus> => ({ ...(await side(at()).setOn(v)), at: at() }),
    pair: (name: string): Promise<Issued> => (at() === "local" ? Promise.resolve(issue(name)) : json<Issued>(at(), `pair ${q(name.slice(0, 64))} --json`)),
    list: (): Promise<Device[]> => {
      if (at() !== "local") return json<Device[]>(at(), "devices --json");
      const d = openDevices();
      try { return Promise.resolve(d.list()); } finally { d.close(); }
    },
    revoke: async (id: string) => {
      if (!/^[0-9a-f]{1,64}$/.test(id)) throw new Error(`no device ${id}`);
      if (at() !== "local") return void (await on(at(), `revoke ${id}`));
      const d = openDevices();
      try { if (!d.revoke(id)) throw new Error(`no device ${id}`); } finally { d.close(); }
    },
    async move(to: string, log: (s: string) => void = () => {}): Promise<Moved> {
      const from = at();
      if (to === from) return { missing: [], status: { ...(await side(to).status()), at: to } };
      log(`checking ${to}`);
      const c = await check(to);
      if (c.missing.length) return { missing: c.missing };
      const was = await side(from).status(), devices = await side(from).export();
      if (to !== "local") await deploy(to, c.target!, log);
      const b: Bundle = to === "local" ? { devices } : {
        devices,
        // The client's prefs, but where its own panel runs; the login that may pair stays this one's owner's (a host may
        // be a tagged node's).
        prefs: { ...Object.fromEntries(Object.entries(readPrefs()).filter(([k]) => !/^remote(At|Origin|MovedTo)$/.test(k))), remoteLogin: node().login ?? null },
        hosts: readHosts().filter((h) => h !== to),
        trackers: (() => { try { return readFileSync(TRACKERS, "utf8"); } catch { return undefined; } })(),
      };
      log(`starting it on ${to}`);
      let status: RemoteStatus;
      try {
        status = await side(to).take(b, was.on);
        log(`stopping it on ${from}`);
        await side(from).give(c.origin ?? "");
      } catch (e) {
        await side(to).setOn(false).catch(() => {});
        throw e;
      }
      writePrefs({ remoteAt: to === "local" ? null : to });
      return { missing: [], status: { ...status, at: to } };
    },
  };
}
export type Panel = ReturnType<typeof panel>;

// The full build (serve --remote and its web app) to PANEL on the host.
async function deployPanel(alias: string, target: string, log: (s: string) => void = () => {}) {
  const bin = buildFor(target, false)!;
  log(`${alias}: deploying ${bin}`);
  await upload(alias, bin, PANEL);
}
