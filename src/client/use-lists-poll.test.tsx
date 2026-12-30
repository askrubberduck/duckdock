import { expect, jest, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'

import { asProjectId } from '../protocol/ids.ts'
import { project, session, workspace } from './factory/lane-fixture.ts'
import { createMockClient } from './mock.ts'
import { key, state } from './store.ts'
import { useListsPoll } from './use-lists-poll.ts'

// The human, 2026-12-20: every project was read each minute, three gh runs on the host for each.
test('PRs of the open project and of one whose chat works are read each minute, an idle one every 5 min', async () => {
  jest.useFakeTimers()
  const was = state.hosts
  try {
    const [open, works, idle] = ['open', 'works', 'idle'].map((id) => project(id, `/r/${id}`))
    const [host] = createMockClient().hosts()
    const chat = (p: typeof open, status: 'working' | 'idle') => session(p!.id, workspace(p!.id, p!), { status })
    state.hosts = [
      {
        ...host!,
        name: 'h',
        connected: true,
        projects: [open!, works!, idle!],
        sessions: [chat(works, 'working'), chat(idle, 'idle')],
      },
    ]
    const reads: string[] = []
    const client = {
      call: async (_: string, __: string, p: { project: string }) => (
        reads.push(p.project),
        { prs: [], fetchedAt: Date.now() + 3_600_000 } // the host's clock runs ahead
      ),
    } as never
    function Poll() {
      useListsPoll(client, async () => ({ tickets: [], fetchedAt: 0 }), true, undefined, key('h', asProjectId('open')))
      return <text>poll</text>
    }
    const r = await testRender(<Poll />, { width: 10, height: 1 })
    const minute = async () => {
      reads.length = 0
      await act(async () => void jest.advanceTimersByTime(60_000))
      return reads.toSorted()
    }
    expect(reads.toSorted()).toEqual(['idle', 'open', 'works'])
    for (let i = 1; i < 5; i++) expect(await minute()).toEqual(['open', 'works'])
    expect(await minute()).toEqual(['idle', 'open', 'works'])
    expect(await minute()).toEqual(['open', 'works'])
    act(() => r.renderer.destroy())
  } finally {
    state.hosts = was
    jest.useRealTimers()
  }
})
