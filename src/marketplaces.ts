// Plugin marketplaces as the kit editor offers them (hostd/marketplaces.ts reads them on a host): the ones duckdock
// knows, what it recommends, and their order. Zod- and node-free: the app bundles it.
import { AGENT_TRAITS } from './agents.ts'
import type { AgentKind } from './protocol.ts'

// A marketplace's source: GitHub owner/repo, or an https git URL. No path: a kit goes to other hosts.
export const MARKET_SOURCE = /^(?:[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*|https:\/\/[^\s'"`$\\]+)$/
// What the human typed as a marketplace's source: a GitHub URL as owner/repo; null: no source.
export function marketOfSource(v: string) {
  const s = v
    .trim()
    .replace(/^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/, '$1')
    .replace(/\/$/, '')
  return s.length <= 300 && MARKET_SOURCE.test(s) ? s : null
}
// A marketplace's or a plugin's name, as their CLIs take it in plugin@marketplace.
export const MARKET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export const DUCK_MARKET = 'askrubberduck'
// Known marketplaces by the agent whose CLI adds them (antigravity and opencode take Claude's). The editor shows the
// ones a host has not connected as not connected.
export const KNOWN_MARKETS: Record<AgentKind, { name: string; source: string }[] | null> = {
  claude: [
    { name: DUCK_MARKET, source: 'askrubberduck/skills' },
    { name: 'claude-plugins-official', source: 'anthropics/claude-plugins-official' },
    { name: 'anthropic-agent-skills', source: 'anthropics/skills' },
    { name: 'caveman', source: 'JuliusBrussee/caveman' },
    { name: 'omc', source: 'Yeachan-Heo/oh-my-claudecode' },
    { name: 'ponytail', source: 'DietrichGebert/ponytail' },
    { name: 'diagram-design', source: 'cathrynlavery/diagram-design' },
    { name: 'floorplan', source: 'haydenschmitty/floorplan' },
  ],
  codex: [
    { name: DUCK_MARKET, source: 'askrubberduck/skills' },
    { name: 'caveman', source: 'JuliusBrussee/caveman' },
    { name: 'ponytail', source: 'DietrichGebert/ponytail' },
    { name: 'floorplan', source: 'haydenschmitty/floorplan' },
  ],
  opencode: null,
  antigravity: null,
}
// The marketplace whose CLI an agent's plugins come through: its own if it adds marketplaces, else Claude's.
export const marketAgent = (a: AgentKind): AgentKind => (AGENT_TRAITS[a].plugins?.add ? a : 'claude')

// Recommended: plugins by agent:plugin, skills by name.
export const REC_PLUGINS = new Set([
  'claude:askrubberduck',
  'claude:superpowers',
  'claude:skill-creator',
  'claude:frontend-design',
  'claude:code-simplifier',
  'claude:pr-review-toolkit',
  'claude:typescript-lsp',
  'claude:caveman',
  'claude:ponytail',
  'claude:floorplan',
  'claude:diagram-design',
  'codex:askrubberduck',
  'codex:github',
  'codex:superpowers',
  'codex:codex-security',
  'codex:ponytail',
  'codex:floorplan',
])
export const REC_SKILLS = new Set([
  'commit-authoring',
  'agent-browser',
  'graphify',
  'reverse-engineer-anything',
  'find-skills',
])
export const recSkill = (s: string) => s.startsWith('duck-') || REC_SKILLS.has(s)
export const recPlugin = (a: AgentKind, p: string) => REC_PLUGINS.has(`${marketAgent(a)}:${p}`)

// askrubberduck first (the human, 2026-11-30), then the rest as given.
export const duckFirst = <T extends { name: string }>(l: readonly T[]): T[] =>
  [...l].sort((x, y) => Number(y.name === DUCK_MARKET) - Number(x.name === DUCK_MARKET))
// A host's skills: askrubberduck's first (its duck-* and commit-authoring), then by name.
export const duckSkillsFirst = (l: readonly string[]): string[] => {
  const duck = (s: string) => s.startsWith('duck-') || s === 'commit-authoring'
  return [...l].sort((x, y) => Number(duck(y)) - Number(duck(x)) || x.localeCompare(y))
}
