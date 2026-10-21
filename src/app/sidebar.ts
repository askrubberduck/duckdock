// The sidebar's model: projects across hosts (one repo on several hosts is one project), the footer's host counts.
import { wsActive } from "../client/store.ts";
import type { Client, HostState } from "../client/types.ts";
import { originKey, type Project } from "../protocol.ts";

export interface Group { key: string; name: string; on: { h: HostState; p: Project }[] }

// A git project is its origin; a repo without one and a plain folder are never merged across hosts.
export function groupKey(host: string, p: Project) {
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

// A group's workspaces from every host, the most recently active first (stable: ties keep host order).
export const groupWss = (g: Group) =>
  g.on.flatMap(({ h, p }) => h.workspaces.filter((w) => w.projectId === p.id).map((w) => ({ h, p, w, at: wsActive(h, w) })))
    .sort((a, b) => b.at - a.at);

// Workspaces with an agent working or waiting for the user, of the host's non-archived ones.
export function hostCounts(h: HostState) {
  const busy = new Set(h.sessions.filter((s) => s.status === "working" || s.status === "needs-approval").map((s) => s.workspace.id));
  const wss = h.workspaces.filter((w) => !w.archivedAt);
  return { active: wss.filter((w) => busy.has(w.id)).length, total: wss.length };
}

// Where "Add to host…" clones, as the move dialog does.
export const cloneDir = (name: string) => `~/code/${name}`;

// Set the group's project up on host: a clone of its origin, or null when there is none to clone (the caller
// asks for a folder there instead).
export function addToHost(call: Client["call"], g: Group, host: string): Promise<Project> | null {
  const src = g.on.find((x) => x.p.git && x.p.origin)?.p;
  return src ? call(host, "project.clone", { url: src.origin!, path: cloneDir(src.name) }) : null;
}
