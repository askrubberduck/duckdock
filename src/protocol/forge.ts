// Code forges: which one a repository is on, what its port can do, where its PR URLs put the number. Free of zod and
// node imports: the app bundles it. hostd's ports are src/forges/forges.ts's.
import type { AgentAuth } from './host.ts'
import type { Method } from './rpc/rpc.ts'

export const FORGE_KINDS = ['github', 'gitlab', 'azure', 'sourcecraft', 'bitbucket'] as const
export type ForgeKind = (typeof FORGE_KINDS)[number]

export const FORGE_CLIS = ['gh', 'glab'] as const
export type ForgeCli = (typeof FORGE_CLIS)[number]
// Each forge CLI: the forge whose port runs it, and its login and logout on a host (null: none from duckdock).
export const FORGE_CLI: Record<ForgeCli, { forge: ForgeKind; login: string[]; logout: string[] | null }> = {
  gh: {
    forge: 'github',
    login: ['auth', 'login', '--web', '--git-protocol', 'https', '--hostname', 'github.com'],
    logout: ['auth', 'logout', '--hostname', 'github.com'],
  },
  // glab asks for the host in the terminal (gitlab.com or the human's own); its logout needs that host named
  glab: { forge: 'gitlab', login: ['auth', 'login'], logout: null },
}
export const SCM_TOOLS = ['git', ...FORGE_CLIS] as const
export type ScmTool = (typeof SCM_TOOLS)[number]
export const isForgeCli = (t: string): t is ForgeCli => (FORGE_CLIS as readonly string[]).includes(t)

// Each forge whose port has no CLI: the host env variables that sign it in, its token first; what: what the token is.
export const FORGE_TOKENS = {
  azure: { env: ['AZURE_DEVOPS_EXT_PAT', 'AZURE_DEVOPS_ORG'], what: 'a personal access token' },
  sourcecraft: { env: ['SOURCECRAFT_TOKEN'], what: 'a personal access token' },
  bitbucket: {
    env: ['BITBUCKET_TOKEN', 'BITBUCKET_EMAIL'],
    what: 'an API token with BITBUCKET_EMAIL, or an access token',
  },
} as const
export type TokenForge = keyof typeof FORGE_TOKENS
export const TOKEN_FORGES = Object.keys(FORGE_TOKENS) as TokenForge[]
export const isTokenForge = (k: ForgeKind): k is TokenForge => k in FORGE_TOKENS
// Such a forge's refusal of a call on a host with no token for it (hostd's and the mock's).
export const noToken = (k: TokenForge) =>
  `${FORGES[k].name}: set ${FORGE_TOKENS[k].env[0]} for this host in Settings › Git (${FORGE_TOKENS[k].what})`

// A forge's login on a host (HostStatus.forges): its CLI's, by the forge hosts it signed in to (gh: github.com;
// glab: gitlab.com and the human's own GitLabs).
export interface ForgeAuth extends AgentAuth {
  logins: { host: string; account: string; source?: string }[]
}

// What a forge's port can do beyond list, view, create, merge and comment. threads: inline review threads; resolve:
// resolve one; rerun: run a check again; log: read a check's log; updateBranch: merge the base into the head; draft:
// draft PRs; stack: the forge's own PR stacks, merged up to a layer (pr.mergeStack); events: what happens in a repository
// can start an automation.
const FORGE_CAPS = ['threads', 'resolve', 'rerun', 'log', 'updateBranch', 'draft', 'stack', 'events'] as const
export type ForgeCap = (typeof FORGE_CAPS)[number]

// The cap each PR call needs: hostd (prs.ts) and the mock refuse the call without it, kind forge.
const PR_CAP: Partial<Record<Method, ForgeCap>> = {
  'pr.reply': 'threads',
  'pr.resolve': 'resolve',
  'pr.rerun': 'rerun',
  'pr.checkLog': 'log',
  'pr.updateBranch': 'updateBranch',
  'pr.ready': 'draft',
  'pr.mergeStack': 'stack',
}
// A project's forge can do method, as its caps say; no forge: a local origin.
export const forgeCan = (forge: ForgeInfo | undefined, method: Method) => {
  const cap = PR_CAP[method]
  return !forge || !cap || forge.caps.includes(cap)
}

