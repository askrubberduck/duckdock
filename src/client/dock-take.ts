// dock.json missing or empty (prefs.ts DockRead) while connected hosts keep an app layer: what the settings forms (the
// app's and the TUI's) offer to take back into it. Zod- and node-free: the app bundles it.
import type { DockSettings } from '../protocol.ts'
import type { DockRead } from './prefs.ts'

export const dockNone = (f: DockRead | undefined) => !!f && 'dock' in f && !f.copy && !Object.keys(f.dock).length
// One entry per distinct copy, with the hosts that keep it (in the order given); none once the file has settings or
// does not parse. Several: the hosts' copies differ, the human picks one.
// ponytail: copies compared as JSON text; hostd stores what one client sent, so key order matches.
export type Take = { hosts: string[]; app: DockSettings }
export function takeFrom(file: DockRead | undefined, apps: { host: string; app?: DockSettings }[]): Take[] {
  if (!dockNone(file)) return []
  const out = new Map<string, Take>()
  for (const { host, app } of apps) {
    if (!app || !Object.keys(app).length) continue
    const k = JSON.stringify(app)
    const got = out.get(k)
    if (got) got.hosts.push(host)
    else out.set(k, { hosts: [host], app })
  }
  return [...out.values()]
}

// A save into dock.json while takes are offered replaces every host's copy: the forms ask this first (missing: no file,
// else an empty one). None: save at once.
export const saveAsk = (missing: boolean, takes: Take[]) =>
  takes[0]
  && ([missing ? 'settings.dockSaveNone' : 'settings.dockSaveEmpty', { host: takes[0].hosts.join(', ') }] as const)
