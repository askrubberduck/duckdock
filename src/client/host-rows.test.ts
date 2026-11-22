import { expect, test } from 'bun:test'

import { asProjectId, asSessionId, asWorkspaceId } from '../ids.ts'
import type { Project, Session, Workspace } from '../protocol.ts'
import { applyRow } from './host-rows.ts'
import type { HostState } from './types.ts'

const s = (id: string, title = id) => ({ id: asSessionId(id), title }) as Session
const p = (id: string, path = id) => ({ id: asProjectId(id), path }) as Project
const w = (id: string, branch = id) => ({ id: asWorkspaceId(id), branch }) as Workspace
const host = (): HostState => ({
  name: 'h',
  connected: true,
  error: 'kept',
  projects: [p('p1'), p('p2')],
  workspaces: [w('w1'), w('w2')],
  sessions: [s('s1'), s('s2')],
})
const ids = (xs: { id: string }[]) => xs.map((x) => x.id)

test('a new row goes last, a changed one keeps its place, the old host and lists untouched', () => {
  const h = host()
  const before = structuredClone(h)
  expect(ids(applyRow(h, { session: s('s3') }).sessions)).toEqual(['s1', 's2', 's3'])
  expect(applyRow(h, { session: s('s1', 'new') }).sessions).toEqual([s('s1', 'new'), s('s2')])
  expect(ids(applyRow(h, { project: p('p3') }).projects)).toEqual(['p1', 'p2', 'p3'])
  expect(applyRow(h, { project: p('p1', 'x') }).projects).toEqual([p('p1', 'x'), p('p2')])
  expect(ids(applyRow(h, { workspace: w('w3') }).workspaces)).toEqual(['w1', 'w2', 'w3'])
  expect(applyRow(h, { workspace: w('w1', 'x') }).workspaces).toEqual([w('w1', 'x'), w('w2')])
  expect(h).toEqual(before)
})

test('a removal drops its row, one it does not have changes nothing, the other fields stay', () => {
  const h = host()
  expect(ids(applyRow(h, { removed: asSessionId('s1') }).sessions)).toEqual(['s2'])
  expect(ids(applyRow(h, { projectRemoved: asProjectId('p2') }).projects)).toEqual(['p1'])
  expect(ids(applyRow(h, { workspaceRemoved: asWorkspaceId('w1') }).workspaces)).toEqual(['w2'])
  expect(applyRow(h, { removed: asSessionId('nope') })).toEqual(h)
  expect(applyRow(h, { projectRemoved: asProjectId('nope') })).toEqual(h)
  expect(applyRow(h, { workspaceRemoved: asWorkspaceId('nope') })).toEqual(h)
  const r = applyRow(h, { session: s('s9') })
  expect({ ...r, sessions: h.sessions }).toEqual(h)
})
