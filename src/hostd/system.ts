import { readFile } from "node:fs/promises";
import {
  availableParallelism,
  cpus,
  freemem,
  hostname,
  loadavg,
  networkInterfaces,
  release,
  totalmem,
  uptime,
} from "node:os";
import { type HostSystem, VERSION } from "../protocol.ts";
import { runFile } from "./proc.ts";

const startedAt = Date.now();
let osName: Promise<string> | undefined;

async function readOs(): Promise<string> {
  if (process.platform === "darwin") {
    const r = await runFile(["sw_vers", "-productVersion"], { timeoutMs: 5000 }).catch(() => null);
    return `macOS ${r?.stdout.trim() || release()}`;
  }
  const f = await readFile("/etc/os-release", "utf8").catch(() => "");
  return f.match(/^PRETTY_NAME="?([^"\n]*)"?$/m)?.[1] || process.platform;
}

// Linux counts reclaimable cache in MemAvailable; macOS's free pages alone look near zero, so its inactive and
// speculative pages (dropped on demand) count too.
async function available(): Promise<number> {
  if (process.platform === "linux") {
    const kb = (await readFile("/proc/meminfo", "utf8").catch(() => "")).match(/^MemAvailable:\s+(\d+) kB/m)?.[1];
    if (kb) return Number(kb) * 1024;
  }
  if (process.platform === "darwin") {
    const r = await runFile(["vm_stat"], { timeoutMs: 5000 }).catch(() => null);
    const page = Number(r?.stdout.match(/page size of (\d+) bytes/)?.[1]);
    const n = (k: string) => Number(r?.stdout.match(new RegExp(`^Pages ${k}:\\s+(\\d+)`, "m"))?.[1] ?? 0);
    if (page) return (n("free") + n("inactive") + n("speculative")) * page;
  }
  return freemem();
}

// Link-local IPv6 (fe80::) says nothing a reader can use; IPv4 sorts first.
const ips = () =>
  Object.entries(networkInterfaces())
    .flatMap(([iface, as]) =>
      (as ?? [])
        .filter((a) => !a.internal && !a.address.startsWith("fe80:"))
        .map((a) => ({ iface, address: a.address, v4: a.family === "IPv4" })),
    )
    .sort((a, b) => Number(b.v4) - Number(a.v4))
    .map(({ iface, address }) => ({ iface, address }));

export async function hostSystem(): Promise<HostSystem> {
  const [l1, l5, l15] = loadavg() as [number, number, number];
  return {
    hostname: hostname(),
    os: await (osName ??= readOs()),
    kernel: release(),
    arch: process.arch,
    cpus: availableParallelism(),
    cpuModel: cpus()[0]?.model.trim() ?? "",
    load: [l1, l5, l15],
    memTotal: totalmem(),
    memAvailable: await available(),
    uptimeS: Math.round(uptime()),
    ips: ips(),
    hostd: { version: VERSION, pid: process.pid, startedAt },
  };
}
