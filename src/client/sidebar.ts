// The sidebar's model: projects across hosts (one repo on several hosts is one project), what waits on each host.
import type { Client, HostState } from "./types.ts";
import { chatMark, lastActive, MARKS } from "./store.ts";
import { originKey, type Project, type Session } from "../protocol.ts";

export interface Group { key: string; name: string; on: { h: HostState; p: Project }[] }

// A git project is its origin; a repo without one and a plain folder are never merged across hosts.
function groupKey(host: string, p: Project) {
  const o = p.git && p.origin && originKey(p.origin);
  return o ? `o:${o}` : `f:${host}:${p.path}`;
}

// In host order (local first), each project where it first appears; only: just that host's.
export function groups(hosts: HostState[], only?: string | null): Group[] {
  const m = new Map<string, Group>();
  for (const h of hosts) {
    if (only && h.name !== only) continue;
    for (const p of h.projects) {
      const k = groupKey(h.name, p);
      if (!m.has(k)) m.set(k, { key: k, name: p.name, on: [] });
      m.get(k)!.on.push({ h, p });
    }
  }
  return [...m.values()];
}

// A group's workspaces from every host, in host order, each host's oldest first (hostd lists them by creation): an order
// activity never changes, so ⌘1…9 keep their targets.
export const groupWss = (g: Group) => g.on.flatMap(({ h, p }) => h.workspaces.filter((w) => w.projectId === p.id).map((w) => ({ h, p, w })));

// "Needs you": every chat asking, failed or unread, in that order (MARKS'), latest activity first within; only: just that host's.
const NEEDS = MARKS.filter((m) => m === "input" || m === "error" || m === "unread");
export function needsYou(hosts: HostState[], only?: string | null, mark = chatMark, at = lastActive) {
  const all = hosts.filter((h) => !only || h.name === only).flatMap((h) => h.sessions.map((s) => ({ h, s, m: mark(h.name, s), t: at(h.name, s) })));
  return NEEDS.flatMap((m) => all.filter((x) => x.m === m).sort((a, b) => b.t - a.t)).flatMap(({ h, s, m }) => {
    const w = h.workspaces.find((x) => x.id === s.workspace.id) ?? s.workspace, p = h.projects.find((x) => x.id === w.projectId);
    return p && !w.archivedAt ? [{ h, p, w, s, m: m! }] : [];
  });
}

// Needs-you as listed: asking and failed always, unread capped at the newest n (needsYou puts them last, newest first);
// more: the unread left out.
export function capUnread<T extends { m: string }>(needs: T[], n = 5) {
  const more = Math.max(0, needs.filter((x) => x.m === "unread").length - n);
  return { shown: needs.slice(0, needs.length - more), more };
}

// A workspace's hover card's chat: its most urgent (MARKS' order), else its latest.
export function urgentChat(host: string, ss: Session[], mark = chatMark, at = lastActive) {
  const rank = (s: Session) => { const m = mark(host, s); return m ? MARKS.indexOf(m) : MARKS.length; };
  return [...ss].sort((a, b) => rank(a) - rank(b) || at(host, b) - at(host, a))[0];
}

// The host's asking or failed chats, asking first (needsYou's order): the switcher's counts; the first is the one to open.
export const waitingOf = (h: HostState, mark = chatMark, at = lastActive) => needsYou([h], null, mark, at).filter((x) => x.m !== "unread");

// The current host: the open workspace's (however it was opened, a restore too), else the pref's while configured, else local.
export const currentHost = (hosts: HostState[], open: string | undefined, pref: string | undefined) =>
  hosts.find((h) => h.name === open) ?? hosts.find((h) => h.name === pref) ?? hosts.find((h) => h.name === "local");

// Switching to h opens its first waiting chat (an asking one first), else its last workspace, else its first, else nothing.
export function landing(h: HostState, last: string | undefined, mark = chatMark, at = lastActive) {
  const x = waitingOf(h, mark, at)[0];
  if (x) return { ws: x.w.id, chat: x.s };
  const ws = h.workspaces.filter((w) => !w.archivedAt);
  return { ws: (ws.find((w) => w.id === last) ?? ws[0])?.id };
}

// The group as it is on every host (g may be one host's view of it): where "Add to host…" need not offer.
export const everywhere = (hosts: HostState[], g: Group) => groups(hosts).find((x) => x.key === g.key) ?? g;

