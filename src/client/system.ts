import { t } from "../i18n/index.ts";
import type { HostSystem } from "../protocol.ts";

const gb = (n: number) => `${(n / 2 ** 30).toFixed(1)} GB`;
function since(s: number) {
  const d = Math.floor(s / 86400),
    h = Math.floor((s % 86400) / 3600),
    m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

// host.system as label/value rows, for the app's System section and the TUI's host popup.
export function systemRows(s: HostSystem, now = Date.now()): [string, string][] {
  const used = s.memTotal - s.memAvailable;
  return [
    [t("settings.sys.host"), s.hostname],
    ...s.ips.map(({ iface, address }): [string, string] => [`IP · ${iface}`, address]),
    [t("settings.sys.os"), `${s.os} · ${s.arch} · ${s.kernel}`],
    [t("settings.sys.cpu"), `${s.cpus} × ${s.cpuModel}`],
    [
      t("settings.sys.load"),
      `${s.load.map((x) => x.toFixed(2)).join(" · ")}  (${Math.round((s.load[0] / s.cpus) * 100)}%)`,
    ],
    [t("settings.sys.mem"), `${gb(used)} / ${gb(s.memTotal)}  (${Math.round((used / s.memTotal) * 100)}%)`],
    [t("settings.sys.uptime"), since(s.uptimeS)],
    ["hostd", `${s.hostd.version} · pid ${s.hostd.pid} · ${since((now - s.hostd.startedAt) / 1000)}`],
  ];
}