// A project's forge as hostd sends it (Project.forge).
export interface ForgeInfo {
  kind: ForgeKind
  caps: ForgeCap[]
}

// name: shown as is ("Open on {name}"); caps: its port's; pr: a PR URL's
// path, its number in group 1 (a tab of the PR may follow it); page: a PR's changed files, or one of its commits, from
// its URL (none known: the PR).
type Forge = {
  name: string
  caps: readonly ForgeCap[]
  pr: RegExp
  page: (url: string, commit?: string) => string
}
export const FORGES: Record<ForgeKind, Forge> = {
  github: {
    name: 'GitHub',
    caps: FORGE_CAPS,
    pr: /\/pull\/(\d+)(?:\/|$)/,
    page: (url, c) => (c ? `${url}/commits/${c}` : `${url}/files`),
  },
  gitlab: {
    name: 'GitLab',
    caps: ['threads', 'resolve', 'rerun', 'log', 'draft', 'events'],
    pr: /\/-\/merge_requests\/(\d+)(?:\/|$)/,
    page: (url, c) => (c ? `${url}/diffs?commit_id=${c}` : `${url}/diffs`),
  },
  azure: {
    name: 'Azure DevOps',
    caps: ['threads', 'resolve', 'rerun', 'log', 'draft'],
    pr: /\/pullrequest\/(\d+)(?:\/|$)/,
    page: (url) => url,
  },
  sourcecraft: {
    name: 'SourceCraft',
    caps: ['threads', 'resolve', 'draft'],
    pr: /\/pulls\/(\d+)(?:\/|$)/,
    page: (url) => url,
  },
  bitbucket: {
    name: 'Bitbucket',
    caps: ['threads', 'resolve', 'log', 'draft'],
    pr: /\/pull-requests\/(\d+)(?:\/|$)/,
    page: (url, c) => (c ? `${url}/commits/${c}` : `${url}/diff`),
  },
}

// A project's forge as hostd and the mock send it.
export const forgeInfo = (kind: ForgeKind): ForgeInfo => ({
  kind,
  caps: [...FORGES[kind].caps],
})

// The forge whose PR URL url is, and its number; null: none. A query or a fragment does not count.
function prOfUrl(url: string | null | undefined): { kind: ForgeKind; n: number } | null {
  const path = (url ?? '').replace(/[?#].*$/, '')
  for (const kind of FORGE_KINDS) {
    const m = FORGES[kind].pr.exec(path)
    if (m) return { kind, n: Number(m[1]) }
  }
  return null
}
export const prNumber = (url: string | null | undefined) => prOfUrl(url)?.n ?? null

// The forge of a repository by its key (host/owner/repo): the host's [forges] setting's (forges: host to kind), else
// its domain's, else GitHub's, as a GHES has a domain of its own.
export const forgeKind = (repo: string, forges: Partial<Record<string, { kind: ForgeKind }>> = {}): ForgeKind => {
  const host = repo.split('/')[0] ?? ''
  return forges[host]?.kind ?? knownForge(host) ?? 'github'
}
// The forge of a host by its domain; null: not a known one.
export function knownForge(host: string): ForgeKind | null {
  const h = host.toLowerCase()
  if (h === 'github.com') return 'github'
  if (h === 'gitlab.com') return 'gitlab'
  if (h === 'dev.azure.com' || h === 'ssh.dev.azure.com' || h.endsWith('.visualstudio.com')) return 'azure'
  if (h === 'sourcecraft.dev' || h.endsWith('.sourcecraft.dev')) return 'sourcecraft'
  if (h === 'bitbucket.org') return 'bitbucket'
  return null
}
