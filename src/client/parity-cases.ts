// The mock follows hostd's rules: each case runs on the mock (client/parity.test.ts) and on a real hostd
// (hostd/parity.test.ts), on a fresh side of its own, and checks the same refusals and results on both.
import { expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import { isKind, type Method, type Params, type ProjectId, type Result, type Workspace } from '../protocol.ts'

export interface Side {
  call<M extends Method>(m: M, p: Params<M>): Promise<Result<M>>
  repo(): Promise<string> // a git repo with a commit, not yet a project
  dirty(w: Workspace): Promise<void> // uncommitted changes in its tree
  working(session: string): Promise<void> // till the chat is mid-turn (its agent never ends the turn)
  // a project on the factory line, and a ticket its tracker reads
  line(): Promise<{ project: ProjectId; ticket(key: string, body: string): Promise<void> }>
  // a line's project with an item blocked by an open ticket and one at pr; call: its host's (a line that builds)
  offQueue(): Promise<{ call: Side['call']; project: ProjectId; blocked: string; pr: string }>
  stop(): Promise<void>
}

const refusal = (p: Promise<unknown>) =>
  p.then(
    () => 'no refusal',
    (e: Error) => e.message,
  )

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

  on('a busy workspace is refused with kind busy, a switch over uncommitted changes with kind dirty', async (s) => {
    const project = (await s.call('project.add', { path: await s.repo() })).id
    const w = await s.call('workspace.create', { project, mode: 'worktree' })
    await s.dirty(w)
    const sw = await s.call('workspace.switch', { id: w.id, branch: 'dd-other' }).catch((e: unknown) => e)
    expect([isKind(sw, 'dirty'), (sw as Error).message]).toEqual([true, 'uncommitted changes; commit or archive first'])
    const chat = await s.call('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
    await s.call('session.send', { session: chat.id, text: 'go' })
    await s.working(chat.id)
    const rm = await s.call('workspace.remove', { id: w.id }).catch((e: unknown) => e)
    expect([isKind(rm, 'busy'), isKind(rm, 'dirty')]).toEqual([true, false])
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

  // DD-138: an enqueue before a queued key places it there; a key not queued is refused first, and nothing is enqueued.
  on('enqueue before and rank order the queue; a key not queued is refused (DD-138)', async (s) => {
    const l = await s.line(),
      project = l.project
    await l.ticket('ENG-142', 'Kind: code\n\n## Acceptance criteria\n- ok')
    await l.ticket('API-88', 'Kind: code\n\n## Acceptance criteria\n- ok')
    const order = async () =>
      (await s.call('factory.list', { project })).items
        .filter((i) => i.state === 'queued' && ['ENG-142', 'API-88'].includes(i.key))
        .sort((a, b) => a.rank - b.rank)
        .map((i) => i.key)
    expect(await refusal(s.call('factory.enqueue', { project, key: 'ENG-142', before: 'ENG-999' }))).toBe(
      'ENG-999 is not queued in this project',
    )
    expect(await order()).toEqual([])
    await s.call('factory.enqueue', { project, key: 'ENG-142', before: null })
    await s.call('factory.enqueue', { project, key: 'API-88', before: 'eng-142' })
    expect(await order()).toEqual(['API-88', 'ENG-142'])
    await s.call('factory.rank', { project, key: 'eng-142', before: 'api-88' })
    expect(await order()).toEqual(['ENG-142', 'API-88'])
    expect(await refusal(s.call('factory.rank', { project, key: 'ENG-999', before: null }))).toBe(
      `no factory item ENG-999 in project ${project}`,
    )
  })

  // The human's decision (2026-11-28): a ticket whose Kind the project lacks goes to the gate with why, not refused.
  on('enqueue puts a ticket of an unknown Kind at the gate, not ready, journaled', async (s) => {
    const l = await s.line(),
      project = l.project
    await l.ticket('ENG-142', 'Kind: nope\n\n## Acceptance criteria\n- ok')
    const { items } = await s.call('factory.enqueue', { project, key: 'ENG-142' })
    const why = items[0]?.reason ?? ''
    expect([items[0]?.state, why]).toEqual([
      'proposed',
      expect.stringMatching(/^not ready: kind: ENG-142's Kind must be one of \w/),
    ])
    const { items: all, log } = await s.call('factory.list', { project })
    expect(all.find((i) => i.key === 'ENG-142')?.reason).toBe(why)
    expect(log.some((x) => x.key === 'ENG-142' && x.to === 'proposed' && x.reason === why)).toBe(true)
  })

  on('rank orders only a queued item: a blocked one and one at pr are refused by state', async (s) => {
    const { call, project, blocked, pr } = await s.offQueue()
    expect([
      await refusal(call('factory.rank', { project, key: blocked, before: null })),
      await refusal(call('factory.rank', { project, key: pr, before: null })),
    ]).toEqual([`${blocked} is blocked: only a queued item is ordered`, `${pr} is pr: only a queued item is ordered`])
  })
}