// Where "Add to host…" clones, as the move dialog does.
export const cloneDir = (name: string) => `~/code/${name}`;

// Set the group's project up on host: a clone of its origin, or null when there is none to clone (the caller
// asks for a folder there instead).
export function addToHost(call: Client["call"], g: Group, host: string): Promise<Project> | null {
  const src = g.on.find((x) => x.p.git && x.p.origin)?.p;
  return src ? call(host, "project.clone", { url: src.origin!, path: cloneDir(src.name) }) : null;
}

// The user's groups and pins (the prefs file, client/prefs.ts readShelf; global across hosts): members are
// "host/workspaceId" keys. A workspace sits in one place: pinned, one group, or (in neither) its project.
export interface UserGroup { id: string; name: string; color: number; members: string[]; collapsed?: boolean } // color: --tag-1…6
export interface Shelf { groups: UserGroup[]; pins: string[] }
export type Place = "pin" | string | null; // a group's id; null: its project
export const placeOf = (s: Shelf, k: string): Place => (s.pins.includes(k) ? "pin" : s.groups.find((g) => g.members.includes(k))?.id ?? null);
// k moved to one place, out of every other (a drop, Pin, Add to group, back to its project).
export const place = (s: Shelf, k: string, to: Place): Shelf => ({
  groups: s.groups.map((g) => ({ ...g, members: [...g.members.filter((m) => m !== k), ...(g.id === to ? [k] : [])] })),
  pins: [...s.pins.filter((m) => m !== k), ...(to === "pin" ? [k] : [])],
});
// A move to another host keeps the workspace's place under its new key.
export const rekey = (s: Shelf, from: string, to: string): Shelf => ({
  groups: s.groups.map((g) => ({ ...g, members: g.members.map((m) => (m === from ? to : m)) })),
  pins: s.pins.map((m) => (m === from ? to : m)),
});
// A change to the shelf, as the app and the TUI send it: applied to the file's current shelf (prefs.ts updateShelf), not
// to the sender's copy, so a change another client made meanwhile stays. group: an edit, or a new group when id is new.
export type ShelfOp =
  | { op: "place"; k: string; to: Place }
  | { op: "rekey"; from: string; to: string }
  | { op: "drop"; keys: string[] }
  | ({ op: "group"; id: string } & Partial<Omit<UserGroup, "id" | "members">>)
  | { op: "ungroup"; id: string };
export function applyShelf(s: Shelf, o: ShelfOp): Shelf {
  switch (o.op) {
    case "place": return place(s, o.k, o.to);
    case "rekey": return rekey(s, o.from, o.to);
    case "drop": return { groups: s.groups.map((g) => ({ ...g, members: g.members.filter((m) => !o.keys.includes(m)) })), pins: s.pins.filter((m) => !o.keys.includes(m)) };
    case "ungroup": return { ...s, groups: s.groups.filter((g) => g.id !== o.id) };
    case "group": {
      const { op: _, ...p } = o;
      return { ...s, groups: s.groups.some((g) => g.id === o.id) ? s.groups.map((g) => (g.id === o.id ? { ...g, ...p } : g)) : [...s.groups, { name: "", color: 1, members: [], ...p }] };
    }
  }
}
// A key that still names a live workspace; one on a host that is offline (its list unknown) counts as live.
export const liveKey = (hosts: HostState[]) => (k: string) => {
  const i = k.lastIndexOf("/"), h = hosts.find((x) => x.name === k.slice(0, i));
  return !!h && (!h.connected || h.workspaces.some((w) => w.id === k.slice(i + 1) && !w.archivedAt));
};
// The shelf's keys of workspaces a connected host no longer has (archived ones it still has); an offline or unknown
// host's keys stay, its list is not known.
export function prune(s: Shelf, hosts: HostState[]): string[] {
  const gone = (k: string) => {
    const i = k.lastIndexOf("/"), h = hosts.find((x) => x.name === k.slice(0, i));
    return !!h?.connected && !h.workspaces.some((w) => w.id === k.slice(i + 1));
  };
  return [...s.pins, ...s.groups.flatMap((g) => g.members)].filter(gone);
}
// A group's live members on host, and how many live ones are on other hosts.
export function membersOn(g: UserGroup, host: string, live: (k: string) => boolean) {
  const all = g.members.filter(live), here = all.filter((m) => m.startsWith(`${host}/`));
  return { here, elsewhere: all.length - here.length };
}
