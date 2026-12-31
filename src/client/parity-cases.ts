// The mock follows hostd's rules: each case runs on the mock (client/parity.test.ts) and on a real hostd
// (hostd/parity.test.ts), on a fresh side of its own, and checks the same refusals and results on both.
import { expect, test } from 'bun:test'

import {
  isKind,
  type FactoryItem,
  type Method,
  type Params,
  type PermissionMode,
  type ProjectId,
  type Result,
  type Session,
  type Until,
  waitOf,
  whyText,
  type Workspace,
  type Place,
  placeOf,
} from '../protocol.ts'
import { asProjectId, asSessionId } from '../protocol/ids.ts'
import { until } from '../test-hostd.ts'

interface Side {
  call<M extends Method>(m: M, p: Params<M>): Promise<Result<M>>
  repo(): Promise<string> // a git repo with a commit, not yet a project
  folder(): Promise<{ path: string; repos: string[] }> // a plain folder with two git repos in it, no projects yet
  dirty(w: Workspace): Promise<void> // uncommitted changes in its tree
  working(session: string): Promise<void> // till the chat is mid-turn (its agent never ends the turn)
  // a project on the factory line, and a ticket its tracker reads (its body and blocked-by links as given); epic: an
  // epic's key whose tickets are all done
  line(): Promise<{
    project: ProjectId
    ticket(key: string, body: string, blockedBy?: string[]): Promise<void>
    epic(): Promise<string>
  }>
  // a line's project with an item blocked by an open ticket and one at pr; call: its host's (a line that builds)
  offQueue(): Promise<{ call: Side['call']; project: ProjectId; blocked: string; pr: string; at: Place }>
  stop(): Promise<void>
}

const refusal = (p: Promise<unknown>) =>
  p.then(
    () => 'no refusal',
    (e: Error) => e.message,
  )

// A worktree workspace whose setup is over (the mock's runs for a second): till then it is busy.
async function worktree(s: Side, project: ProjectId) {
  const w = await s.call('workspace.create', { project, mode: 'worktree' })
  await until(async () =>
    (await s.call('workspace.list', { project })).some((x) => x.id === w.id && x.setup?.state !== 'running'),
  )
  return w
}

