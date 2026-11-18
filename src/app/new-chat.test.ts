// New chat's "Where" (new-chat.tsx): each choice as startChat's place, and the calls it makes.
import { expect, test } from 'bun:test'

import { startChat } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { asProjectId, asWorkspaceId } from '../ids.ts'
import type { Project, PullRequest, Workspace } from '../protocol.ts'
import type { Ticket } from '../tickets-shared.ts'
import { chatParams, chatPlace, nextDraft, wheres } from './new-chat.tsx'

const p = { id: asProjectId('p'), name: 'dd', git: true } as Project
const w = { id: asWorkspaceId('w1'), mode: 'worktree' } as Workspace

test('where: the folder, a workspace picked, a new one from a branch, PR or ticket, or the one already on it', () => {
  expect(chatPlace('folder', { src: 'new' })).toEqual({ k: 'folder' })
  expect(chatPlace('ws', { src: 'new', ws: null })).toBeNull()
  expect(chatPlace('ws', { src: 'new', ws: w.id })).toEqual({ k: 'workspace', id: w.id })
  expect(chatPlace('new', { src: 'new', name: 'brin', branch: '' })).toEqual({
    k: 'create',
    params: { mode: 'worktree', name: 'brin' },
  })
  expect(chatPlace('new', { src: 'branch' })).toBeNull()
  expect(chatPlace('new', { src: 'branch', picked: { k: 'branch', b: 'dd/x' } })).toEqual({
    k: 'create',
    params: { mode: 'worktree', branch: 'dd/x' },
  })
  expect(chatPlace('new', { src: 'pr', picked: { k: 'branch', b: 'dd/x' } })).toBeNull() // a pick of another source
  expect(chatPlace('new', { src: 'pr', picked: { k: 'pr', x: { number: 7 } as PullRequest } })).toEqual({
    k: 'create',
    params: { mode: 'worktree', pr: 7 },
  })
  expect(chatPlace('new', { src: 'pr', picked: { k: 'pr', x: { number: 7 } as PullRequest, w } })).toEqual({
    k: 'workspace',
    id: w.id,
  })
  const x = { key: 'DD-1', title: 'Fix it', branch: 'vk/dd-1-fix-it' } as Ticket
  expect(chatPlace('new', { src: 'ticket', picked: { k: 'ticket', x } })).toEqual({
    k: 'create',
    params: { mode: 'worktree', branch: 'vk/dd-1-fix-it', label: 'Fix it' },
  })
})

test('the folder: its workspace found or made, then the chat with the model and first message', async () => {
  const did: unknown[][] = []
  const call = (async (_h: string, m: string, a: unknown) => (
    did.push([m, a]),
    m === 'workspace.list' ? [] : m === 'workspace.create' ? { id: 'f' } : { id: 's' }
  )) as unknown as Parameters<typeof startChat>[0]
  const m = { agent: 'claude' as const, model: 'opus' }
  await startChat(call, 'local', p.id, chatPlace('folder', { src: 'new' })!, chatParams('local', p, m, {}, 'hi'))
  expect(did).toEqual([
    ['workspace.list', { project: p.id }],
    ['workspace.create', { project: p.id, mode: 'folder' }],
    ['session.create', { workspace: 'f', agent: 'claude', model: 'opus', prompt: 'hi' }],
  ])
})

test("a second ticket picked replaces the first's draft; a prompt the human edited stays", () => {
  const d = (key: string) => t('lane.startDraft', { key, title: 'Fix it' })
  let prompt = '',
    last = ''
  for (const k of ['DD-1', 'DD-2']) ((prompt = nextDraft(prompt, last, d(k))), (last = d(k)))
  expect(chatParams('local', p, { agent: 'claude', model: '' }, {}, prompt).prompt).toBe(d('DD-2'))
  expect(nextDraft(`${d('DD-1')} and tests`, d('DD-1'), d('DD-2'))).toBe(`${d('DD-1')} and tests`)
})

test('a paired device is offered only places that exist: no new workspace, the folder only once made', () => {
  expect(wheres(false, false, false)).toEqual(['folder', 'ws', 'new'])
  expect(wheres(true, true, true)).toEqual(['folder', 'ws'])
  expect(wheres(true, false, true)).toEqual(['ws'])
  expect(wheres(true, false, false)).toEqual([])
})
