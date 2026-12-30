import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import type { ProjectId, PullRequest, Workspace } from '../../protocol.ts'
import { until } from '../../test-hostd.ts'
import { createMockClient } from '../mock.ts'
import { DEMO_PRS } from '../mock/seed.ts'
import { scope } from '../scope.ts'
import { stopSync, syncKey, syncStack, syncSteps } from './stack-sync.ts'

const P = 'p1' as ProjectId
const pr = (number: number, head: string, base: string, o: Partial<PullRequest> = {}) =>
  ({
    number,
    head,
    base,
    state: 'open',
    title: head,
    stack: { number: 9, position: number, size: 4, base: 'main' },
    ...o,
  }) as PullRequest
const ws = (id: string, branch: string) => ({ id, projectId: P, branch, createdAt: 0 }) as unknown as Workspace

test('syncSteps: from the lowest layer that needs a rebase upward, open layers only, each with its workspace', () => {
  const [a, b, c, d] = [pr(1, 'a', 'main'), pr(2, 'b', 'a'), pr(3, 'c', 'b'), pr(4, 'd', 'c')]
  const all = [ws('wa', 'a'), ws('wb', 'b'), ws('wc', 'c'), ws('wd', 'd')]
  const steps = (stack: PullRequest[], w = all) => {
    const r = syncSteps(stack, P, w)
    return { n: r.steps.map((s) => [s.pr.number, s.ws.id, s.onto, s.from, s.retarget]), missing: r.missing?.number }
  }
  const cases: [string, PullRequest[], Workspace[], ReturnType<typeof steps>][] = [
    ['nothing behind', [a, b, c, d], all, { n: [], missing: undefined }],
    // b behind: c and d follow it, though GitHub does not say so yet; a stays
    [
      'middle behind',
      [a, { ...b, behind: true }, c, d],
      all,
      {
        n: [
          [2, 'wb', 'a', undefined, undefined],
          [3, 'wc', 'b', undefined, undefined],
          [4, 'wd', 'c', undefined, undefined],
        ],
        missing: undefined,
      },
    ],
    // b merged and GitHub left c on b: c moves onto a, from b, its PR retargeted; merged b is no step
    [
      'merged below, not retargeted',
      [a, { ...b, state: 'merged' }, c, d],
      all,
      {
        n: [
          [3, 'wc', 'a', 'b', true],
          [4, 'wd', 'c', undefined, undefined],
        ],
        missing: undefined,
      },
    ],
    // a layer with no workspace: nothing runs, the layer is named
    ['no workspace', [a, { ...b, behind: true }, c, d], all.filter((w) => w.id !== 'wd'), { n: [], missing: 4 }],
  ]
  for (const [name, stack, w, want] of cases) expect({ name, ...steps(stack, w) }).toEqual({ name, ...want })
})

// The mock's stack 47 (#41 < #42 < #43): #42 behind. A layer with no workspace, a chat at work in #42's, a second sync
// of the stack and Stop each end it before anything moves; then it moves #42 and #43 in turn, and the domain shows no
// sync once it ends.
test('syncStack on the mock: refused before it starts, then each layer in its workspace, bottom up', async () => {
  const c = createMockClient(),
    h = c.hosts()[0]!,
    project = h.projects.find((p) => h.workspaces.some((w) => w.projectId === p.id && w.branch === 'dd/a3f9'))!.id
  const x = DEMO_PRS.find((p) => p.number === 42)!
  x.behind = true
  try {
    const stack = () => DEMO_PRS.filter((p) => p.stack?.number === 47).sort((p, q) => p.number - q.number)
    expect(syncSteps(stack(), project, c.hosts()[0]!.workspaces).missing?.number).toBe(43)
    const { id } = await c.call(h.name, 'workspace.create', { project, mode: 'worktree', pr: 43 })
    const setup = async () =>
      (await c.call(h.name, 'workspace.list', { project })).find((w) => w.id === id)?.setup?.state
    await until(async () => (await setup()) === 'ok') // a running one holds its tree
    const { steps } = syncSteps(stack(), project, c.hosts()[0]!.workspaces)
    expect(steps.map((s) => [s.pr.number, s.onto])).toEqual([
      [42, 'feat/logger'],
      [43, 'dd/a3f9'],
    ])
    const k = syncKey(h.name, stack())
    // a chat works in #42's workspace: each layer is asked first, so the sync refuses and nothing moves
    await expect(syncStack(c.call, h.name, project, k, steps)).rejects.toThrow(/^#42 .*busy/)
    expect(x.behind).toBe(true)
    for (const s of c.hosts()[0]!.sessions.filter((s) => s.workspace.id === steps[0]!.ws.id && s.status === 'working'))
      await c.call(h.name, 'session.interrupt', { session: s.id })
    // one sync of a stack at a time; Stop before the first layer moves none
    const first = syncStack(c.call, h.name, project, k, steps)
    await expect(syncStack(c.call, h.name, project, k, steps)).rejects.toThrow(t('pr.syncBusy'))
    stopSync(k)
    expect(await first).toEqual({ done: [], stopped: true })
    expect(x.behind).toBe(true)
    const r = await syncStack(c.call, h.name, project, k, steps)
    expect(r.done.map((p) => p.number)).toEqual([42, 43])
    expect(x.behind).toBeUndefined()
    expect(scope.read('stackSyncs').by[k]).toBeUndefined()
  } finally {
    delete x.behind
  }
})
