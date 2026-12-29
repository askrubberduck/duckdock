import { expect, test } from 'bun:test'

import type { AgentKind, QueueAction, QueuedMessage, SessionStatus } from '../../protocol.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../../protocol/ids.ts'
import type { Cur } from './pop.ts'
import { queueItems } from './queue.ts'

function curOf(agent: AgentKind, status: SessionStatus, queue?: QueuedMessage[], connected = true): Cur {
  const ws = {
    id: asWorkspaceId('w'),
    projectId: asProjectId('p'),
    repoPath: '/repo',
    dir: '/repo',
    mode: 'folder' as const,
    name: 'w',
    branch: null,
    baseBranch: null,
    createdAt: 1,
  }
  return {
    key: 'local/s',
    host: { name: 'local', connected, projects: [], workspaces: [ws], sessions: [] },
    session: {
      id: asSessionId('s'),
      workspace: ws,
      agent,
      permission: 'bypass',
      status,
      kind: 'chat',
      title: 't',
      createdAt: 1,
      lastSeq: 1,
      replySeq: 0,
      agentSessionId: null,
      ...(queue && { queue }),
    },
  }
}

test('queueItems: empty list, claude mid-turn keys, antigravity mid-turn vs paused idle, sending disabled', () => {
  const calls: [string, QueueAction][] = []
  const act = (id: string, action: QueueAction) => void calls.push([id, action])

  expect(queueItems({ cur: curOf('claude', 'working') }, { act })[0]!.left).toContain('No queued')

  const q1: QueuedMessage = {
    id: 'q1',
    text: 'first line\nsecond line',
    attachments: [{ name: 'a.txt', kind: 'file' }],
    at: 1,
  }
  const q2: QueuedMessage = { id: 'q2', text: '', attachments: [{ kind: 'image' }], at: 2, sending: true }
  const claude = queueItems({ cur: curOf('claude', 'working', [q1, q2]) }, { act })
  expect(claude).toHaveLength(2)
  expect(claude[0]!.left).toBe('1  first line')
  expect(claude[0]!.right).toContain('1 attachment')
  expect(claude[0]!.run).toBeDefined()
  claude[0]!.keys!.s!()
  claude[0]!.keys!.e!()
  claude[0]!.keys!.d!()
  expect(calls).toEqual([
    ['q1', 'steer'],
    ['q1', 'edit'],
    ['q1', 'delete'],
  ])
  // Sending row has no run/keys
  expect(claude[1]!.run).toBeUndefined()
  expect(claude[1]!.keys).toBeUndefined()

  // Antigravity mid-turn: s stops the turn and sends, Enter does not
  const agyBusy = queueItems({ cur: curOf('antigravity', 'working', [q1]) }, { act })
  expect(agyBusy[0]!.run).toBeUndefined()
  expect(agyBusy[0]!.keys?.s).toBeDefined()
  expect(agyBusy[0]!.keys?.e).toBeDefined()
  expect(agyBusy[0]!.keys?.d).toBeDefined()

  // Antigravity idle (paused): allows manual steer (s/Enter)
  const agyIdle = queueItems({ cur: curOf('antigravity', 'idle', [q1]) }, { act })
  expect(agyIdle[0]!.run).toBeDefined()
  expect(agyIdle[0]!.keys?.s).toBeDefined()
})
