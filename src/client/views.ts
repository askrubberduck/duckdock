// Views (protocol.ts ViewSettings) as clients follow them, for their toasts: an item's build that ended since the
// last list this client saw it in (building, then ready or failed), and the state of the builds this client started in
// a workspace (hostd tells no client of those).
import type { FactoryItem, ViewState } from "../protocol.ts";

const seen = new Map<string, ViewState["state"]>(); // by host/project/key/name
export function viewsEnded(host: string, items: FactoryItem[]): { item: FactoryItem; v: ViewState }[] {
  const out: { item: FactoryItem; v: ViewState }[] = [];
  for (const i of items) for (const v of i.views ?? []) {
    const k = `${host}/${i.project}/${i.key}/${v.name}`, was = seen.get(k);
    seen.set(k, v.state);
    if (was === "building" && v.state !== "building") out.push({ item: i, v });
  }
  return out;
}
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
