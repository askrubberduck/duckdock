// Agent kinds, tools and the build version, which every other protocol module builds on. Free of zod and node imports: the app bundles it.
import pkg from '../../package.json'
import type { ScmTool } from './forge.ts'

// "<package version>+<build id>". Compiled builds get the id via --define (scripts/build-id.sh);
// from source, DUCKDOCK_BUILD as main.ts stamps it from git (tests fake an older hostd with it), else "dev".
declare const DUCKDOCK_BUILD: string
export const VERSION = `${pkg.version}+${typeof DUCKDOCK_BUILD === 'string' ? DUCKDOCK_BUILD : globalThis.process?.env.DUCKDOCK_BUILD || 'dev'}`

export const AGENTS = ['claude', 'codex', 'opencode', 'antigravity', 'grok'] as const
export type AgentKind = (typeof AGENTS)[number]
// A host's tools: its source-control ones (protocol/forge.ts SCM_TOOLS), the rest, and the agents.
export type Tool = ScmTool | 'tmux' | 'chrome' | 'adb' | 'codegraph' | 'graphify' | 'floorplan' | AgentKind
// task: a folder of duckdock's own, with one worktree of each of its repositories inside (Workspace.parent)
export type WorkspaceMode = 'worktree' | 'folder' | 'task'
