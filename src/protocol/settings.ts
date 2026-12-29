// Settings layers as a client sees them: the effective values, where each comes from, who may edit it. Free of zod and node imports: the app bundles it.
import type { DockSettings, HostSettings, ProjectSettings } from '../schema/settings.ts'
import type { KitRef } from './kits.ts'

// Settings layers, later wins: app (the client's dock.json, settings.dock; factory and git keys) -> host (hostd) -> project file (<project>/.duckdock/settings.toml, else a
// Conductor file) -> project local override (hostd) -> session.create params. Env values may reference
// ${secret:NAME}; only hostd resolves them, when it spawns an agent. No RPC returns a secret value.
// Writing styles: a rule hostd puts before every agent's prompt (node/settings-layers.ts STYLE_TEXT); none: the agent's own.
export const STYLES = ['askrubberduck', 'none'] as const
export type Style = (typeof STYLES)[number]
export const STYLE_DEFAULT: Style = 'askrubberduck' // a style no layer sets
// lineError: a layer's factory line does not parse (schema/settings.ts parse): lineOf says it, and none of its tables
// counts.
// Without the host's own: its box and its screen are the human's alone, no project layer
export type EffectiveSettings = Omit<HostSettings, 'factory' | 'box' | 'screen'>
  & ProjectSettings & { branchPrefix: string; lineError?: string }
// The project settings whose inherited value a client shows (SettingsView.under), each with its default filled in.
export type Inherited = Required<
  Pick<
    ProjectSettings,
    | 'autoArchiveOnMerge'
    | 'deleteBranchOnArchive'
    | 'pushUpstream'
    | 'plan'
    | 'style'
    | 'subchats'
    | 'feed'
    | 'artifactCopy'
    | 'commentWake'
    | 'pool'
  >
>
// The text fields' inherited values, their placeholders on the project page; never the env.
export type InheritedText = Pick<EffectiveSettings, 'branchPrefix' | 'baseBranch' | 'files' | 'layout'> & {
  artifactDir: string
  scripts: Pick<NonNullable<ProjectSettings['scripts']>, 'setup' | 'teardown'> & { runMode: string }
  sandbox?: ProjectSettings['sandbox'] // absent: not set
}
export const RUN_MODE_DEFAULT = 'concurrent' // scripts.runMode unset; the other value is 'nonconcurrent'
export type SettingsSource = 'duckdock' | 'conductor' | 'conductor.json' | null
export type SettingsLayer = 'app' | 'host' | 'repo' | 'file' | 'local'
// The project file is repo content. Its env, prompt, files and scripts apply only while "trusted":
// the user approved this exact content (hash: sha256 of source name + file bytes), or the project's
// trustMode is "trusted" (with or without a file: agents also get ticket writes). "changed": approved once,
// edited since. "none": no project file and mode not "trusted".
// branchPrefix applies regardless, except in an unsafe project.
export interface Trust {
  state: 'none' | 'trusted' | 'changed' | 'untrusted'
  hash: string | null
  source: SettingsSource
}
export interface SettingsView {
  app?: DockSettings // the app layer, under host (settings.dock); absent: none synced
  host: HostSettings
  // With project: its approved origin's repository's layer (app.repos by originKey), applied or not (a moved copy's:
  // held); absent: none set, or no network origin.
  // repoHeld: set but not applied here. repoMissing: the secrets its env names that this host
  // lacks; the variables naming them are left out here.
  repo?: ProjectSettings
  repoHeld?: true // neither trusted nor opted in (useRepo)
  useRepo?: true // the copy's opt-in (settings.useRepo): the repo layer applies, untrusted as it is
  // The copy's origin names another repository than the one the human approved it for (now, was: Project.origin's form):
  // its repo layer is held, its chats' MCP servers and tracker scope stay was's, till settings.approveOrigin.
  originChanged?: { was: string; now: string | null } // now null: the remote removed (nothing to confirm)
  repoMissing?: string[]
  sharedMissing?: string[] // the secrets app.env names that this host lacks; the variables naming them are left out here
  local?: ProjectSettings
  effective: EffectiveSettings // app + host + repo + project (if trusted) + local; env values keep their ${secret:NAME} references
  // With project: what a layer leaves its keys to. repo: the result without the repo layer, the file and the local layer;
  // local: without the local layer alone.
  under?: Record<'repo' | 'local', Inherited & InheritedText>
  source: SettingsSource
  trust?: Trust // with project
  fileText?: string // the raw project file, for review before settings.trust
  error?: string // unreadable or invalid project file
  file?: Pick<ProjectSettings, 'factory' | 'permissions' | 'tasks' | 'scripts'> // the project file's [factory], [permissions] and [tasks], its [scripts] with them, applied or not (trust)
  fileLineError?: string // what is wrong with the file's factory line (EffectiveSettings.lineError), applied or not
  // The layer each effective factory.*, env.*, scripts.*, branchPrefix, autoArchiveOnMerge, files, prompt, plan,
  // style, layout, subchats, feed and artifact value comes from, by dotted path; an object's path names the last layer that
  // touches it, an array is one value. A path absent here is the default's.
  from?: Record<string, SettingsLayer>
  // Without project: this host's MCP servers (app.mcp under host.mcp) whose env names a secret this host lacks, by
  // name, with those secrets' names. Such a server is not run here: its chats are told so (notice).
  mcpMissing?: Record<string, string[]>
  pool?: true // without project: this host is in a pool, where a new chat here starts (agents.ts boxDefault)
  // Without project: the MCP servers this host's kits bring (hostd/kits/kits.ts), kit: whose; one the app or the host names
  // too is not here (theirs runs).
  kitMcp?: Record<string, NonNullable<HostSettings['mcp']>[string] & { kit: KitRef }>
  warning?: string // e.g. an untrusted file's invalid branchPrefix, ignored
}

