import { expect, test } from 'bun:test'

import { setNotices } from '../client/notices.ts'
import { scope } from '../client/scope.ts'
import { connect } from '../client/store.ts'
import type { Client, ClientUpdate } from '../client/types.ts'
import { asWorkspaceId } from '../protocol/ids.ts'
import { shown } from './notices.ts'

const notices = () => scope.read('notices').list

test("a workspace's notice stays while the workspace is listed and goes with it", async () => {
  let workspaces = [{ id: 'w1', name: 'w1' }]
  const fns = new Set<(u: ClientUpdate) => void>()
  const client = {
    hosts: () => [{ name: 'box', connected: true, projects: [], workspaces, sessions: [] }],
    on: (fn: (u: ClientUpdate) => void) => (fns.add(fn), () => void fns.delete(fn)),
    call: async () => [],
  } as unknown as Client
  const send = (u: ClientUpdate) => fns.forEach((fn) => fn(u))
  setNotices([])
  connect(client)
  send({ type: 'hosts' })
  send({ type: 'notice', host: 'box', workspace: asWorkspaceId('w1'), text: '✕ w1: files not copied: .env' })
  await Bun.sleep(0)
  send({ type: 'hosts' })
  expect(shown(notices()).map((x) => x.text)).toEqual(['w1: files not copied: .env'])
  workspaces = []
  send({ type: 'hosts' })
  await Bun.sleep(0)
  send({ type: 'hosts' })
  expect(shown(notices())).toEqual([])
})
