// The hosts' workspaces: made, archived, switched, reviewed and synced with git. Composed with the modules of their
// projects, folders, files, PRs, scripts and moves.
import { DUCKS } from '../../lib/ducks.ts'
import { Duration } from '../../lib/time.ts'
import { chatKind, cleanName, HostError, midTurn, otherAgent, sameTicket, taskRepos } from '../../protocol.ts'
import type { Params, Review, Workspace } from '../../protocol.ts'
import { createFiles } from './files.ts'
import { createFolders } from './folders.ts'
import type { Ctx, Deps, Handlers, Seed } from './index.ts'
import { createProjects } from './projects.ts'
import { createPrs } from './prs.ts'
import { createScripts } from './scripts.ts'
import { DEMO_PRS, newPort, rid, workspace } from './seed.ts'
import { createTransfer } from './transfer.ts'
import { createRows, isWorktree, noAgents, notArchived, ofTask } from './workspaces-core.ts'

export function createWorkspaces(cx: Deps, mods: () => Ctx, seed: Seed) {
  const { H, ws, proj, emit } = cx
  const rows = createRows(cx, mods),
    { chatsIn, treesOf, wsRow, termsWhy, endTerms, busyWhy } = rows
  const dropWorkspace = (host: string, id: string) => {
    for (const x of treesOf(host, id)) dropWorkspace(host, x.id)
    endTerms(host, id)
    const h = H(host)
    for (const s of chatsIn(host, id)) mods().forget(s.id)
    h.sessions = h.sessions.filter((s) => s.workspace.id !== id)
    h.workspaces = h.workspaces.filter((w) => w.id !== id)
  }
  const { api: prs, branchOf } = createPrs(cx, seed)
  const { api: scripts, stopAll, setup } = createScripts(cx, rows)
  const { api: folders, syncFolders } = createFolders(cx, mods)
  const { api: transfer, ...blobs } = createTransfer(cx, mods, rows)
  const reviews = new Map<string, Review>() // by the reviewed chat
  const termAt = (host: string, p: Pick<Params<'term.kill'>, 'workspace' | 'n'>) => {
    const x = cx.terms.find((y) => y.host === host && y.workspace === p.workspace && y.n === p.n)
    if (!x) throw new Error('no such terminal')
    return x
  }
  const freeTerm = (host: string, at?: Workspace['id']) => {
    let n = 1
    while (cx.terms.some((y) => y.host === host && y.workspace === at && y.n === n)) n++
    return n
  }
  const cleared = new Set<string>() // screen.clear's, by host/project
  const syncs = new Map<string, { ahead: number; behind: number }>() // workspace.git's moves, by host/workspace
  const syncOf = (host: string, w: Workspace) => ({ ...(syncs.get(`${host}/${w.id}`) ?? { ahead: 0, behind: 2 }) })

  // hostd's makeTask: every refusal before a row is made, so nothing goes back.
  const makeTask = (host: string, p: Params<'workspace.create'>) => {
    const h = H(host),
      x = proj(host, p.project),
      can = taskRepos(x, h.projects)
    if (p.pr !== undefined) throw new Error('pr takes a worktree workspace and no branch')
    const repos = [...new Set(p.repos)].map((r) => {
      const y = can.find((z) => z.id === r)
      if (!y) throw new Error(`project ${r} is not a repository in ${x.name}`)
      return y
    })
    if (!repos.length) throw new Error('a task takes repos')
    const id = rid(),
      ids = new Set([x, ...repos].map((y) => y.id)),
      used = new Set(h.workspaces.flatMap((w) => (ids.has(w.projectId) ? [w.name] : [])))
    const name = p.name || (DUCKS.find((d) => !used.has(d)) ?? id),
      branch = `dd/${name}`
    for (const y of repos) {
      const taken = h.workspaces.find((w) => w.projectId === y.id && w.branch === branch)
      if (taken) throw new Error(`${y.name}: branch ${branch} is workspace ${taken.name}'s`)
    }
    const dir = `${x.path}/.duckdock/${id}`
    const task: Workspace = { ...workspace(id, x, null), name, dir, mode: 'task', ticket: p.ticket ?? null }
    if (p.label) task.label = cleanName(p.label, 'label')
    const trees = repos.map((y) => ({
      ...workspace(rid(), y, branch),
      name,
      dir: dir + y.path.slice(x.path.length),
      parent: task.id,
    }))
    h.workspaces.push(task, ...trees)
    for (const w of trees) setup(host, w)
    for (const w of [task, ...trees]) wsRow(host, w)
    return task
  }

  // As hostd's server/workspace.ts.
  const ofLine = (held: boolean) => (held ? 'workspace busy: a factory item works in it' : null)
  const api = {
    ...createProjects(cx, mods, seed).api,
    ...createFiles(cx, mods, rows).api,
    ...prs,
    ...scripts,
    ...folders,
    ...transfer,
    'workspace.create': (host, p) => {
      if (p.mode === 'task') return makeTask(host, p)
      if (p.pr !== undefined && (p.branch !== undefined || p.mode !== 'worktree'))
        throw new Error('pr takes a worktree workspace and no branch') // hostd's makeWorkspace
      const h = H(host)
      const x = proj(host, p.project)
      if (p.mode === 'worktree' && !x.git) throw new Error(`not a git repo root: ${x.path}`)
      if (p.mode === 'folder' && h.workspaces.some((w) => w.projectId === x.id && w.mode === 'folder'))
        throw new Error(`project ${x.name} already has a folder workspace`)
      const id = rid()
      const duck = DUCKS.find((d) => !h.workspaces.some((w) => w.projectId === x.id && w.name === d)) ?? id // hostd's duckName, roughly
      let branch = p.mode === 'worktree' ? (p.branch ?? `dd/${p.name ?? duck}`) : null
      if (p.pr !== undefined) branch = branchOf(x.id, p.pr)
      const taken = branch && h.workspaces.find((w) => w.projectId === x.id && w.branch === branch)
      if (taken && p.ticket && !sameTicket(taken.ticket, p.ticket))
        throw new HostError('stale', 'The branch belongs to a workspace with a different ticket.')
      if (taken) return { ...taken, existing: true as const }
      const w: Workspace = {
        ...workspace(id, x, branch),
        ticket: p.ticket ?? null,
        ...(p.mode === 'worktree' && { name: p.name || (p.pr ? `pr-${p.pr}` : duck) }),
      }
      h.workspaces.push(w)
      if (w.mode === 'worktree') setup(host, w)
      wsRow(host, w)
      return w
    },
    'workspace.list': (host, p) => H(host).workspaces.filter((w) => !p.project || w.projectId === p.project),
    'workspace.remove': (host, p) => {
      const w = ws(host, p.id)
      ofTask(w)
      const open = termsWhy(host, w.id),
        why = (w.archivedAt ? open : busyWhy(host, w, open)) || ofLine(mods().worksIn(w.id))
      if (why && !p.force) throw new HostError('busy', `${why}; pass force to remove anyway`)
      dropWorkspace(host, p.id)
      emit({ type: 'hosts', host }) // its chats go with it
      return {}
    },
    'project.remove': (host, p) => {
      const h = H(host)
      const inside = h.workspaces.filter((w) => w.projectId === p.id)
      const held = inside.find((w) => w.parent)
      if (held) throw new Error(`project ${proj(host, p.id).name} is in task ${held.name}; remove the task first`)
      if (inside.length && !p.force) throw new Error('project has workspaces; pass force')
      inside.forEach((w) => dropWorkspace(host, w.id))
      h.projects = h.projects.filter((x) => x.id !== p.id)
      emit(inside.length ? { type: 'hosts', host } : { type: 'hosts', host, change: { projectRemoved: p.id } })
      return {}
    },
    'workspace.archive': (host, p) => {
      const w = ws(host, p.id)
      if (w.mode !== 'task') isWorktree(w)
      if (w.archivedAt) throw new Error(`workspace ${w.name} is archived already`)
      const why = busyWhy(host, w, termsWhy(host, w.id)) ?? (p.movedTo ? null : ofLine(mods().needsTree(w.id)))
      if (why && !p.force) throw new HostError('busy', `${why}; pass force to archive anyway`)
      endTerms(host, w.id)
      for (const s of chatsIn(host, w.id)) {
        if (!s.archivedAt) mods().boardChat(host, s, 'gone') // as hostd's archive: out of its channels too
        mods().halt(s.id)
        mods().clearQueue(host, s)
        if (midTurn(s.status)) mods().push(host, s.id, { type: 'error', message: 'stopped: workspace archived' })
        if (midTurn(s.status) || s.status === 'released') mods().push(host, s.id, { type: 'status', status: 'idle' })
      }
      for (const x of [...treesOf(host, w.id), w]) {
        stopAll(host, x)
        x.archivedAt = Date.now()
        delete x.port
        if (x !== w) wsRow(host, x)
      }
      if (p.movedTo) w.movedTo = p.movedTo
      wsRow(host, w)
      return w
    },
    'workspace.restore': (host, p) => {
      const w = ws(host, p.id)
      ofTask(w)
      if (!w.archivedAt) throw new Error(`workspace ${w.name} is not archived`)
      for (const x of [...treesOf(host, w.id), w]) {
        delete x.archivedAt
        delete x.movedTo
        x.port = newPort()
        if (x !== w) wsRow(host, x)
      }
      wsRow(host, w)
      return w
    },
    // The mock tree is always dirty (workspace.status), so a switch needs force.
    'workspace.switch': (host, p) => {
      const w = ws(host, p.id)
      isWorktree(w)
      notArchived(w)
      const why = busyWhy(host, w)
      if (why) throw new HostError('busy', why)
      const to = p.pr === undefined ? p.branch : branchOf(w.projectId, p.pr)
      if (!to) throw new Error('pass branch or pr')
      if (to === w.branch) return w
      const other = H(host).workspaces.find((x) => x.projectId === w.projectId && x.branch === to && !x.archivedAt)
      if (other) return { ...other, existing: true as const }
      if (!p.force) throw new HostError('dirty', 'uncommitted changes; commit or archive first')
      const from = w.branch
      w.branch = to
      for (const s of chatsIn(host, w.id)) mods().push(host, s.id, { type: 'branch_switch', from, to })
      wsRow(host, w)
      return w
    },
    'workspace.revert': (host, p) => {
      const w = ws(host, p.id)
      notArchived(w)
      const why = busyWhy(host, w)
      if (why) throw new HostError('busy', why)
      return {}
    },
    'workspace.status': (host, p) => {
      const w = ws(host, p.id)
      return {
        branch: w.branch,
        baseBranch: w.branch && (w.baseBranch ?? 'main'),
        baseSha: w.mode === 'worktree' ? 'abc1234' : null,
        ahead: w.mode === 'worktree' ? 1 : null,
        behind: w.mode === 'worktree' ? 0 : null,
        dirty: 2,
        sessions: chatsIn(host, w.id).map((s) => ({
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
        sync: w.branch ? syncOf(host, w) : null,
        fetchedAt: Date.now() - 5 * Duration.Minute,
        head: {
          sha: '4f2c1d0e9b8a7f6e5d4c3b2a1908f7e6d5c4b3a2',
          subject: 'mock: the last commit',
          at: Date.now() - Duration.Hour,
        },
        op: null,
        conflicts: [],
      }
    },
    // pull takes what is behind, push sends what is ahead.
    'workspace.git': (host, p) => {
      const w = ws(host, p.id),
        sync = syncOf(host, w)
      notArchived(w)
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
      syncs.set(`${host}/${w.id}`, sync)
      return cx.call(host, 'workspace.status', p)
    },
    // A round answered at once: a REJECT with two findings, the first of the round before fixed.
    'workspace.review': (host, p) => {
      const w = ws(host, p.id)
      if (w.archivedAt) throw new Error(`no workspace ${p.id}`)
      const target = p.session ? mods().find(host, p.session).s : chatsIn(host, w.id).findLast((s) => !s.reviewOf)
      if (!target) throw new Error(`workspace ${w.name} has no chat to review`)
      if (target.reviewOf) throw new Error('a reviewer chat is not reviewed')
      const r = cx.call(host, 'session.create', {
        workspace: w.id,
        agent: otherAgent(target.agent),
        permission: 'bypass',
        plan: false,
        box: {},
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
    // serve's mock runs a page's terminal as a plain shell, in no list
    'host.terms': (host) => ({
      terms: cx.terms.filter((x) => x.host === host).map(({ host: _, end: __, ...x }) => x),
      sessions: cx.natives.filter((x) => x.host === host).map((x) => x.session),
    }),
    'term.attach': () => {
      throw new Error('no terminal on a mock host')
    },
    'screen.attach': () => {
      throw new HostError('browser', 'no screen on a mock host')
    },
    'screen.clear': (host, p) => {
      cleared.add(`${host}/${p.project}`)
      return {}
    },
    'screen.profiles': (host) =>
      cx.hosts
        .find((h) => h.name === host)!
        .projects.filter((p) => !cleared.has(`${host}/${p.id}`))
        .slice(0, 2)
        .map((p, i) => ({ project: p.id, bytes: (212 - i * 170) * 1024 ** 2 })),
    'screen.devices': () => [{ id: 'android:emulator-5554', name: 'Pixel 9', serial: 'emulator-5554' }],
    'screen.look': noAgents,
    'screen.logs': noAgents,
    'screen.open': noAgents,
    'screen.act': noAgents,
    'term.box': noAgents,
    'term.agent_list': noAgents,
    'term.agent_open': noAgents,
    'term.agent_send': noAgents,
    'term.agent_read': noAgents,
    'term.agent_wait': noAgents,
    'term.give': (host, p) => {
      const x = termAt(host, p)
      if (p.session) x.agent = p.session
      else delete x.agent
      return {}
    },
    'term.kill': (host, p) => {
      const left = cx.terms.filter((x) => !(x.host === host && x.workspace === p.workspace && x.n === p.n))
      cx.terms.splice(0, Infinity, ...left)
      return {}
    },
    'term.open': (host, p) => {
      const at = p.workspace === undefined ? '/home/duck' : ws(host, p.workspace).dir
      const x = { n: freeTerm(host, p.workspace), id: crypto.randomUUID() }
      cx.terms.push({ ...x, workspace: p.workspace, dir: p.dir ?? at, host, name: 'sh', busy: false, at: Date.now() })
      return x
    },
    'term.rename': (host, p) => {
      const x = termAt(host, p)
      if (p.label.trim()) x.label = cleanName(p.label, 'label')
      else delete x.label
      return {}
    },
    'term.move': (host, p) => {
      const x = termAt(host, p)
      if (p.to === p.workspace) throw new Error('the terminal is there already')
      if (p.to !== undefined) ws(host, p.to)
      const n = freeTerm(host, p.to)
      x.end?.()
      Object.assign(x, { workspace: p.to, n, end: undefined, agent: undefined })
      return { n }
    },
  } satisfies Partial<Handlers>
  return { api, ...blobs, syncFolders }
}
