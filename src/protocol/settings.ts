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

// A merge patch setting one factory key; null removes it from that layer.
export const patchAt = (path: string, v: unknown) => ({
  factory: path.split('.').reduceRight<unknown>((x, k) => ({ [k]: x }), v),
})