// One factory key's edit, judged where hostd writes it (settings.setLocal). path: the key under [factory], dotted.
type KeyView = Pick<SettingsView, 'app' | 'host' | 'repo' | 'local' | 'file' | 'from' | 'effective'>
type KeyLayer = Exclude<SettingsLayer, 'file'>
const at = (o: unknown, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o)
// A merge patch setting one factory key; null removes it from that layer.
export const patchAt = (path: string, v: unknown) => ({
  factory: path.split('.').reduceRight<unknown>((x, k) => ({ [k]: x }), v),
})
// A key whose table is more than its keys: merge's turns automatic merging on by being there, intake's is refused without
// its status, its one key.
export const TABLE_KEY = /^(merge|intake)\./
// The patch a layer's edit of a key writes; null resets it, with its table where that layer's table holds nothing else.
export function keyPatch(
  v: Pick<KeyView, 'app' | 'host' | 'repo' | 'local'>,
  path: string,
  layer: KeyLayer,
  x: unknown,
) {
  if (x === null && TABLE_KEY.test(path)) {
    const [up, leaf] = path.split('.') as [string, string]
    const own = at(v[layer]?.factory, up)
    if (up === 'intake' || (own && typeof own === 'object' && Object.keys(own).join() === leaf))
      return patchAt(up, null)
  }
  return patchAt(path, x)
}
// Whether a layer may edit a key: one the trusted project file sets is the file's, read-only in a project's layers.
const editableIn = (r: { from: SettingsLayer | 'default' }, layer: SettingsLayer) =>
  r.from !== 'file' || (layer !== 'repo' && layer !== 'local')
// Why a merge key is read-only in a layer (an i18n key's tail). A merge table turns automatic merging on by being there,
// so a row never writes one: editable only in a copy's local layer that already has its own, while it applies. Over
// another layer's table, a local one would keep merging on after that layer's is gone.
export function mergeLock(v: Pick<KeyView, 'local' | 'from' | 'effective'>, path: string, layer: SettingsLayer) {
  if (!path.startsWith('merge.')) return undefined
  if (!v.effective.factory?.merge) return 'mergeOff'
  if (v.local?.factory?.merge) return layer === 'local' ? undefined : 'mergeLocal'
  const from = v.from?.['factory.merge']
  return from && from !== 'local' ? (`mergeIn.${from}` as const) : 'mergeOff'
}
// Whether a reset of a merge key in the local layer turns automatic merging off: its table goes with its last key, and
// no layer under it that applies has one. v: the host's own view (a dock.json it missed is not in it); unsafe: the copy's
// trust mode, whose file and repo layer never apply.
export const resetStops = (
  v: Omit<KeyView, 'effective' | 'from'> & Pick<SettingsView, 'repoHeld' | 'trust'>,
  path: string,
  unsafe: boolean,
) => {
  const { merge } = keyPatch(v, path, 'local', null).factory as { merge?: unknown }
  return (
    merge === null
    && ![v.app, v.host, !unsafe && !v.repoHeld && v.repo, !unsafe && v.trust?.state === 'trusted' && v.file].some(
      (l) => l && l.factory?.merge,
    )
  )
}
// Whether a local edit of a key moved since the human saw it (seen: resetStops' warning): the key turned the file's, a
// merge key locked, or a reset now turns merging off unsaid. A reset of the layer's own value under the file's is fine.
export const keyMoved = (v: SettingsView, path: string, x: unknown, seen: boolean, unsafe: boolean) =>
  (x !== null && !editableIn({ from: v.from?.[`factory.${path}`] ?? 'default' }, 'local'))
  || !!mergeLock(v, path, 'local')
  || (x === null && !seen && resetStops(v, path, unsafe))
