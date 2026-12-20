// The hosts' projects and workspaces: folders, worktrees, scripts, reviews, PRs and moves between hosts.
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DUCKS } from '../../ducks.ts'
import { centerIs } from '../../hostd/library-marks.ts'
import {
  AGENTS,
  agentOn,
  byteType,
  centerRow,
  folderPathOk,
  foldersOn,
  nested,
  chatKind,
  cleanName,
  dirName,
  ghShorthand,
  sameTicket,
  HostError,
  isDoc,
  threadMessage,
  mergeArtifacts,
  midTurn,
  originKey,
  otherAgent,
  isPrJob,
  NOT_PR_JOB,
  forgeCan,
  FORGE_TOKENS,
  isTokenForge,
  SECRET_REF,
  noToken,
  FORGES,
  rerunPicks,
  secretNames,
  liveEvents,
  outlives,
  programStatus,
} from '../../protocol.ts'
import type {
  AgentKind,
  AllowedFolder,
  GroupId,
  FolderSync,
  Params,
  ForgeKind,
  ProgramStatus,
  Method,
  ProjectId,
  Artifact,
  ArtifactThread,
  BlobInfo,
  MovedChat,
  PrCheck,
  PrDetail,
  Project,
  Review,
  Session,
  SessionEvent,
  SessionId,
  Workspace,
  WorkspaceId,
} from '../../protocol.ts'
import { parent } from '../types.ts'
import type { Ctx, Deps, Handlers, Seed } from './index.ts'
import {
  DEMO_PRS,
  entry,
  expand,
  FILES,
  OUTSIDE,
  HOME,
  isGit,
  newPort,
  PATCH_BRANCH,
  PATCH_TURN,
  project,
  rid,
  session,
  stat,
  TREE,
  workspace,
  mockLimits,
} from './seed.ts'

// A 1×1 png: what the mock's logo.png reads as bytes.
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

// Every demo copy's git remotes (project.branches, project.setRemote).
export const MOCK_REMOTES = ['origin', 'upstream']
// The demo login's GitHub repositories (forge.repos); a host other than local has no gh login.
const NO_GH = 'gh is not logged in; run `gh auth login` on this host'
const GH_REPOS = [
  { name: 'me/demo', private: false, updatedAt: '2026-11-20T10:00:00Z', description: 'The demo project' },
  { name: 'me/web', private: true, updatedAt: '2026-11-18T10:00:00Z', description: '' },
  { name: 'acme/api', private: true, updatedAt: '2026-11-15T10:00:00Z', description: 'Acme API' },
]

