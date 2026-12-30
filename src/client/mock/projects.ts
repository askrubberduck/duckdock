// The hosts' projects: their folders, the forges' repositories, and the order of projects and workspaces.
import {
  cleanName,
  dirName,
  FORGE_TOKENS,
  FORGES,
  ghShorthand,
  HostError,
  isTokenForge,
  noToken,
  originKey,
  SECRET_REF,
} from '../../protocol.ts'
import type { ForgeKind, Project } from '../../protocol.ts'
import { parent } from '../types.ts'
import type { Ctx, Deps, Handlers, Seed } from './index.ts'
import { entry, expand, HOME, isGit, NO_GH, project, rid, TREE } from './seed.ts'

// Every demo copy's git remotes (project.branches, project.setRemote).
export const MOCK_REMOTES = ['origin', 'upstream']
// The demo login's GitHub repositories (forge.repos).
const GH_REPOS = [
  { name: 'me/demo', private: false, updatedAt: '2026-11-20T10:00:00Z', description: 'The demo project' },
  { name: 'me/web', private: true, updatedAt: '2026-11-18T10:00:00Z', description: '' },
  { name: 'acme/api', private: true, updatedAt: '2026-11-15T10:00:00Z', description: 'Acme API' },
]
// The human's order: the rows of ids in it, the others without a rank.
const rank = <T extends { id: string; rank?: number }>(rows: T[], ids: readonly T['id'][]) => {
  for (const x of rows) {
    const i = ids.indexOf(x.id)
    if (i < 0) delete x.rank
    else x.rank = i
  }
}

