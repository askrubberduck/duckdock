// Views (protocol.ts ViewSettings) as clients follow them, for their toasts: an item's build that ended since the
// last list this client saw it in (building, then ready or failed), and the state of the builds this client started in
// a workspace (hostd tells no client of those). Every factory.list a client reads goes through feed; onEnd hears the
// ends (the views lab on).
import type { FactoryItem, ViewState } from "../protocol.ts";

const seen = new Map<string, ViewState["state"]>(); // by host/project/key/name
let onEnd: ((host: string, item: FactoryItem, v: ViewState) => void) | null = null;
export const onViewEnd = (f: typeof onEnd) => void (onEnd = f);
export function feed(host: string, items: FactoryItem[]) {
  for (const i of items) for (const v of i.views ?? []) {
    const k = `${host}/${i.project}/${i.key}/${v.name}`, was = seen.get(k);
    seen.set(k, v.state);
    if (was === "building" && v.state !== "building") onEnd?.(host, i, v);
  }
}
// What to read again while nothing else lists them: each host's projects with a build under way as last seen.
export const buildingIn = () => [...new Set([...seen].filter(([, s]) => s === "building").map(([k]) => k.split("/").slice(0, 2).join("/")))]
  .map((x) => ({ host: x.slice(0, x.indexOf("/")), project: x.slice(x.indexOf("/") + 1) }));
// A workspace's view, by host/workspace/name: building while this client's call runs, then how it ended (a view.run's
// failed state, or the call failing: failed).
const mine = new Map<string, ViewState["state"]>();
export const mineOf = (host: string, ws: string, name: string) => mine.get(`${host}/${ws}/${name}`);
export function track<T>(host: string, ws: string, name: string, p: Promise<T>, changed: () => void = () => {}): Promise<T> {
  const k = `${host}/${ws}/${name}`;
  mine.set(k, "building");
  changed();
  return p.then((x) => (mine.set(k, (x as { state?: string } | undefined)?.state === "failed" ? "failed" : "ready"), changed(), x), (e) => (mine.set(k, "failed"), changed(), Promise.reject(e)));
}
// A failure's log, its last line for a toast.
export const lastLine = (log = "") => log.trim().split("\n").at(-1) ?? "";