const noFolders = (): never => {
  throw new Error('a mock host syncs no folders')
}
export function createWorkspaces(cx: Deps, mods: () => Ctx, { demo }: Seed) {
  const { H, ws, proj, emit } = cx
  const openFolders = new Map<string, AllowedFolder[]>(), // by host
    foldersOf = (host: string) => openFolders.get(host) ?? [],
    folderHosts = new Map<string, Params<'folders.hosts'>['hosts']>(), // by center
    folderHubs = new Map<string, string>(), // the hub that each machine joined by itself
    opened = new Map<string, Map<string, { host: string; group: GroupId; folder: string; error?: string }>>() // by center
  // Mutagen's install on each host, from its first folder: till when. hostd's is its first need too.
  const installs = new Map<string, number>(),
    install = (host: string) => installs.has(host) || installs.set(host, Date.now() + 1000 / mockLimits.speed),
    installing = (host: string) => Date.now() < (installs.get(host) ?? 0)
  // As hostd's folder-host.ts: the same refusals for each opening, and the same place keeps its own.
  const openFolder = (host: string, name: Pick<AllowedFolder, 'group' | 'folder'>, path: string | null) => {
    const same = (x: AllowedFolder) => x.group === name.group && x.folder === name.folder,
      was = foldersOf(host).find(same),
      rest = foldersOf(host).filter((x) => !same(x))
    if (path === null) return void openFolders.set(host, rest)
    if (!folderPathOk(path) || rest.some((x) => nested(expand(host, x.path), expand(host, path))))
      throw new HostError('refused', `${path} may not sync on this machine`)
    install(host)
    if (was?.path !== path)
      openFolders.set(host, [...rest, { ...name, path, id: crypto.randomUUID(), real: expand(host, path), dir: '1' }])
  }
  const selfOf = (host: string) => ({
    machine: cx.call(host, 'library.state', {}).id,
    group: mods().hostOf(host)?.group,
  })
  // As hostd's folder-sync.ts: each folder on the center, on each of its hosts and on each machine that joined it, where
  // it takes part.
  const isOf = (center: string) => {
    let member = folderHubs.has(center)
    try {
      mods().fromHub(center)
    } catch {
      member = true
    }
    return centerIs(cx.call(center, 'library.state', {}), member)
  }
  const partsOf = (center: string) => {
    if (isOf(center) !== 'center') return null
    const g = cx.call(center, 'group.list', {}),
      sent = folderHosts.get(center) ?? [],
      members = mods().hubMembers(center),
      hosts = members.length ? members : sent.map((h) => h.host),
      joined = [...folderHubs].flatMap(([h, hub]) =>
        hub === center && members.length && !hosts.includes(h) ? [h] : [],
      )
    return [center, ...hosts.filter((h) => h !== center), ...joined].filter(H).flatMap((host) => {
      const { machine, group } = selfOf(host),
        off = host !== center && sent.some((h) => h.host === host && h.off),
        joins = joined.includes(host)
      return foldersOn(g, machine, joins ? null : group).map((x) => ({
        ...x,
        machine,
        host,
        off,
        joins,
        center: host === center,
      }))
    })
  }
  const partKey = (x: { host: string; group: GroupId; folder: string }) => `${x.host}/${x.group}/${x.folder}`
  const rowsOf = (hub: string) => {
    const errorOf = (host: string, x: Pick<FolderSync, 'group' | 'folder'>) => {
      const error = opened.get(hub)?.get(partKey({ host, group: x.group, folder: x.folder }))?.error
      return error && `${host === hub ? 'the center' : host}: ${error}`
    }
    const rows = (partsOf(hub) ?? []).map(({ group, folder, machine, host, off, joins, center }): FolderSync => {
      const isOpen = foldersOf(host).some((x) => x.group === group && x.folder === folder)
      const error = errorOf(host, { group, folder }) ?? errorOf(hub, { group, folder })
      return {
        group,
        folder,
        machine,
        ...(center ? { center: true } : joins ? { name: host } : { host }),
        conflicts: 0,
        ...(error && { error }),
        state: error
          ? 'error'
          : off
            ? 'paused'
            : joins && !isOpen
              ? 'waiting'
              : !center && !H(host).connected
                ? 'offline'
                : installing(host) || installing(hub)
                  ? 'installing'
                  : isOpen
                    ? 'synced'
                    : 'syncing',
      }
    })
    for (const r of rows)
      if (r.center && r.state !== 'error' && r.state !== 'installing')
        Object.assign(r, centerRow(rows.filter((x) => !x.center && x.group === r.group && x.folder === r.folder)))
    return rows
  }
  // The center's pass: it closes each folder that it opened and wants no more, and opens each one that is wanted.
  const syncFolders = (center: string) => {
    const parts = partsOf(center)
    if (!parts) return void (isOf(center) === 'over' && opened.delete(center)) // it closes none
    if (parts.length) install(center)
    const mine = opened.get(center) ?? opened.set(center, new Map()).get(center)!,
      want = new Set(parts.map(partKey)),
      up = (x: { host: string }) => H(x.host)?.connected
    for (const [k, x] of mine) if (!want.has(k) && up(x)) (openFolder(x.host, x, null), mine.delete(k))
    for (const { host, group, folder, path, off, joins } of parts) {
      if (off || joins || !up({ host })) continue // a machine that joined: its own human opens it
      const x = { host, group, folder },
        k = partKey(x)
      try {
        openFolder(host, x, path)
        mine.set(k, x)
      } catch (e) {
        mine.set(k, { ...x, error: (e as Error).message })
      }
    }
  }
  // as a port without the cap: the call refused, kind forge
  const can = (host: string, project: ProjectId, m: Method) => {
    const f = proj(host, project).forge
    if (f && !forgeCan(f, m)) throw new HostError('forge', `${FORGES[f.kind].name} cannot do ${m}`)
  }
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
  // As hostd's: why the workspace's tree can't change under it now, or null. terms: what runs in its terminals
  // (termsWhy), for an archive, a remove or a move, which end them.
  const busyWhy = (host: string, w: Workspace, terms = '') => {
    const chats = H(host).sessions.filter((s) => s.workspace.id === w.id),
      working = chats.filter((s) => midTurn(s.status)).length,
      tasks = chats.reduce((n, s) => n + (s.bg ?? 0), 0),
      shells = chats.reduce((n, s) => n + shellsOf(s.id), 0),
      runs = (w.running ?? 0) + (w.setup?.state === 'running' ? 1 : 0)
    const why = [
      working && `${working} chat(s) working`,
      tasks && `${tasks} background task(s) running`,
      shells && `${shells} shell run(s) going`,
      runs && `${runs} script(s) running`,
      terms,
    ].filter(Boolean)
    return why.length ? `workspace busy: ${why.join(', ')}` : null
  }
  const shellsOf = (id: SessionId) =>
    mods()
      .events(id)
      .reduce((n, e) => n + (e.type === 'shell' ? 1 : e.type === 'shell_end' ? -1 : 0), 0)
  const termsWhy = (host: string, id: string) => {
    const open = nativesIn(host, id).length,
      busy = cx.terms.filter((x) => x.host === host && x.workspace === id && x.busy).length
    return [open && `${open} chat(s) open in the agent's terminal`, busy && `${busy} terminal(s) running a program`]
      .filter(Boolean)
      .join(', ')
  }
  const nativesIn = (host: string, id: string) => {
    const chats = new Set(H(host).sessions.flatMap((s) => (s.workspace.id === id ? [s.id] : [])))
    return cx.natives.flatMap((x) => (x.host === host && chats.has(x.session) ? [x.session] : []))
  }
  const endTerms = (host: string, id: string) => {
    cx.endNatives(host, nativesIn(host, id))
    cx.terms.splice(0, Infinity, ...cx.terms.filter((x) => !(x.host === host && x.workspace === id)))
  }
  const dropWorkspace = (host: string, id: string) => {
    endTerms(host, id)
    const h = H(host)
    for (const s of h.sessions) if (s.workspace.id === id) mods().forget(s.id)
    h.sessions = h.sessions.filter((s) => s.workspace.id !== id)
    h.workspaces = h.workspaces.filter((w) => w.id !== id)
  }
  // A workspace row changed. Its chats share its object, so with a chat in it the whole host goes (hostd's wsChanged
  // sends the workspace and each of its chats).
  const wsRow = (host: string, w: Workspace) =>
    emit(
      H(host).sessions.some((s) => s.workspace.id === w.id)
        ? { type: 'hosts', host }
        : { type: 'hosts', host, change: { workspace: w } },
    )
  const projRow = (host: string, x: Project) => emit({ type: 'hosts', host, change: { project: x } })
  const blob = (token: string) => join(tmpdir(), `dd-mock-blob-${token.replace(/[^\w-]/g, '')}`) // a file: the TUI's ticket edit opens it in $VISUAL
  const reviews = new Map<string, Review>() // by the reviewed chat
  // pr.view's body, notes and threads by PR number, as GitHub keeps them: the PR edits change them. Times are fixed
  // when first read.
  const prData = new Map<number, Pick<PrDetail, 'body' | 'notes' | 'threads'>>()
  const VIEWER = 'you'
  const prOf = (n: number) => {
    const x = DEMO_PRS.find((x) => x.number === n)
    if (!x) throw new Error(`no pull requests found for ${n}`)
    let d = prData.get(n)
    if (!d) {
      const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
      prData.set(
        n,
        (d = {
          body: `${x.title}.\n\n- **Why:** the logs had no request ids.\n- **How:** a \`requestId\` field on every line.\n\nRefs #${x.number - 1}.`,
          // newest first, as hostd sorts them
          notes: [
            { kind: 'comment', id: `IC_${n}_3`, author: VIEWER, at: at(1), body: 'Pushed a fix for the header.' },
            {
              kind: 'comment',
              id: `IC_${n}_2`,
              author: 'someone',
              at: at(2),
              body: 'Does this log the request body too?',
            },
            {
              kind: 'review',
              id: `PRR_${n}_1`,
              author: 'reviewer',
              at: at(20),
              body: 'Redact the `authorization` header before you log it.',
              review: 'changes',
            },
            { kind: 'review', id: `PRR_${n}_0`, author: 'lead', at: at(45), body: '', review: 'approved' },
          ],
          threads: [
            {
              id: `PRRT_${n}_1`,
              path: 'src/log.ts',
              line: 2, // the mock's own diff has it: the card shows in All changes
              hunk: '@@ -0,0 +1,3 @@\n+export function log(msg: string) {\n+  console.log(new Date().toISOString(), msg);',
              resolved: false,
              outdated: false,
              comments: [
                { id: `PRRC_${n}_1`, author: 'reviewer', at: at(20), body: 'This logs the `authorization` header.' },
                { id: `PRRC_${n}_2`, author: x.author, at: at(15), body: 'Right, I will drop it.' },
              ],
            },
          ],
        }),
      )
    }
    return { x, d }
  }
  const threadOf = (n: number, id: string) => {
    const t = prOf(n).d.threads.find((t) => t.id === id)
    if (!t) throw new Error(`Could not resolve to a node with the global id of '${id}'`)
    return t
  }
  // only the viewer's own comments, as GitHub allows
  const myNote = (n: number, id: string) => {
    const { d } = prOf(n)
    const i = d.notes.findIndex((m) => m.id === id && m.kind === 'comment')
    if (i < 0) throw new Error(`Could not resolve to a node with the global id of '${id}'`)
    if (d.notes[i]!.author !== VIEWER)
      throw new Error(`${VIEWER} does not have the correct permissions to execute \`UpdateIssueComment\``)
    return i
  }
  const reran = new Set<string>() // pr.rerun's checks, by host#project#number#url: pending from then on (no GitHub starts them)
  const threads = new Map<string, ArtifactThread>() // artifact.comment's, by id, as hostd keeps them
  const gitName = (path: string) => path.replace(/^(\.\/)+/, '') // as hostd names a file (./a.md is a.md)
  // Scripts: one "dev" run script per workspace that prints a line a second while running.
  const scriptLogs = new Map<string, string>() // "host/workspace/name"
  const running = new Map<string, Timer>()
  const exits = new Map<string, number | null>()
  const times = new Map<string, { startedAt: number; endedAt?: number }>()
  const RUN = [
    { name: 'dev', title: 'Dev server', command: 'bun run dev', default: true },
    { name: 'test', command: 'bun test', default: false },
  ]
  // Its OSC 7501 reports out of the log, into Workspace.scriptStatus, as hostd reads them (protocol/osc-status.ts).
  const readers = new Map<string, ReturnType<typeof programStatus>>()
  const said = (host: string, workspace: WorkspaceId, name: string, st: ProgramStatus | null) => {
    const w = ws(host, workspace),
      all = { ...w.scriptStatus }
    if (st) all[name] = st
    else delete all[name]
    if (Object.keys(all).length) w.scriptStatus = all
    else delete w.scriptStatus
    wsRow(host, w)
  }
  const ended = (host: string, workspace: WorkspaceId, name: string) => {
    const st = ws(host, workspace).scriptStatus?.[name]
    if (st && !outlives(st)) said(host, workspace, name, null)
  }
  const scriptOut = (host: string, workspace: WorkspaceId, name: string, raw: string, delay = 0) =>
    setTimeout(() => {
      const k = `${host}/${workspace}/${name}`
      if (!readers.has(k)) readers.set(k, programStatus())
      const { text: chunk, status } = readers.get(k)!(raw)
      if (status !== undefined) said(host, workspace, name, status)
      scriptLogs.set(k, (scriptLogs.get(k) ?? '') + chunk)
      emit({ type: 'script', host, workspace, name, chunk })
    }, delay)
  // Workspace.running, as hostd keeps it
  const counted = (host: string, workspace: WorkspaceId) => {
    const w = ws(host, workspace),
      n = [...running.keys()].filter((k) => k.startsWith(`${host}/${workspace}/`)).length
    if (n) w.running = n
    else delete w.running
    wsRow(host, w)
  }
  const stopScript = (host: string, workspace: WorkspaceId, name: string) => {
    const k = `${host}/${workspace}/${name}`
    if (!running.has(k)) return
    clearInterval(running.get(k))
    running.delete(k)
    exits.set(k, null)
    times.get(k)!.endedAt = Date.now()
    ended(host, workspace, name)
    counted(host, workspace)
    emit({ type: 'scriptExit', host, workspace, name, code: null, ...times.get(k) })
  }

  const syncs = new Map<string, { ahead: number; behind: number }>() // workspace.git's moves, by host/workspace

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
    'project.create': (host, p) => {
      if (!dirName(p.name)) throw new Error('name must be a folder name')
      const t = treeOf(host)
      const parent = expand(host, p.parent),
        path = `${parent}/${p.name}`
      if (!t[parent]) throw new Error(`no such directory: ${p.parent}`)
      if (entry(t, path)) throw new Error(`${p.parent}/${p.name} exists already`)
      const to = p.forge,
        on = to && reposOf(host, to.kind),
        repo = to && `${to.owner}/${p.name}`
      if (on && repo && on.repos.some((r) => r.name === repo))
        throw new Error(`${repo} exists on ${FORGES[to.kind].name} already`)
      t[parent].push(`${p.name}*`)
      t[path] = []
      const url = on && repo ? `https://${on.host}/${repo}.git` : null
      if (on && repo)
        on.repos.unshift({ name: repo, private: true, updatedAt: new Date().toISOString(), description: '' })
      const x = { ...project(rid(), path, true), origin: url, approvedOrigin: url }
      H(host).projects.push(x)
      projRow(host, x)
      const made = on && repo ? { url: `https://${on.host}/${repo}` } : undefined
      return { project: x, ...(made && { repo: made }) }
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
    'project.remove': (host, p) => {
      const h = H(host)
      const inside = h.workspaces.filter((w) => w.projectId === p.id)
      if (inside.length && !p.force) throw new Error('project has workspaces; pass force')
      inside.forEach((w) => dropWorkspace(host, w.id))
      h.projects = h.projects.filter((x) => x.id !== p.id)
      emit(inside.length ? { type: 'hosts', host } : { type: 'hosts', host, change: { projectRemoved: p.id } })
      return {}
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
      for (const x of H(host).projects) {
        const i = p.ids.indexOf(x.id)
        if (i < 0) delete x.rank
        else x.rank = i
      }
      emit({ type: 'hosts', host }) // every project of the host
      return {}
    },
    'workspace.order': (host, p) => {
      proj(host, p.project)
      for (const id of p.ids)
        if (ws(host, id).projectId !== p.project) throw new Error(`no workspace ${id} in project ${p.project}`)
      for (const w of H(host).workspaces.filter((x) => x.projectId === p.project)) {
        const i = p.ids.indexOf(w.id)
        if (i < 0) delete w.rank
        else w.rank = i
      }
      emit({ type: 'hosts', host }) // every workspace of the project, and the chats that share their rows
      return {}
    },
    'workspace.create': (host, p) => {
      if (p.pr !== undefined && (p.branch !== undefined || p.mode !== 'worktree'))
        throw new Error('pr takes a worktree workspace and no branch') // hostd's makeWorkspace
      const h = H(host)
      const proj = h.projects.find((x) => x.id === p.project)
      if (!proj) throw new Error(`no project ${p.project}`)
      if (p.mode === 'worktree' && !proj.git) throw new Error(`not a git repo root: ${proj.path}`)
      if (p.mode === 'folder' && h.workspaces.some((w) => w.projectId === proj.id && w.mode === 'folder'))
        throw new Error(`project ${proj.name} already has a folder workspace`)
      const id = rid()
      const duck = DUCKS.find((d) => !h.workspaces.some((w) => w.projectId === proj.id && w.name === d)) ?? id // hostd's duckName, roughly
      let branch = p.mode === 'worktree' ? (p.branch ?? `dd/${p.name ?? duck}`) : null
      if (p.pr !== undefined) {
        const x = (proj.id === demo.id ? DEMO_PRS : []).find((x) => x.number === p.pr)
        if (!x) throw new Error(`no pull requests found for ${p.pr}`)
        if (x.state !== 'open') throw new Error(`PR #${p.pr} is ${x.state}`)
        branch = x.crossRepo ? `pr/${x.number}` : x.head
      }
      const taken = branch && h.workspaces.find((w) => w.projectId === proj.id && w.branch === branch)
      if (taken && p.ticket && !sameTicket(taken.ticket, p.ticket))
        throw new HostError('stale', 'The branch belongs to a workspace with a different ticket.')
      if (taken) return { ...taken, existing: true as const }
      const w: Workspace = {
        ...workspace(id, proj, branch),
        ticket: p.ticket ?? null,
        ...(p.mode === 'worktree' && { name: p.name || (p.pr ? `pr-${p.pr}` : duck) }),
      }
      h.workspaces.push(w)
      if (w.mode === 'worktree') {
        w.setup = { state: 'running' }
        scriptOut(host, w.id, 'setup', '$ bun install\n', 300)
        scriptOut(host, w.id, 'setup', 'installed 42 packages\n', 1200)
        setTimeout(() => {
          w.setup = { state: 'ok', code: 0 }
          emit({ type: 'scriptExit', host, workspace: w.id, name: 'setup', code: 0 })
          wsRow(host, w)
        }, 1500)
      }
      wsRow(host, w)
      return w
    },
    'workspace.list': (host, p) => H(host).workspaces.filter((w) => !p.project || w.projectId === p.project),
    'workspace.remove': (host, p) => {
      const w = ws(host, p.id)
      const open = termsWhy(host, w.id),
        why = w.archivedAt ? open : busyWhy(host, w, open)
      if (why && !p.force) throw new HostError('busy', `${why}; pass force to remove anyway`)
      dropWorkspace(host, p.id)
      emit({ type: 'hosts', host }) // its chats go with it
      return {}
    },
    'workspace.archive': (host, p) => {
      const w = ws(host, p.id)
      if (w.mode !== 'worktree') throw new Error(`workspace ${w.name} is a folder workspace; this takes a worktree`)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived already`)
      const chats = H(host).sessions.filter((s) => s.workspace.id === w.id)
      const why = busyWhy(host, w, termsWhy(host, w.id))
      if (why && !p.force) throw new HostError('busy', `${why}; pass force to archive anyway`)
      endTerms(host, w.id)
      for (const s of chats) {
        if (!s.archivedAt) mods().boardChat(host, s, 'gone') // as hostd's archive: out of its channels too
        mods().halt(s.id)
        mods().clearQueue(host, s)
        if (midTurn(s.status)) {
          mods().push(host, s.id, { type: 'error', message: 'stopped: workspace archived' })
        }
        if (midTurn(s.status) || s.status === 'released') mods().push(host, s.id, { type: 'status', status: 'idle' })
      }
      RUN.forEach((r) => stopScript(host, w.id, r.name))
      w.archivedAt = Date.now()
      delete w.port
      if (p.movedTo) w.movedTo = p.movedTo
      wsRow(host, w)
      return w
    },
    'workspace.restore': (host, p) => {
      const w = ws(host, p.id)
      if (!w.archivedAt) throw new Error(`workspace ${w.name} is not archived`)
      delete w.archivedAt
      delete w.movedTo
      w.port = newPort()
      wsRow(host, w)
      return w
    },
    // The mock tree is always dirty (workspace.status), so a switch needs force.
    'workspace.switch': (host, p) => {
      const w = ws(host, p.id)
      if (w.mode !== 'worktree') throw new Error(`workspace ${w.name} is a folder workspace; this takes a worktree`)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
      const chats = H(host).sessions.filter((s) => s.workspace.id === w.id)
      const why = busyWhy(host, w)
      if (why) throw new HostError('busy', why)
      let to = p.branch
      if (p.pr !== undefined) {
        const x = (w.projectId === demo.id ? DEMO_PRS : []).find((x) => x.number === p.pr)
        if (!x) throw new Error(`no pull requests found for ${p.pr}`)
        if (x.state !== 'open') throw new Error(`PR #${p.pr} is ${x.state}`)
        to = x.crossRepo ? `pr/${x.number}` : x.head
      }
      if (!to) throw new Error('pass branch or pr')
      if (to === w.branch) return w
      const other = H(host).workspaces.find((x) => x.projectId === w.projectId && x.branch === to && !x.archivedAt)
      if (other) return { ...other, existing: true as const }
      if (!p.force) throw new HostError('dirty', 'uncommitted changes; commit or archive first')
      const from = w.branch
      w.branch = to
      for (const s of chats) mods().push(host, s.id, { type: 'branch_switch', from, to })
      wsRow(host, w)
      return w
    },
    'workspace.diff': (host, p) => {
      ws(host, p.id)
      // A stack's lower PR as base: only this PR's own part.
      const written = H(host)
        .sessions.filter((s) => s.workspace.id === p.id)
        .flatMap((s) =>
          mods()
            .events(s.id)
            .flatMap((e) =>
              e.type === 'tool_call'
              && e.id.startsWith('mw')
              && mods()
                .events(s.id)
                .some((r) => r.type === 'tool_result' && r.id === e.id)
                ? [(e.input as { file_path: string }).file_path]
                : [],
            ),
        )
      // first: a refresh lists them before the file picked
      const patch =
        written
          .map(
            (f) =>
              `diff --git a/${f} b/${f}\nnew file mode 100644\n--- /dev/null\n+++ b/${f}\n@@ -0,0 +1 @@\n+written\n`,
          )
          .join('')
        + (p.turn === undefined && p.commit === undefined && !p.uncommitted && (!p.base || p.base === 'main')
          ? PATCH_BRANCH
          : PATCH_TURN)
      const commits = [
        { sha: 'c2'.padEnd(40, '0'), subject: 'wire the panel', at: Date.now() - 60_000 },
        { sha: 'c1'.padEnd(40, '0'), subject: 'start', at: Date.now() - 3_600_000 },
      ]
      if (p.turn !== undefined || p.commit !== undefined || p.uncommitted || p.pr !== undefined)
        return { patch, stat: stat(patch), commits }
      return {
        patch,
        stat: stat(patch).map((x) => ({ ...x, revertable: true })),
        at: { base: '0000000', head: '1111111', branch: ws(host, p.id).branch },
        commits,
      }
    },
    'workspace.revert': (host, p) => {
      const w = ws(host, p.id)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
      const why = busyWhy(host, w)
      if (why) throw new HostError('busy', why)
      return {}
    },
    // The mock's diffs name no trees (no git here, as hostd outside one), so no tree has the file.
    'workspace.blob': (host, p) => {
      ws(host, p.id)
      throw new Error(`no file ${p.path} in ${p.tree.slice(0, 7)}`)
    },
    'workspace.artifacts': (host, p): Artifact[] => {
      ws(host, p.id)
      // The branch's changed documents, as hostd lists them; the mock's files have no mtime: its last commit's.
      const auto = api['workspace.diff'](host, { id: p.id })
        .stat.filter(({ path }) => isDoc(path))
        .map(({ path }) => ({ path, kind: 'auto' as const, at: Date.now() - 60_000 }))
      const published = H(host)
        .sessions.filter((s) => s.workspace.id === p.id)
        .flatMap((s) =>
          mods()
            .events(s.id)
            .flatMap((e) => (e.type === 'artifact' ? [{ e, session: s.id }] : [])),
        )
      return mergeArtifacts(auto, published)
    },
    'artifact.threads': (host, p): ArtifactThread[] => (
      ws(host, p.id),
      [...threads.values()].filter((t) => t.ws === p.id && (p.path === undefined || t.path === gitName(p.path)))
    ),
    // hostd's checks and order (sent, then stored); the mock keeps no Labs state of its own (settings.labs).
    'artifact.comment': (host, p): ArtifactThread => {
      const w = ws(host, p.id)
      const path = gitName(p.path)
      if (!FILES.includes(path)) throw new Error(`not a file: ${p.path}`)
      const note = { by: 'human' as const, text: p.text, at: Date.now() }
      const was = p.thread ? threads.get(p.thread) : undefined
      if (p.thread && !was) throw new Error(`no thread ${p.thread}`)
      if (was && (was.ws !== w.id || was.path !== path)) throw new Error(`thread ${p.thread} is not on ${path}`)
      const to = was?.session ?? p.session
      if (!to) throw new Error('a new thread needs its chat (session)')
      const s = H(host).sessions.find((x) => x.id === to)
      if (!s) throw new Error(`no session ${to}`)
      if (s.workspace.id !== w.id) throw new Error(`chat ${s.id} is not in workspace ${w.name}`)
      const t: ArtifactThread = was
        ? { ...was, state: 'open', notes: [...was.notes, note] }
        : {
            id: `t${threads.size + 1}`,
            ws: w.id,
            path,
            ...(p.quote && { quote: p.quote }),
            session: s.id,
            state: 'open',
            at: note.at,
            notes: [note],
          }
      cx.call(host, 'session.send', { session: t.session, text: threadMessage(t, p.text) })
      threads.set(t.id, t)
      return t
    },
    'artifact.resolve': (_host, p): ArtifactThread => {
      const t = threads.get(p.thread)
      if (!t) throw new Error(`no thread ${p.thread}`)
      const next = { ...t, state: p.open ? ('open' as const) : ('resolved' as const) }
      threads.set(t.id, next)
      return next
    },
    'workspace.files': (host, p) => (ws(host, p.id), { files: FILES, truncated: false }),
    'workspace.read': (host, p) => {
      ws(host, p.id)
      const abs = expand(host, p.path),
        real = abs.startsWith('/') ? abs : undefined
      if (real ? !OUTSIDE.some((f) => expand(host, f) === real) : !FILES.includes(p.path))
        throw new Error(`no such file: ${p.path}`)
      if (p.as === 'bytes' && !byteType(p.path)) throw new Error(`not a type read as bytes: ${p.path}`)
      // The mock's one bytes file is logo.png: PIXEL's own type.
      if (p.as === 'bytes') return { path: p.path, size: 68, binary: true, truncated: false, text: null, data: PIXEL }
      if (real) {
        const text = `# ${p.path}\n\nmock contents\n`
        return { path: p.path, real, size: text.length, binary: false, truncated: false, text }
      }
      if (p.path.endsWith('.png')) return { path: p.path, size: 4096, binary: true, truncated: false, text: null }
      const big = p.path.endsWith('.log')
      const text = big ? 'line\n'.repeat(2000) : `// mock contents of ${p.path}\nexport const x = 1;\n`
      return { path: p.path, size: big ? 3 << 20 : text.length, binary: false, truncated: big, text }
    },
    'workspace.status': (host, p) => {
      const w = ws(host, p.id)
      return {
        branch: w.branch,
        baseBranch: w.branch && 'main',
        baseSha: w.mode === 'worktree' ? 'abc1234' : null,
        ahead: w.mode === 'worktree' ? 1 : null,
        behind: w.mode === 'worktree' ? 0 : null,
        dirty: 2,
        sessions: H(host)
          .sessions.filter((s) => s.workspace.id === w.id)
          .map((s) => ({
            id: s.id,
            agent: s.agent,
            title: s.title,
            status: s.status,
            costUsd: mods()
              .events(s.id)
              .reduce((n, e) => n + (e.type === 'turn_end' ? (e.costUsd ?? 0) : 0), 0),
          })),
        origin: proj(host, w.projectId).origin ?? null,
        upstream: w.branch && `origin/${w.branch}`,
        sync: w.branch ? { ...(syncs.get(`${host}/${w.id}`) ?? { ahead: 0, behind: 2 }) } : null,
        fetchedAt: Date.now() - 5 * 60_000,
        head: {
          sha: '4f2c1d0e9b8a7f6e5d4c3b2a1908f7e6d5c4b3a2',
          subject: 'mock: the last commit',
          at: Date.now() - 3600_000,
        },
        op: null,
        conflicts: [],
      }
    },
    // pull takes what is behind, push sends what is ahead.
    'workspace.git': (host, p) => {
      const w = ws(host, p.id),
        k = `${host}/${w.id}`,
        sync = syncs.get(k) ?? { ahead: 0, behind: 2 }
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
      const why = busyWhy(host, w)
      if (why && !p.force && p.op !== 'fetch' && p.op !== 'push') throw new HostError('busy', why)
      if (p.check && p.op !== 'stackRebase') throw new Error('check is for stackRebase only')
      if (p.op === 'stackContinue') throw new Error('no rebase under way')
      // as hostd: its own layer onto the layer below, pushed; its PR no longer behind
      if (p.op === 'stackRebase') {
        if (!p.onto) throw new Error('stackRebase needs onto: the branch below')
        if (p.check) return cx.call(host, 'workspace.status', p)
        const x = DEMO_PRS.find((y) => y.state === 'open' && y.head === w.branch)
        if (x) delete x.behind
      }
      if (p.op === 'pull') sync.behind = 0
      if (p.op === 'push') sync.ahead = 0
      syncs.set(k, sync)
      return cx.call(host, 'workspace.status', p)
    },
    // A round answered at once: a REJECT with two findings, the first of the round before fixed.
    'workspace.review': (host, p) => {
      const w = ws(host, p.id)
      if (w.archivedAt) throw new Error(`no workspace ${p.id}`)
      const target = p.session
        ? mods().find(host, p.session).s
        : H(host)
            .sessions.filter((s) => s.workspace.id === w.id && !s.reviewOf)
            .at(-1)
      if (!target) throw new Error(`workspace ${w.name} has no chat to review`)
      if (target.reviewOf) throw new Error('a reviewer chat is not reviewed')
      const r = cx.call(host, 'session.create', {
        workspace: w.id,
        agent: otherAgent(target.agent),
        permission: 'bypass',
        plan: false,
      })
      r.reviewOf = target.id
      delete r.keepWarm // hostd's review chat: none
      r.kind = chatKind(r)
      const v: Review = reviews.get(target.id) ?? { session: target.id, workspace: w.id, rounds: [] }
      r.title = `review: ${target.title}` // as hostd titles it
      for (const f of v.rounds.flatMap((x) => x.findings))
        if (f.state === 'open') Object.assign(f, { state: 'fixed', sha: '9a0e3b1c' })
      const n = v.rounds.length + 1
      r.check = { round: n, pass: false }
      v.rounds.push({
        round: n,
        sha: `4f1c2a${n}0e9b8a7f6e5d4c3b2a1908f7e6d5c4b3a2`,
        reviewer: r.id,
        agent: r.agent,
        pass: false,
        notes: '',
        since: n > 1 ? '2 commit(s), 3 file(s)' : null,
        posted: true,
        by: 'human',
        ts: Date.now(),
        criteria: [
          { id: 'c1', text: 'the task in the prompt is done', pass: false, evidence: 'the retry loop never ends' },
          {
            id: 'c2',
            text: 'tests and checks are not weakened (no stubs, skips, return true)',
            pass: true,
            evidence: 'bun test: 12 pass',
          },
        ],
        findings: [
          { id: `r${n}f1`, file: 'src/app.ts', line: 3, text: 'retries without a cap', state: 'open' },
          { id: `r${n}f2`, file: 'src/log.ts', line: 1, text: 'console.log left in', state: 'open' },
        ],
      })
      reviews.set(target.id, v)
      w.review = { session: target.id, round: n, pass: false }
      mods().push(host, target.id, { type: 'review', review: structuredClone(v) })
      wsRow(host, w)
      return r
    },
    'workspace.review_dismiss': (host, p) => {
      const v = reviews.get(p.session),
        f = v?.rounds.flatMap((x) => x.findings).find((x) => x.id === p.finding)
      if (!v || !f || f.state !== 'open') throw new Error(`no open finding ${p.finding}`)
      if (!p.reason.trim()) throw new Error('a dismissal needs a reason')
      Object.assign(f, { state: 'dismissed', reason: p.reason.trim() })
      mods().push(host, p.session, { type: 'review', review: structuredClone(v) })
      return v
    },
    'pr.list': (host, p) => {
      if (host !== 'local')
        return { prs: [], error: 'gh is not logged in; run `gh auth login` on this host', fetchedAt: Date.now() }
      const x = proj(host, p.project)
      if (!x.git)
        return {
          prs: [],
          error: 'fatal: not a git repository (or any of the parent directories): .git',
          fetchedAt: Date.now(),
        }
      // a copy, as hostd's wire gives: the lists domain freezes what lands, and pr.ready edits DEMO_PRS
      // GitLab's stand-in lists the demo's PRs at its own URLs
      const kind = x.forge?.kind ?? 'github'
      return {
        prs:
          x.id === demo.id || kind === 'gitlab'
            ? structuredClone(DEMO_PRS).map((y) => ({
                ...y,
                forge: kind,
                ...(kind === 'gitlab' && { url: `https://gitlab.com/me/legacy/-/merge_requests/${y.number}` }),
              }))
            : [],
        fetchedAt: Date.now(),
      }
    },
    'pr.view': (host, p) => {
      proj(host, p.project)
      if (!DEMO_PRS.some((x) => x.number === p.number))
        return {
          title: '',
          author: '',
          createdAt: '',
          body: '',
          labels: [],
          reviewers: [],
          checks: [],
          notes: [],
          threads: [],
          commits: [],
          files: [],
          viewer: '',
          error: `no pull requests found for ${p.number}`,
          fetchedAt: Date.now(),
        }
      const { x, d } = prOf(p.number)
      const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
      // the PR's Actions run, as GitHub links its jobs
      const job = (id: number) => x.url.replace(/pull\/\d+$/, `actions/runs/${7000 + x.number}/job/${id}`)
      const shown: PrCheck[] =
        x.checks === null
          ? []
          : [
              {
                name: 'test',
                state: x.checks === 'pending' ? 'pending' : x.checks,
                startedAt: at(3),
                ...(x.checks !== 'pending' && { completedAt: at(1) }),
                url: job(8000 + x.number),
                actions: true,
              },
              { name: 'Validate PR title', state: 'pass', startedAt: at(5), completedAt: at(4.9) },
              {
                name: 'lint',
                state: x.checks === 'fail' ? 'fail' : 'pass', // a failing PR fails two jobs: the list's shared ↻ and send
                startedAt: at(5),
                completedAt: at(4),
                url: job(9000 + x.number),
                actions: true,
              },
              { name: 'deploy preview', state: 'skipped' },
            ]
      const f = proj(host, p.project).forge
      const checks = shown.map((c): PrCheck => {
        // a port without log marks no check as having one
        if (c.actions && !forgeCan(f, 'pr.checkLog')) {
          const { actions: _, ...plain } = c
          c = plain
        }
        if (!reran.has(`${host}#${p.project}#${x.number}#${c.url}`)) return c
        const { completedAt: _, ...was } = c
        return { ...was, state: 'pending' }
      })
      const sha = (k: number) => `${x.number}${k}`.padEnd(40, 'a3f9')
      return {
        title: x.title,
        author: x.author,
        createdAt: at(24 * 60),
        body: d.body,
        labels: [
          { name: 'enhancement', color: 'a2eeef' },
          { name: 'logging', color: 'fbca04' },
        ],
        reviewers: [
          { login: 'lead', state: 'approved' },
          { login: 'reviewer', state: 'changes' },
          { login: 'someone', state: 'requested' },
        ],
        checks,
        notes: structuredClone(d.notes),
        threads: structuredClone(d.threads),
        // oldest first, as gh lists them
        commits: [
          { sha: sha(1), headline: `Start ${x.title.toLowerCase()}`, author: x.author, at: at(24 * 60) },
          { sha: sha(2), headline: 'Add a requestId field', author: x.author, at: at(60) },
          { sha: sha(3), headline: 'Drop the authorization header', author: x.author, at: at(10) },
        ],
        files: [
          { path: 'src/log.ts', added: 24, removed: 3 },
          { path: 'src/log.test.ts', added: 41, removed: 0 },
          { path: 'README.md', added: 2, removed: 1 },
        ],
        viewer: VIEWER,
        fetchedAt: Date.now(),
      }
    },
    // as hostd: the checks rerunPicks takes; a url must be a check of the PR's
    'pr.rerun': (host, p) => {
      can(host, p.project, 'pr.rerun')
      const v = cx.call(host, 'pr.view', { project: p.project, number: p.number })
      if (v.error) throw new Error(v.error)
      if (p.url && !isPrJob(v.checks, p.url)) throw new Error(NOT_PR_JOB)
      for (const c of rerunPicks(v.checks, p.url)) reran.add(`${host}#${p.project}#${p.number}#${c.url}`)
      return {}
    },
    'pr.ready': (host, p) => {
      can(host, p.project, 'pr.ready')
      proj(host, p.project)
      const x = DEMO_PRS.find((x) => x.number === p.number)
      if (!x?.draft) throw new Error(`PR #${p.number} is not a draft`)
      x.draft = false
      return {}
    },
    'pr.merge': (host, p) => {
      can(host, p.project, 'pr.merge')
      proj(host, p.project)
      const x = DEMO_PRS.find((x) => x.number === p.number)
      if (x?.state !== 'open' || x.draft) throw new Error(`PR #${p.number} is not open and ready`)
      Object.assign(x, { state: 'merged', mergedAt: new Date().toISOString() })
      return {}
    },
    // as GitHub: every open layer up to it, or none when one of them is a draft
    'pr.mergeStack': (host, p) => {
      can(host, p.project, 'pr.mergeStack')
      proj(host, p.project)
      const x = DEMO_PRS.find((x) => x.number === p.number),
        st = x?.state === 'open' ? x.stack : undefined
      if (!st) throw new Error(`PR #${p.number} is not an open layer of a stack`)
      const merges = DEMO_PRS.filter(
        (y) => y.state === 'open' && y.stack?.number === st.number && y.stack.position <= st.position,
      )
      const draft = merges.find((y) => y.draft)
      if (draft) throw new Error(`PR #${draft.number} is a draft`)
      const at = new Date().toISOString()
      for (const y of merges) Object.assign(y, { state: 'merged', mergedAt: at })
      // GitHub retargets the layer above onto the trunk
      const up = DEMO_PRS.find((y) => y.stack?.number === st.number && y.stack.position === st.position + 1)
      if (up) up.base = st.base
      return {}
    },
    // as hostd: GitHub refuses an unknown PR or id; noteEdit and noteDelete only the viewer's own comments
    'pr.edit': (host, p) => {
      can(host, p.project, 'pr.edit')
      proj(host, p.project)
      if (p.title === undefined && p.body === undefined && p.base === undefined)
        throw new Error('title, body or base must be given')
      const { x, d } = prOf(p.number)
      if (p.title !== undefined) x.title = p.title
      if (p.base !== undefined) x.base = p.base
      if (p.body !== undefined) d.body = p.body
      return {}
    },
    'pr.comment': (host, p) => {
      can(host, p.project, 'pr.comment')
      proj(host, p.project)
      const { d } = prOf(p.number)
      d.notes.unshift({
        kind: 'comment',
        id: `IC_${rid()}`,
        author: VIEWER,
        at: new Date().toISOString(),
        body: p.body,
      })
      return {}
    },
    'pr.noteEdit': (host, p) => {
      can(host, p.project, 'pr.noteEdit')
      proj(host, p.project)
      prOf(p.number).d.notes[myNote(p.number, p.id)]!.body = p.body
      return {}
    },
    'pr.noteDelete': (host, p) => {
      can(host, p.project, 'pr.noteDelete')
      proj(host, p.project)
      prOf(p.number).d.notes.splice(myNote(p.number, p.id), 1)
      return {}
    },
    'pr.reply': (host, p) => {
      can(host, p.project, 'pr.reply')
      proj(host, p.project)
      threadOf(p.number, p.thread).comments.push({
        id: `PRRC_${rid()}`,
        author: VIEWER,
        at: new Date().toISOString(),
        body: p.body,
      })
      return {}
    },
    'pr.resolve': (host, p) => {
      can(host, p.project, 'pr.resolve')
      proj(host, p.project)
      threadOf(p.number, p.thread).resolved = p.resolved
      return {}
    },
    'pr.updateBranch': (host, p) => {
      can(host, p.project, 'pr.updateBranch')
      proj(host, p.project)
      if (prOf(p.number).x.state !== 'open') throw new Error(`PR #${p.number} is not open`)
      return {}
    },
    'pr.close': (host, p) => {
      can(host, p.project, 'pr.close')
      proj(host, p.project)
      const { x } = prOf(p.number)
      if (x.state === 'open') x.state = 'closed' // gh only warns on a closed one
      return {}
    },
    'pr.checkLog': (host, p) => {
      can(host, p.project, 'pr.checkLog')
      // a client of the mock is never an older one: no number, no PR to check by
      const v = p.number && cx.call(host, 'pr.view', { project: p.project, number: p.number })
      if (!v || !isPrJob(v.checks, p.url)) throw new Error(NOT_PR_JOB)
      return {
        tail: "test\tRun tests\t  FAIL  src/log.test.ts > adds a requestId to every line\ntest\tRun tests\t  AssertionError: expected undefined to be 'r-1'\ntest\tRun tests\t##[error]Process completed with exit code 1.",
      }
    },
    'workspace.setTicket': (host, p) => {
      const w = ws(host, p.id)
      if (!sameTicket(w.ticket, p.expected))
        throw new HostError('stale', 'The workspace ticket changed. Open it again.')
      w.ticket = p.ticket
      wsRow(host, w)
      return w
    },
    'workspace.rename': (host, p) => {
      const w = ws(host, p.id)
      w.label = cleanName(p.label, 'label')
      wsRow(host, w)
      return w
    },
    // the dev script listens on its workspace's port, as hostd sees it (hostd/ports.ts)
    'host.ports': (host) => ({
      ports: [...running.keys()].flatMap((k, i) => {
        const [h, id, name] = k.split('/')
        const w = h === host && name === 'dev' ? cx.H(host).workspaces.find((x) => x.id === id) : undefined
        return w?.port === undefined
          ? []
          : [{ workspace: w.id, port: w.port, name: 'node', pid: 6000 + i, script: name }]
      }),
    }),
    // serve's mock runs a page's terminal as a plain shell, in no list
    'host.terms': (host) => ({
      terms: cx.terms.filter((x) => x.host === host).map(({ host: _, ...x }) => x),
      sessions: cx.natives.filter((x) => x.host === host).map((x) => x.session),
    }),
    'term.attach': () => {
      throw new Error('no terminal on a mock host')
    },
    'folders.pipe': noFolders,
    'folders.join': noFolders,
    'folders.dial': noFolders,
    'folders.hub': (host, { hub }) => {
      mods().fromHub(host)
      if (hub && mods().hubMembers(host).length) throw new HostError('hub', 'this host is the hub: it joins none')
      if (hub) folderHubs.set(host, hub)
      else folderHubs.delete(host)
      syncFolders(host)
      return {}
    },
    'folders.allow': (host, { path, ...name }) => {
      mods().fromHub(host)
      openFolder(host, name, path)
      return {}
    },
    'folders.allowed': (host) => {
      const { machine, group } = selfOf(host)
      return {
        machine,
        ...(group && { group }),
        folders: foldersOf(host).map((f) => ({ ...f, ...(installing(host) && { installing: true as const }) })),
      }
    },
    'folders.hosts': (host, { hosts }) => (folderHosts.set(host, hosts), syncFolders(host), {}),
    'folders.status': (host) => ({
      engine: { version: 'mock', ...(installing(host) && { installing: true as const }) },
      rows: rowsOf(host),
    }),
    'term.kill': (host, p) => {
      const left = cx.terms.filter((x) => !(x.host === host && x.workspace === p.workspace && x.n === p.n))
      cx.terms.splice(0, Infinity, ...left)
      return {}
    },
    'script.run': (host, p) => {
      const w = ws(host, p.workspace)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
      const name = p.name ?? 'dev'
      const s = RUN.find((r) => r.name === name)
      if (!s) throw new Error(`no run script ${name}`)
      stopScript(host, w.id, name)
      const k = `${host}/${w.id}/${name}`
      scriptLogs.set(k, '')
      readers.delete(k)
      if (w.scriptStatus?.[name]) said(host, w.id, name, null) // a run's status is its own
      times.set(k, { startedAt: Date.now() })
      let n = 0
      // dev says it works (OSC 7501), as a program that knows the protocol would
      scriptOut(host, w.id, name, `$ ${s.command}\n${name === 'dev' ? '\x1b]7501;state=working:app=bun\x07' : ''}`)
      running.set(
        k,
        setInterval(() => {
          if (name === 'dev')
            return scriptOut(host, w.id, name, `\x1b[32mlistening\x1b[0m on http://localhost:${w.port} (tick ${++n})\n`)
          scriptOut(host, w.id, name, '\x1b[1m3 pass\x1b[0m, 0 fail\n')
          clearInterval(running.get(k))
          running.delete(k)
          exits.set(k, 0)
          times.get(k)!.endedAt = Date.now()
          ended(host, w.id, name)
          counted(host, w.id)
          emit({ type: 'scriptExit', host, workspace: w.id, name, code: 0, ...times.get(k) })
        }, 1000),
      )
      counted(host, w.id)
      return { ...s, running: true, ...times.get(k) }
    },
    'script.stop': (host, p) => (ws(host, p.workspace), stopScript(host, p.workspace, p.name), {}),
    'script.list': (host, p) => {
      const w = ws(host, p.workspace)
      return {
        run: RUN.map((s) => {
          const k = `${host}/${w.id}/${s.name}`
          return { ...s, running: running.has(k), ...(exits.has(k) && { code: exits.get(k) }), ...times.get(k) }
        }),
      }
    },
    'script.log': (host, p) => {
      const w = ws(host, p.workspace)
      const name = p.name ?? 'setup'
      const fallback =
        name === 'setup' && w.setup?.state === 'failed' ? '$ bun install\nerror: lockfile out of date\n' : ''
      return { text: scriptLogs.get(`${host}/${w.id}/${name}`) ?? fallback, truncated: false }
    },
    // Mock blobs are a single chunk each: read returns all of it.
    // A fake bundle; the chats blob is real.
    // copy: that chat up to seq (hostd's), mid-turn too, a folder workspace in git too.
    'workspace.export': (host, p) => {
      const w = ws(host, p.id)
      const cut = p.copy?.seq
      const src = p.copy && mods().find(host, p.copy.session).s
      if (src && src.workspace.id !== w.id) throw new Error(`chat ${src.title} is not in workspace ${w.name}`)
      if (src && !proj(host, w.projectId).git)
        throw new Error(`workspace ${w.name} is not in git; a copy to another host takes a git repository`)
      if (!src && w.mode !== 'worktree')
        throw new Error(`workspace ${w.name} is a folder workspace; this takes a worktree`)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
      const chats = src ? [src] : H(host).sessions.filter((s) => s.workspace.id === w.id)
      const why = src ? null : busyWhy(host, w, termsWhy(host, w.id))
      if (why) throw new HostError('busy', why)
      const copied =
        src
        && mods()
          .events(src.id)
          .filter((e) => e.seq <= cut!)
      if (copied && !copied.some((e) => e.seq === cut)) throw new Error(`seq must be an event of session ${src.id}`)
      if (copied && !liveEvents(copied).some((e) => e.seq === cut))
        throw new Error(`event ${cut} of session ${src.id} was rewound away`) // hostd's eventAt
      const made = (text: string): BlobInfo => {
        const token = rid()
        writeFileSync(blob(token), text)
        return { token, size: text.length, sha256: 'mock' }
      }
      const moved: MovedChat[] =
        p.chats === false
          ? []
          : chats.map((s) => ({
              id: s.id,
              agent: s.agent,
              permission: s.permission,
              title: src ? (s.title.endsWith(' · fork') ? s.title : `${s.title} · fork`) : s.title,
              createdAt: s.createdAt,
              opts: {},
              events: copied ?? mods().events(s.id),
            }))
      return {
        bundle: made('bundle'),
        chats: made(JSON.stringify(moved)),
        meta: {
          workspace: w.id,
          name: w.name,
          ...(w.ticket && { ticket: w.ticket }),
          ...(w.label && { label: w.label }),
          branch: w.branch!,
          baseBranch: w.baseBranch,
          headSha: 'abc1234',
          checkpoint: 'def5678',
          tree: '0123abc',
          ownsBranch: true,
          origin: proj(host, w.projectId).origin ?? null,
          secretNames: secretNames(mods().hostOf(host) ?? {}),
          envDropped: [],
          lastSeqs: src ? {} : Object.fromEntries(chats.map((s) => [s.id, s.lastSeq])),
          ...(src
            && copied && {
              fork: {
                session: src.id,
                at: cut!,
                agent: src.agent,
                // hostd's modelOf: the chat's layer, else the model its last turn ran
                model:
                  src.model
                  ?? copied.findLast(
                    (e): e is Extract<SessionEvent, { type: 'turn_end' }> => e.type === 'turn_end' && !!e.model,
                  )?.model,
                title: src.title,
              },
            }),
        },
      }
    },
    // Diverged: the project here has a workspace on that branch (live: overwrite is refused as checked out). No revive.
    'workspace.import': (host, p) => {
      const h = H(host)
      const x = proj(host, p.project)
      let text = ''
      try {
        text = readFileSync(blob(p.chats.token), 'utf8')
      } catch {}
      const chats = JSON.parse(text || '[]') as MovedChat[]
      rmSync(blob(p.bundle.token), { force: true })
      rmSync(blob(p.chats.token), { force: true })
      // hostd's rule: the project's approved origin, as project.match
      if (p.meta.origin && x.approvedOrigin && originKey(p.meta.origin) !== originKey(x.approvedOrigin))
        throw new Error(
          `project ${x.name} here is ${x.approvedOrigin}, not ${p.meta.origin}; pick the project of that origin`,
        )
      const f = p.meta.fork
      // A copy (hostd's copyIn): a new workspace (workspace.create's name and branch), its chat made as session.create
      // (this host's default permission), then the events, unresolved messages closed, and a forked event naming the
      // source; the source's agent where it is on here, else the first one on.
      if (f) {
        const c = chats[0]
        if (chats.length !== 1 || c!.id !== f.session) throw new Error('a copy carries its one chat')
        const on = (a: AgentKind) => agentOn(mods().hostOf(host), a)
        const agent = on(c!.agent) ? c!.agent : AGENTS.find(on)
        if (!agent) throw new HostError('refused', 'every agent is turned off on this host') // before a workspace is made
        const w = cx.call(host, 'workspace.create', { project: x.id, mode: 'worktree' })
        let s: Session
        try {
          s = cx.call(host, 'session.create', { workspace: w.id, agent })
          delete s.keepWarm // hostd's copy: none
        } catch (e) {
          cx.call(host, 'workspace.remove', { id: w.id, undoImport: true, force: true }) // hostd's rollback
          throw e
        }
        s.title = c!.title
        mods().setEvents(
          s.id,
          c!.events.map((e) => ({ ...e, session: s.id })),
        )
        s.lastSeq = c!.events.at(-1)?.seq ?? 0
        const closed = new Set(c!.events.flatMap((e) => (e.type === 'message_resolved' ? [e.id] : [])))
        for (const e of c!.events)
          if (e.type === 'message' && !closed.has(e.id))
            mods().push(host, s.id, { type: 'message_resolved', id: e.id, delivered: false })
        mods().push(host, s.id, {
          type: 'forked',
          from: f.session,
          at: f.at,
          agent: f.agent,
          ...(f.model && { model: f.model }),
          fromHost: p.fromHost,
          title: f.title,
        })
        return w
      }
      let branch = p.meta.branch
      const there = h.workspaces.find((w) => w.projectId === x.id && w.branch === branch)
      if (there && !p.onDiverged)
        throw new HostError('diverged', `diverged: branch ${branch} here has commits the moved one lacks`)
      if (there && p.onDiverged === 'overwrite' && !there.archivedAt)
        throw new Error(`branch ${branch} is checked out in another worktree here`)
      if (there && p.onDiverged === 'rename') branch = `${branch}-moved-1`
      const w: Workspace = {
        ...workspace(rid(), x, branch),
        name: p.meta.name,
        ticket: p.meta.ticket ?? null,
        ...(p.meta.label && { label: p.meta.label }),
        movedFrom: { host: p.fromHost, workspace: p.meta.workspace },
      }
      h.workspaces.push(w)
      for (const c of chats) {
        const s: Session = {
          ...session(rid(), c.agent, 'idle', c.title, w),
          agentSessionId: null,
          movedFrom: { host: p.fromHost, session: c.id },
        }
        h.sessions.push(s)
        // Not push: a live event for a chat no one subscribed to yet would make the app subscribe past its history.
        s.lastSeq = (c.events.at(-1)?.seq ?? 0) + 1
        mods().setEvents(s.id, [
          ...c.events.map((e) => ({ ...e, session: s.id })),
          { type: 'moved', fromHost: p.fromHost, session: s.id, seq: s.lastSeq, ts: Date.now() },
        ])
      }
      wsRow(host, w)
      return w
    },
    'blob.read': (_, p) => {
      let data: string
      try {
        data = readFileSync(blob(p.token)).toString('base64')
      } catch {
        throw new Error('no such blob')
      }
      rmSync(blob(p.token), { force: true })
      return { data, eof: true }
    },
    'blob.write': (_, p) => {
      const token = p.token ?? rid()
      appendFileSync(blob(token), Buffer.from(p.data, 'base64'))
      return { token, path: blob(token) }
    },
    // The mock's hosts keep no files: an empty set, so nothing is in it to read.
    'archive.list': () => ({ files: [], list: '1', roots: [] }),
    'archive.read': (_, p) => {
      throw new Error(`${p.path} is not in the archive set`)
    },
    // No mock host pulls its members: a hub's archive is empty.
    'archive.status': () => ({ hosts: {}, root: '/home/mock/.duckdock/archive' }),
    'archive.now': (_, p) => {
      throw new Error(`${p.host} is no member of this hub`)
    },
    'archive.restoreTo': (_, p) => {
      throw new Error(`${p.to} is no connected member`)
    },
    'archive.write': () => ({ skipped: true }), // the mock's hosts keep no files
    'archive.clean': () => ({ files: 0, bytes: 0 }),
    'archive.restore': (_, p) => {
      throw new Error(`restore ${p.stamp}: its state.db is not written`)
    },
  } satisfies Partial<Handlers>
  // A message's attachments' blobs, as hostd's blobs.reader.
  const blobReader = (tokens: string[]) => {
    const read = new Set<string>(tokens)
    return {
      take(token: string, at: number, size: number, max: number) {
        let buf: Buffer
        try {
          buf = readFileSync(blob(token))
        } catch {
          throw new Error('no such blob')
        }
        read.add(token)
        if (size > max) return null
        if (at + size > buf.length) throw new Error('an attachment runs past its blob')
        return buf.subarray(at, at + size)
      },
      done: () => read.forEach((t) => rmSync(blob(t), { force: true })),
    }
  }
  const blobHold = (buf: Buffer) => {
    const token = rid()
    writeFileSync(blob(token), buf)
    return token
  }
  return { api, blobReader, blobHold, syncFolders }
}
