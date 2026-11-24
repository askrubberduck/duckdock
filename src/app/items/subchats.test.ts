import { expect, test } from 'bun:test'

import { asSessionId, asWorkspaceId, asProjectId } from '../../ids.ts'
import type { BgTask, Session } from '../../protocol.ts'
import { subchatMenu } from './subchats.tsx'

const w = {
  id: asWorkspaceId('w'),
  projectId: asProjectId('p'),
  name: 'w',
  repoPath: '/r',
  dir: '/r',
  mode: 'folder' as const,
  branch: null,
  baseBranch: null,
}
const chat = (id: string, o: Partial<Session> = {}): Session => ({
  id: asSessionId(id),
  agent: 'claude',
  kind: 'chat',
  agentSessionId: 'x',
  status: 'idle',
  permission: 'ask',
  title: id,
  lastSeq: 0,
  replySeq: 0,
  createdAt: 0,
  workspace: w,
  ...o,
})

// DD-227: the ⑂ list: the chat's live subchats (a pick opens one), its agent's subagents unless hidden, a new subchat.
test('the subchat list: subchats, subagents unless hidden, and a new one', () => {
  const parent = chat('a', {
    tasks: [
      { id: 't1', kind: 'agent', description: 'find tests', agentType: 'Explore', status: 'running', startedAt: 0 },
      { id: 't2', kind: 'bash', description: 'npm test', status: 'running', startedAt: 0 },
    ],
  })
  const sub = chat('s', { parent: parent.id, title: 'why step 2', status: 'working' }),
    done = chat('x', { parent: parent.id, archivedAt: 1 })
  const calls: string[] = []
  const acts = {
    open: (s: Session) => void calls.push(`open ${s.id}`),
    create: () => void calls.push('new'),
    show: (a: BgTask) => void calls.push(`show ${a.id}`),
    cont: (a: BgTask) => void calls.push(`cont ${a.id}`),
  }
  const host = { sessions: [parent, sub, done] }
  const items = subchatMenu({ host, chat: parent, subagents: true }, acts)
  expect(items.map((x) => x && [x.label, x.note ?? null, !!x.disabled])).toEqual([
    ['↳ why step 2', 'claude · working', false],
    null,
    ['Subagents', null, true],
    ['⚙ Explore · «find tests»', 'running', false],
    null,
    ['+ New subchat', null, false],
  ])
  for (const x of items) if (x && !x.disabled) (x.act?.(), x.sub?.forEach((y) => y?.act?.()))
  expect(calls).toEqual(['open s', 'show t1', 'cont t1', 'new'])
  expect(subchatMenu({ host, chat: parent, subagents: false }, acts).map((x) => x?.label ?? null)).toEqual([
    '↳ why step 2',
    null,
    '+ New subchat',
  ])
  // a subchat has none of its own
  expect(subchatMenu({ host, chat: sub, subagents: true }, acts).at(-1)!.disabled).toBe(true)
})
