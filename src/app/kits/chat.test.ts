// A chat started in a project's folder: its workspace found or made, then the chat (store.ts startChat).
import { expect, test } from 'bun:test'

import { startChat } from '../../client/store.ts'
import type { Project } from '../../protocol.ts'
import { asProjectId } from '../../protocol/ids.ts'
import { chatParams } from './chat.tsx'

const p = { id: asProjectId('p'), name: 'dd', git: true } as Project

test('the folder: its workspace found or made, then the chat with the model and first message', async () => {
  const did: unknown[][] = []
  const call = (async (_h: string, m: string, a: unknown) => (
    did.push([m, a]),
    m === 'workspace.list' ? [] : m === 'workspace.create' ? { id: 'f' } : { id: 's' }
  )) as unknown as Parameters<typeof startChat>[0]
  const m = { agent: 'claude' as const, model: 'opus' }
  await startChat(call, 'local', p.id, { k: 'folder' }, chatParams('local', p, m, 'hi'))
  expect(did).toEqual([
    ['workspace.list', { project: p.id }],
    ['workspace.create', { project: p.id, mode: 'folder' }],
    ['session.create', { workspace: 'f', agent: 'claude', model: 'opus', prompt: 'hi' }],
  ])
})
