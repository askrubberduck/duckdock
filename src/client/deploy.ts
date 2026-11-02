import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { exitOf, runFile } from "../hostd/proc.ts";
import type { HostInfo } from "../protocol.ts";

// DUCKDOCK_SSH replaces the ssh command (e.g. "ssh -F /tmp/cfg"; tests point it at a local script).
export const ssh = () => [...(process.env.DUCKDOCK_SSH ?? "ssh").split(/\s+/).filter(Boolean), "-o", "BatchMode=yes", "-o", "ConnectTimeout=10"];
export const REMOTE_BIN = "~/.duckdock/bin/duckdock";
const TARGETS: Record<string, string> = { "Linux x86_64": "linux-x64", "Linux aarch64": "linux-arm64", "Darwin arm64": "darwin-arm64" };

async function run(argv: string[], timeoutMs: number, stdin?: Blob) {
  const { code, stdout, stderr } = await runFile(argv, { stdin, timeoutMs });
  if (code !== 0) throw new Error(`${argv.join(" ")}: ${stderr.trim() || (code === null ? `no answer in ${Math.round(timeoutMs / 1000)} s` : `exit ${code}`)}`);
  return stdout.trim();
}

// One-shot host.info through the remote bridge. stdin stays open until the reply: the bridge
// exits as soon as its stdin closes.
export async function info(alias: string): Promise<HostInfo> {
  const p = Bun.spawn([...ssh(), alias, REMOTE_BIN, "hostd", "--bridge"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  p.stdin.write('{"id":1,"method":"host.info","params":{}}\n');
  p.stdin.flush();
  let timedOut = false;
  const cap = setTimeout(() => ((timedOut = true), p.kill()), 30_000); // a host that accepts ssh but never answers
  let out = "";
  const read = (async () => {
    for await (const c of p.stdout.pipeThrough(new TextDecoderStream())) if ((out += c).includes("\n")) break;
  })();
  await Promise.race([read, exitOf(p).then(() => Bun.sleep(1000))]); // ssh gone with its stdout EOF lost
  clearTimeout(cap);
  try {
    p.stdin.end();
  } catch {} // ssh already gone
  if (!out.includes("\n")) throw new Error(`${alias}: ${timedOut ? "no reply from hostd in 30 s" : (await Promise.race([new Response(p.stderr).text(), Bun.sleep(1000).then(() => "")])).trim() || "no reply from hostd"}`);
  const m = JSON.parse(out.split("\n")[0]!);
  if (m.error) throw new Error(m.error.message);
  return m.result;
}

const STOP = " && { p=$(cat ~/.duckdock/hostd.pid 2>/dev/null) && kill $p 2>/dev/null && for i in $(seq 20); do kill -0 $p 2>/dev/null || break; sleep 0.25; done; true; }";

// Copies the matching build to ~/.duckdock/bin/duckdock. The binary is streamed over ssh (not scp)
// so DUCKDOCK_SSH covers every hop. Unless kill is false (the caller stops it with host.shutdown), a
// running old hostd is stopped via its pidfile
// (ponytail: stale pidfile after kill -9 could hit a reused pid of the same user; rare).
export async function deploy(alias: string, log: (s: string) => void = console.log, kill = true) {
  const uname = await run([...ssh(), alias, "uname", "-sm"], 30_000);
  const target = TARGETS[uname];
  if (!target) throw new Error(`${alias}: unsupported platform "${uname}"`);
  const exeDir = dirname(process.execPath); // .app: sidecar in Contents/MacOS, host builds in Contents/Resources; .deb: /usr/bin, /usr/lib/duckdock
  const builds = (name: string) => [join(exeDir, name), join(exeDir, "../Resources", name), join(exeDir, "../lib/duckdock", name), join(import.meta.dir, "../../dist", name)].flatMap((p) => [p, p + ".gz"]);
  // No host build next to it (brew, `bun run build`): a compiled duckdock deploys itself to hosts of its own platform.
  const self = Bun.main.includes("$bunfs") && target === `${process.platform}-${process.arch}` ? [process.execPath] : [];
  // The host build (src/hostd/entry.ts, no TUI) first: ~25 MB smaller than the full one.
  const bin = [...builds(`duckdock-host-${target}`), ...self, ...builds(`duckdock-${target}`)].find(existsSync);
  if (!bin) throw new Error(`no duckdock-host-${target} build found; run \`bun run dist\``);
  log(`${alias}: deploying ${bin}`);
  const upload = 60_000 + Bun.file(bin).size / 50; // at least ~50 KB/s, plus a minute
  const tmp = `${REMOTE_BIN}.tmp.$$`; // the remote shell's pid: two clients deploying at once don't share it
  await run(
    [...ssh(), alias, `mkdir -p ~/.duckdock/bin && ${bin.endsWith(".gz") ? "gunzip -c" : "cat"} > ${tmp} && chmod +x ${tmp} && mv ${tmp} ${REMOTE_BIN}${kill ? STOP : ""}`],
    upload,
    Bun.file(bin),
  );
  const { version, tools } = await info(alias);
  const missing = Object.entries(tools).filter(([, v]) => !v).map(([k]) => k);
  log(`${alias}: duckdock ${version}${missing.length ? `; missing: ${missing.join(", ")}` : ""}`);
}