export function createProjects(cx: Deps, mods: () => Ctx, { demo }: Seed) {
  const { H, ws, proj, emit } = cx
  // this mock's forges with a login, by their hosts; project.create adds to them
  const forgeRepos: Record<ForgeKind, { host: string; repos: typeof GH_REPOS }> = {
    github: { host: 'github.com', repos: [...GH_REPOS] },
    gitlab: {
      host: 'gitlab.com',
      repos: [{ name: 'me/legacy', private: true, updatedAt: '2026-11-30T10:00:00Z', description: 'The old exporter' }],
    },
    azure: { host: 'dev.azure.com', repos: [] },
    sourcecraft: { host: 'sourcecraft.dev', repos: [] },
    bitbucket: { host: 'bitbucket.org', repos: [] },
  }
  // as hostd: a forge by token needs it in the host's env; off local, a CLI is not logged in
  const reposOf = (host: string, kind: ForgeKind) => {
    if (isTokenForge(kind)) {
      const env = mods().envOf(host)
      // its own variables alone: the demo's GITHUB_TOKEN names no secret
      for (const k of FORGE_TOKENS[kind].env)
        for (const [, n] of (env[k] ?? '').matchAll(SECRET_REF))
          if (!mods().secretsOf(host).has(n!) && !mods().sharedOf(host).has(n!))
            throw new Error(`missing secret ${n} (used by env ${k}); add it with secret.set`)
      if (!env[FORGE_TOKENS[kind].env[0]]) throw new HostError('forge', noToken(kind))
      return forgeRepos[kind]
    }
    if (host !== 'local')
      throw kind === 'github'
        ? new HostError('gh', NO_GH)
        : new HostError('forge', 'glab is not logged in; run `glab auth login` on this host')
    return forgeRepos[kind]
  }
  // Each host's own folders: fs.mkdir and project.create add to them.
  const trees = new Map<string, Record<string, string[]>>()
  const treeOf = (host: string) => trees.get(host) ?? trees.set(host, structuredClone(TREE)).get(host)!
  const projRow = (host: string, x: Project) => emit({ type: 'hosts', host, change: { project: x } })
  const api = {
    'project.add': (host, p) => {
      const h = H(host)
      const path = expand(host, p.path)
      if (!path.startsWith('/')) throw new Error(`path must be absolute or start with ~: ${p.path}`)
      const t = treeOf(host)
      let x = h.projects.find((x) => x.path === path)
      if (!x) h.projects.push((x = project(rid(), path, entry(t, path) ? isGit(t, path) : undefined)))
      projRow(host, x)
      return x
    },
    'project.list': (host) => H(host).projects,
    'project.match': (host, p) =>
      H(host).projects.filter((x) => x.approvedOrigin && originKey(x.approvedOrigin) === originKey(p.origin)),
    'project.clone': (host, p) => {
      if (!p.url) throw new Error('url must be a git URL')
      const h = H(host)
      const path = expand(host, p.path)
      if (h.projects.some((x) => x.path === path) || entry(treeOf(host), path))
        throw new Error(`${p.path} exists already`)
      const short = ghShorthand(p.url)
      if (short && host !== 'local') throw new HostError('gh', NO_GH)
      const x = { ...project(rid(), path), origin: short ?? p.url, approvedOrigin: short ?? p.url }
      h.projects.push(x)
      projRow(host, x)
      return x
    },
    'fs.mkdir': (host, p) => {
      const t = treeOf(host)
      const path = expand(host, p.path)
      const dir = parent(path),
        name = path.split('/').pop()!
      if (!path.startsWith('/')) throw new Error(`path must be absolute or start with ~: ${p.path}`)
      if (!dirName(name)) throw new Error(`not a folder name: ${name}`)
      if (!t[dir]) throw new Error(`no such directory: ${dir}`)
      if (entry(t, path)) throw new Error(`${p.path} exists already`)
      t[dir].push(name)
      t[path] = []
      return { path }
    },
    'forge.repos': (host, p) => {
      const owner = p.owner ?? 'me',
        on = reposOf(host, p.forge)
      return {
        owners: ['me', 'acme'],
        // as the ports: GitHub's by its owner/repo, another forge's by its clone URL
        repos: on.repos
          .filter((r) => r.name.startsWith(`${owner}/`))
          .map((r) => ({ ...r, source: p.forge === 'github' ? r.name : `https://${on.host}/${r.name}.git` })),
      }
    },
    // the demo's trackers answer in serve's place (trackers/tickets.ts): no request goes through a host's login
    'issues.api': () => {
      throw new HostError('forge', 'the demo has no gh or glab login')
    },
    'project.create': (host, p) => {
      if (!dirName(p.name)) throw new Error('name must be a folder name')
      const t = treeOf(host)
      const dir = expand(host, p.parent),
        path = `${dir}/${p.name}`
      if (!t[dir]) throw new Error(`no such directory: ${p.parent}`)
      if (entry(t, path)) throw new Error(`${p.parent}/${p.name} exists already`)
      const to = p.forge && { ...reposOf(host, p.forge.kind), name: `${p.forge.owner}/${p.name}` }
      if (p.forge && to?.repos.some((r) => r.name === to.name))
        throw new Error(`${to.name} exists on ${FORGES[p.forge.kind].name} already`)
      t[dir].push(`${p.name}*`)
      t[path] = []
      to?.repos.unshift({ name: to.name, private: true, updatedAt: new Date().toISOString(), description: '' })
      const url = to && `https://${to.host}/${to.name}`,
        origin = url ? `${url}.git` : null
      const x = { ...project(rid(), path, true), origin, approvedOrigin: origin }
      H(host).projects.push(x)
      projRow(host, x)
      return { project: x, ...(url && { repo: { url } }) }
    },
    'fs.list': (host, p) => {
      const t = treeOf(host)
      const path = expand(host, p.path ?? '~')
      const kids = t[path] ?? (entry(t, path) ? [] : null)
      if (!kids) throw new Error(`no such directory: ${p.path}`)
      const dirs = kids.map((k) => ({ name: k.replace('*', ''), git: k.endsWith('*') }))
      return {
        path,
        home: HOME(host),
        git: isGit(t, path),
        truncated: false,
        dirs: dirs.sort((a, b) => Number(b.git) - Number(a.git)),
      }
    },
    'project.branches': (host, p) => {
      const x = proj(host, p.project)
      if (!x.git) throw new Error(`not a git repo root: ${x.path}`)
      if (x.id !== demo.id) return { local: ['main'], remote: ['main'], remotes: MOCK_REMOTES }
      return {
        remotes: MOCK_REMOTES,
        local: ['dd/a3f9', 'main', 'feat/logger'],
        remote: ['feat/log-rotate', 'dd/a3f9', 'feat/logger', 'fix/readme', 'main'],
      }
    },
    'project.rename': (host, p) => {
      const x = proj(host, p.id)
      x.name = cleanName(p.name, 'name')
      projRow(host, x)
      return x
    },
    'project.order': (host, p) => {
      for (const id of p.ids) proj(host, id)
      rank(H(host).projects, p.ids)
      emit({ type: 'hosts', host }) // every project of the host
      return {}
    },
    'workspace.order': (host, p) => {
      proj(host, p.project)
      for (const id of p.ids)
        if (ws(host, id).projectId !== p.project) throw new Error(`no workspace ${id} in project ${p.project}`)
      rank(
        H(host).workspaces.filter((x) => x.projectId === p.project),
        p.ids,
      )
      emit({ type: 'hosts', host }) // every workspace of the project, and the chats that share their rows
      return {}
    },
  } satisfies Partial<Handlers>
  return { api }
}