export function parityCases(name: string, make: () => Promise<Side>) {
  const on = (what: string, f: (s: Side) => Promise<void>) =>
    test(`${name}: ${what}`, async () => {
      const s = await make()
      try {
        await f(s)
      } finally {
        await s.stop()
      }
    })

  on("settings.group's empty env and mcp leave the app layer without them, dock.json's gone under it", async (s) => {
    await s.call('settings.dock', {
      dock: { branchPrefix: 'x/', env: { A: '1' }, mcp: { docs: { command: 'd', repos: [] } } },
    })
    await s.call('settings.group', { env: {}, mcp: {} })
    const { app } = await s.call('settings.get', {})
    expect([app?.branchPrefix, app && 'env' in app, app && 'mcp' in app]).toEqual(['x/', false, false])
  })

  on("the update rule: a host's own over its group's, its group's over every host's", async (s) => {
    const rule = async () => {
      const { app, host } = await s.call('settings.get', {})
      return host.autoUpdate ?? app?.autoUpdate
    }
    await s.call('settings.dock', { dock: { autoUpdate: 'quiet' } })
    await s.call('settings.group', {})
    expect(await rule()).toBe('quiet')
    await s.call('settings.group', { autoUpdate: '22:00-06:00' })
    expect(await rule()).toBe('22:00-06:00')
    await s.call('settings.setHost', { patch: { autoUpdate: 'off' } })
    expect(await rule()).toBe('off')
    expect(await refusal(s.call('settings.setHost', { patch: { autoUpdate: '03:00-03:00' } }))).toContain('autoUpdate')
  })

  on('a folder workspace takes no PR; the feed refuses an unknown project', async (s) => {
    const { id: project, name } = await s.call('project.add', { path: await s.repo() })
    expect(await refusal(s.call('workspace.create', { project, mode: 'folder', pr: 1 }))).toBe(
      'pr takes a worktree workspace and no branch',
    )
    await s.call('workspace.create', { project, mode: 'folder' })
    expect(await refusal(s.call('workspace.create', { project, mode: 'folder' }))).toBe(
      `project ${name} already has a folder workspace`,
    )
    expect(await refusal(s.call('board.say', { project: asProjectId('nope'), text: 'hi' }))).toBe('no project nope')
  })

  on('a task has a worktree of each repository, and archives, restores and goes whole', async (s) => {
    const at = await s.folder(),
      add = async (path: string) => (await s.call('project.add', { path })).id
    const project = await add(at.path),
      repos = [await add(at.repos[0]!), await add(at.repos[1]!)],
      other = await add(await s.repo())
    const make = (extra: object) => s.call('workspace.create', { project, mode: 'task', ...extra })
    const rows = async () =>
      (await s.call('workspace.list', {})).filter((w) => w.projectId === project || repos.includes(w.projectId))
    expect(await refusal(make({}))).toBe('a task takes repos')
    expect(await refusal(make({ repos: [other] }))).toStartWith(`project ${other} is not a repository in `)
    expect(await rows()).toEqual([])

    const task = await make({ repos, name: 'pay' })
    const trees = (await rows()).filter((w) => w.parent === task.id)
    expect(trees.map((w) => [w.projectId, w.mode, w.name, w.dir.startsWith(`${task.dir}/`)])).toEqual(
      repos.map((r) => [r, 'worktree', 'pay', true]),
    )
    expect(new Set(trees.map((w) => w.branch)).size).toBe(1)
    const id = trees[0]!.id,
      repo = at.repos[0]!.split('/').pop()
    const whole = `workspace pay (${repo}) is part of a task; use the task`
    expect([
      await refusal(s.call('session.create', { workspace: id, agent: 'claude' })),
      await refusal(s.call('workspace.switch', { id, branch: 'dd-other' })),
      await refusal(s.call('workspace.export', { id })),
      await refusal(s.call('workspace.archive', { id, force: true })),
      await refusal(s.call('workspace.restore', { id })),
      await refusal(s.call('workspace.remove', { id, force: true })),
      await refusal(s.call('project.remove', { id: repos[0]!, force: true })),
      await refusal(make({ repos, name: 'pay' })),
    ]).toEqual([
      ...Array<string>(6).fill(whole),
      `project ${repo} is in task pay; remove the task first`,
      `${repo}: branch ${trees[0]!.branch} is workspace pay's`,
    ])
    // moved to another host: the whole task, into a folder with each of its repositories
    expect(await refusal(s.call('workspace.exportTask', { id }))).toBe(
      'workspace pay is a worktree workspace; this takes a task',
    )
    const bundle = { token: 'none', size: 0, sha256: '' },
      git = { headSha: '', checkpoint: '', tree: '', ownsBranch: true }
    const moved = {
      trees: [{ workspace: id, path: 'gone', bundle, branch: 'pay', origin: null, ...git }],
      meta: { workspace: task.id, name: 'pay', secretNames: [], envDropped: [], lastSeqs: {} },
    }
    expect(
      await refusal(s.call('workspace.importTask', { project, ...moved, chats: bundle, fromHost: 'a' })),
    ).toEndWith(' here has no repository for gone; add it there first')
    const chat = await s.call('session.create', { workspace: task.id, agent: 'claude', permission: 'bypass' })
    await s.call('session.send', { session: chat.id, text: 'go' })
    await s.working(chat.id)
    expect(await refusal(s.call('workspace.git', { id, op: 'pull' }))).toStartWith('workspace busy: 1 chat(s) working')

    const archived = async () => (await rows()).map((w) => !!w.archivedAt)
    await s.call('workspace.archive', { id: task.id, force: true })
    expect(await archived()).toEqual([true, true, true])
    await s.call('workspace.restore', { id: task.id })
    expect(await archived()).toEqual([false, false, false])
    await s.call('workspace.remove', { id: task.id, force: true })
    expect(await rows()).toEqual([])
  })

  on('feedOff names the widest level that puts a chat out of the feed; a tag of it is refused', async (s) => {
    const project = (await s.call('project.add', { path: await s.repo() })).id
    const w = await s.call('workspace.create', { project, mode: 'folder' })
    const { id } = await s.call('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
    const chat = async () => (await s.call('session.list', {})).find((x) => x.id === id)!
    const { handle } = await chat()
    await s.call('board.off', { session: id, off: true })
    expect((await chat()).feedOff).toBe('chat')
    expect(await refusal(s.call('board.say', { project, text: `@${handle} look` }))).toBe(
      `@${handle} is out of the feed (off for it): untag it`,
    )
    await s.call('board.workspaceOff', { id: w.id, off: true })
    expect((await chat()).feedOff).toBe('workspace')
    await s.call('settings.setLocal', { project, patch: { feed: false } })
    expect((await chat()).feedOff).toBe('project')
    await s.call('settings.setLocal', { project, patch: { feed: true } })
    await s.call('board.workspaceOff', { id: w.id, off: false })
    await s.call('board.off', { session: id, off: false })
    expect((await chat()).feedOff).toBeUndefined()
  })

  on('a busy workspace is refused with kind busy, a switch over uncommitted changes with kind dirty', async (s) => {
    const project = (await s.call('project.add', { path: await s.repo() })).id
    const w = await worktree(s, project)
    await s.dirty(w)
    const sw = await s.call('workspace.switch', { id: w.id, branch: 'dd-other' }).catch((e: unknown) => e)
    expect([isKind(sw, 'dirty'), (sw as Error).message]).toEqual([true, 'uncommitted changes; commit or archive first'])
    const chat = await s.call('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
    await s.call('session.send', { session: chat.id, text: 'go' })
    await s.working(chat.id)
    const rm = await s.call('workspace.remove', { id: w.id }).catch((e: unknown) => e)
    expect([isKind(rm, 'busy'), isKind(rm, 'dirty')]).toEqual([true, false])
  })

  on('a chat put away waits for a term that can come, and its turn end or a message brings it back', async (s) => {
    const project = (await s.call('project.add', { path: await s.repo() })).id
    const w = await s.call('workspace.create', { project, mode: 'folder' })
    const { id } = await s.call('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
    const put = (until?: Until) => s.call('session.away', { sessions: [id], away: { ...(until && { until }) } }),
      chat = async () => (await s.call('session.list', {})).find((x) => x.id === id)!
    expect([
      await refusal(put('turn')),
      await refusal(put(Date.now() - 1)),
      await refusal(put({ pr: 7, project: asProjectId('other') })),
    ]).toEqual([
      `chat ${(await chat()).title} has no turn to wait for`,
      'until must be in the future',
      `pull request #7 is of another project than chat ${(await chat()).title}`,
    ])
    // all or none
    expect(await refusal(s.call('session.away', { sessions: [id, asSessionId('gone')], away: {} }))).toStartWith(
      'no session ',
    )
    expect((await chat()).away).toBeUndefined()
    await s.call('session.send', { session: id, text: 'go' })
    await s.working(id)
    await put('turn')
    expect((await chat()).away?.until).toBe('turn')
    await s.call('session.interrupt', { session: id })
    await until(async () => !!(await chat()).back)
    expect((await chat()).away).toBeUndefined()
    await s.call('session.away', { sessions: [id], away: null, back: true }) // Undo of a Done on it
    expect(!!(await chat()).back).toBe(true)
    await put()
    expect([(await chat()).away?.until, (await chat()).back]).toEqual([undefined, undefined])
    await s.call('session.send', { session: id, text: 'more' })
    expect((await chat()).away).toBeUndefined()
  })

  on('a shell run holds the workspace: a pull, a switch and an archive are refused as busy', async (s) => {
    const project = (await s.call('project.add', { path: await s.repo() })).id
    const w = await worktree(s, project)
    const chat = await s.call('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
    await s.call('session.shell', { session: chat.id, command: 'sleep 5' })
    const why = 'workspace busy: 1 shell run(s) going'
    expect([
      await refusal(s.call('workspace.git', { id: w.id, op: 'pull' })),
      await refusal(s.call('workspace.switch', { id: w.id, branch: 'dd-other' })),
      await refusal(s.call('workspace.archive', { id: w.id })),
    ]).toEqual([why, why, `${why}; pass force to archive anyway`])
    await s.call('session.interrupt', { session: chat.id })
  })

  on('in an unsafe project a chat asks by default, its fork after a change of agent too', async (s) => {
    const project = (await s.call('project.add', { path: await s.repo() })).id
    await s.call('project.setTrust', { project, mode: 'unsafe' })
    const w = await s.call('workspace.create', { project, mode: 'folder' })
    const { id, permission } = await s.call('session.create', { workspace: w.id, agent: 'claude' })
    await s.call('session.send', { session: id, text: 'go' })
    await s.working(id)
    const seq = (await s.call('session.events', { session: id, since: 0 })).at(-1)!.seq
    const fork = await s.call('session.fork', { session: id, seq })
    await s.call('session.configure', { session: fork.id, agent: 'codex' })
    const now = (await s.call('session.list', {})).find((x) => x.id === fork.id)
    expect([permission, now?.agent, now?.permission]).toEqual(['ask', 'codex', 'ask'])
  })

  on('a started chat changes its agent between turns alone, its title and permission kept', async (s) => {
    const project = (await s.call('project.add', { path: await s.repo() })).id
    const w = await s.call('workspace.create', { project, mode: 'folder' })
    const { id } = await s.call('session.create', { workspace: w.id, agent: 'claude', permission: 'ask', plan: false })
    const chat = async () => (await s.call('session.list', {})).find((x) => x.id === id)!
    await s.call('session.send', { session: id, text: 'run ls' })
    await until(async () => (await chat()).status === 'needs-approval')
    const to = (p: object) => s.call('session.configure', { session: id, agent: 'codex', ...p })
    const held = await to({}).catch((e: unknown) => e)
    // the permission alone changes mid-turn too; the open ask stays the human's, and a read-only subchat keeps its own
    const permit = (session: Session['id'], permission: PermissionMode) =>
      s.call('session.configure', { session, permission })
    await permit(id, 'bypass')
    const { permission: wide, status } = await chat()
    await permit(id, 'ask')
    const seq = (await s.call('session.events', { session: id, since: 0 })).at(-1)!.seq
    const sub = await s.call('session.fork', { session: id, seq, sub: true })
    expect([wide, status, isKind(await permit(sub.id, 'bypass').catch((e: unknown) => e), 'refused')]).toEqual([
      'bypass',
      'needs-approval',
      true,
    ])
    await s.call('session.interrupt', { session: id })
    await until(async () => (await chat()).status === 'idle')
    const { title } = await chat()
    const wider = await refusal(to({ permission: 'bypass' }))
    await to({ model: 'gpt-6-luna' })
    const now = await chat()
    const last = (await s.call('session.events', { session: id, since: 0 })).at(-1)
    expect([isKind(held, 'busy'), wider]).toEqual([true, 'a chat with messages keeps its permission'])
    expect([now.agent, now.title, now.permission, now.plan]).toEqual(['codex', title, 'ask', undefined]) // plan mode as it was
    expect(last).toMatchObject({
      type: 'model_switch',
      from: { agent: 'claude' },
      to: { agent: 'codex', model: 'gpt-6-luna' },
    })
    expect(await refusal(s.call('session.compact', { session: id, note: 'keep the plan' }))).toBe(
      'codex takes no instructions for a compaction; send /compact alone',
    )
  })

  on('an interrupt of a chat that waits on an approval declines it and ends the turn', async (s) => {
    const project = (await s.call('project.add', { path: await s.repo() })).id
    const w = await worktree(s, project)
    const { id } = await s.call('session.create', { workspace: w.id, agent: 'claude', permission: 'ask' })
    const is = (status: Session['status']) =>
      until(async () => (await s.call('session.list', {})).some((x) => x.id === id && x.status === status))
    await s.call('session.send', { session: id, text: 'run ls' }) // asks first on both sides
    await is('needs-approval')
    await s.call('session.interrupt', { session: id })
    await is('idle')
    const closed = (await s.call('session.events', { session: id, since: 0 })).filter(
      (e) => e.type === 'approval_resolved',
    )
    expect(closed).toEqual([expect.objectContaining({ decision: 'deny' })])
    expect(closed[0]).not.toHaveProperty('by') // the human's, not the agent's
  })

  on('an archived workspace takes no git, revert or review', async (s) => {
    const project = (await s.call('project.add', { path: await s.repo() })).id
    const w = await worktree(s, project)
    await s.call('workspace.archive', { id: w.id })
    const at = { base: 'a', head: 'a', branch: null }
    const archived = `workspace ${w.name} is archived; restore it first`
    expect([
      await refusal(s.call('workspace.git', { id: w.id, op: 'fetch' })),
      await refusal(s.call('workspace.revert', { id: w.id, path: 'a.txt', at })),
      await refusal(s.call('workspace.review', { id: w.id })),
    ]).toEqual([archived, archived, `no workspace ${w.id}`])
  })

  on('a chat archives and restores: its turn stopped, the same refusals', async (s) => {
    const project = (await s.call('project.add', { path: await s.repo() })).id
    const w = await s.call('workspace.create', { project, mode: 'folder' })
    const c = await s.call('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
    await s.call('session.send', { session: c.id, text: 'go' })
    await s.working(c.id)
    const a = await s.call('session.archive', { session: c.id })
    expect([a.status, typeof a.archivedAt]).toEqual(['idle', 'number'])
    expect(await refusal(s.call('session.archive', { session: c.id }))).toBe(`chat ${a.title} is archived already`)
    expect(await refusal(s.call('session.send', { session: c.id, text: 'x' }))).toBe(
      `chat ${a.title} is archived; restore it first`,
    )
    expect((await s.call('session.restore', { session: c.id })).archivedAt).toBeUndefined()
    expect(await refusal(s.call('session.restore', { session: c.id }))).toBe(`chat ${a.title} is not archived`)
  })

  on('session.export refuses a worktree chat, a subchat and a working one, and archives none of them', async (s) => {
    const project = (await s.call('project.add', { path: await s.repo() })).id
    const make = async (w: Workspace) =>
      s.call('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
    const tree = await worktree(s, project),
      inTree = await make(tree)
    const c = await make(await s.call('workspace.create', { project, mode: 'folder' }))
    const move = (id: typeof c.id) => refusal(s.call('session.export', { session: id, to: 'b' }))
    expect(await move(inTree.id)).toBe(
      `chat ${inTree.title} is in a worktree workspace; move the workspace ${tree.name} instead`,
    )
    await s.call('session.send', { session: c.id, text: 'go' })
    await s.working(c.id)
    expect(await move(c.id)).toEndWith(' is working')
    const seq = (await s.call('session.events', { session: c.id, since: 0 })).at(-1)!.seq
    const sub = await s.call('session.fork', { session: c.id, seq, sub: true })
    expect(await move(sub.id)).toBe(`chat ${sub.title} is a subchat; move its parent instead`)
    expect((await s.call('session.list', {})).some((x) => x.archivedAt)).toBe(false)
  })

  // DD-138: an enqueue before a queued key places it there; a key not queued is refused first, and nothing is enqueued.
  on('enqueue before and rank order the queue; a key not queued is refused (DD-138)', async (s) => {
    const l = await s.line(),
      project = l.project
    await l.ticket('ENG-142', 'Kind: code\n\n## Acceptance criteria\n- ok')
    await l.ticket('API-88', 'Kind: code\n\n## Acceptance criteria\n- ok')
    const order = async () =>
      (await s.call('factory.list', { project })).items
        .filter((i) => placeOf(i) === 'queued' && ['ENG-142', 'API-88'].includes(i.key))
        .sort((a, b) => a.rank - b.rank)
        .map((i) => i.key)
    expect(await refusal(s.call('factory.enqueue', { project, key: 'ENG-142', before: 'ENG-999' }))).toBe(
      'ENG-999 is not queued in this project',
    )
    expect(await order()).toEqual([])
    await s.call('factory.enqueue', { project, key: 'ENG-142', before: null })
    // a ready ticket: at the gate, then the human's go (hostd's atGate, toLine)
    expect(
      (await s.call('factory.list', { project })).log
        .filter((x) => x.key === 'ENG-142')
        .map((x) => [x.from, x.to, x.reason, x.by]),
    ).toEqual([
      [null, 'proposed', null, null],
      ['proposed', 'queued', 'by the human', 'the human'],
    ])
    await s.call('factory.enqueue', { project, key: 'API-88', before: 'eng-142' })
    expect(await order()).toEqual(['API-88', 'ENG-142'])
    await s.call('factory.act', { project, key: 'eng-142', act: { do: 'rank', before: 'api-88' } })
    expect(await order()).toEqual(['ENG-142', 'API-88'])
    expect(await refusal(s.call('factory.act', { project, key: 'ENG-999', act: { do: 'rank', before: null } }))).toBe(
      `no factory item ENG-999 in project ${project}`,
    )
  })

  // The human's decision (2026-12-23): a ticket needs no Kind line, and one the project lacks is code where no foreman says.
  // Each fact readOf checks goes to the gate with why; an item at the gate is read again on the human's go.
  const rows = async (s: Side, project: ProjectId, key: string) =>
    (await s.call('factory.list', { project })).log
      .filter((x) => x.key === key && x.to === 'proposed')
      .map((x) => x.reason)
  const text = (i?: FactoryItem) => (i?.why ? whyText(i.why) : '')
  const gated = async (s: Side, project: ProjectId, key: string, fact: RegExp) => {
    const { items } = await s.call('factory.enqueue', { project, key })
    const i = (await s.call('factory.list', { project })).items.find((x) => x.key === key)
    expect([items[0] && placeOf(items[0]), items[0]?.why?.code, text(items[0]), text(i)]).toEqual([
      'proposed',
      'notReady',
      expect.stringMatching(fact),
      text(items[0]),
    ])
    return text(items[0])
  }

  on(
    'enqueue takes a ticket without a Kind as code, and puts one of an unknown Kind or with no criteria at the gate, not ready, journaled',
    async (s) => {
      const l = await s.line(),
        project = l.project
      await l.ticket('ENG-142', '## Acceptance criteria\n- ok')
      const { items } = await s.call('factory.enqueue', { project, key: 'ENG-142' })
      expect(items.map((x) => [placeOf(x), x.kind])).toEqual([['queued', 'code']])
      await l.ticket('API-88', 'Kind: owner\n\n## Acceptance criteria\n- ok')
      const own = await gated(s, project, 'API-88', /^not ready: kind: API-88 is of kind "owner"/)
      await l.ticket('API-88', 'Kind: code\n\nNo list.')
      const none = await gated(s, project, 'API-88', /^not ready: criteria: API-88 has no list under/)
      expect(await rows(s, project, 'API-88')).toEqual([null, own, none])
    },
  )

  on(
    're-enqueue reads a gated ticket again: a failed fact keeps it at the gate, journaled once a change',
    async (s) => {
      const l = await s.line(),
        project = l.project
      await l.ticket('ENG-142', 'Kind: code\n\nNo list.')
      const none = await gated(s, project, 'ENG-142', /^not ready: criteria: /)
      expect(await gated(s, project, 'ENG-142', /^not ready: criteria: /)).toBe(none)
      expect(await rows(s, project, 'ENG-142')).toEqual([null, none]) // the same why: no row
      await l.ticket('ENG-142', 'Kind: code\n\n## Acceptance criteria\n- ok')
      const { items } = await s.call('factory.enqueue', { project, key: 'ENG-142' })
      expect(items.map(placeOf)).toEqual(['queued'])
    },
  )

  on("enqueue puts a ticket whose links make a blockers cycle at the gate, not ready (hostd's cycleOf)", async (s) => {
    const l = await s.line(),
      project = l.project
    await l.ticket('ENG-142', 'Kind: code\n\n## Acceptance criteria\n- ok', ['API-88'])
    await l.ticket('API-88', 'Kind: code\n\n## Acceptance criteria\n- ok', ['ENG-142'])
    const b = (await s.call('factory.enqueue', { project, key: 'ENG-142' })).items[0]
    expect([b && placeOf(b), b && waitOf(b, 'blockers')?.keys, b?.why]).toEqual([
      'queued',
      ['API-88'],
      { code: 'blockers', args: { keys: 'API-88', off: '' } },
    ]) // toLine's
    await gated(s, project, 'API-88', /^not ready: blockers: blockedBy makes a cycle: API-88 → ENG-142 → API-88$/)
  })

  on('enqueue refuses an epic whose tickets are all done', async (s) => {
    const l = await s.line(),
      key = await l.epic()
    expect(await refusal(s.call('factory.enqueue', { project: l.project, key }))).toBe(
      `${key} is an epic with no open tickets`,
    )
  })

  on('rank orders only a queued item: a blocked one and one at pr are refused by state', async (s) => {
    const { call, project, blocked, pr, at } = await s.offQueue()
    expect([
      await refusal(call('factory.act', { project, key: blocked, act: { do: 'rank', before: null } })),
      await refusal(call('factory.act', { project, key: pr, act: { do: 'rank', before: null } })),
    ]).toEqual([
      `${blocked} is blocked: only a queued item is ordered`,
      `${pr} is at ${at}: only a queued item is ordered`,
    ])
  })

  on('an act on a wait that is closed is refused as stale', async (s) => {
    const { call, project, pr, at } = await s.offQueue()
    const e = await call('factory.act', { project, key: pr, wait: '1', act: { do: 'requeue' } }).catch(
      (x: unknown) => x,
    )
    expect([isKind(e, 'stale'), (e as Error).message]).toEqual([
      true,
      `${pr} is at ${at}: what this answers is closed or has changed`,
    ])
  })
}
