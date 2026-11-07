// The status line's notices (the store's, oldest first; it expires info and ok itself): the newest error until esc
// dismisses it (older errors count as replaced), else the newest info or ok. Each also goes to the activity log (@).
import { dismiss, state, type Notice } from "../client/store.ts";

// ponytail: never pruned, one id per notice ever shown.
const logged = new Set<number>();
export const label = (n: Notice) => `${n.level === "error" ? "✕ " : ""}${n.text}${n.count > 1 ? ` ×${n.count}` : ""}`;

// On each store change: notices not logged yet into the log (a repeat only counts up, it is not logged again).
export function take(log: (text: string) => void) {
  for (const n of state.notices) if (!logged.has(n.id)) (logged.add(n.id), log(label(n)));
}

// What the status line shows; more: the other live ones (infos and oks; replaced errors do not count).
export function shown(ns: Notice[]): { n?: Notice; more: number } {
  const err = ns.findLast((x) => x.level === "error"),
    rest = ns.filter((x) => x.level !== "error");
  const n = err ?? rest.at(-1);
  return { n, more: (err ? 1 : 0) + rest.length - (n ? 1 : 0) };
}

// esc with nothing else to go back from: the shown error goes, with the older ones it replaced. false: none shows.
export function dismissShown(): boolean {
  const errs = state.notices.filter((x) => x.level === "error");
  errs.forEach((x) => dismiss(x.id));
  return errs.length > 0;
}
