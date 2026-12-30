import { expect, test } from 'bun:test'

import { mcpEditable } from '../../client/settings/env-list.ts'
import type { Client } from '../../client/types.ts'
import { asGroupId } from '../../protocol/ids.ts'
import { mcpPatch, saveMcp, type Draft } from './host-mcp.tsx'

const d = (x: Partial<Draft>): Draft => ({
  was: 'figma',
  name: 'figma',
  command: 'npx',
  args: '',
  env: [],
  repos: ['github.com/acme/app'],
  at: { k: 'host', host: 'local' },
  ...x,
})
const mcp = { figma: { command: 'npx', args: ['-y', 'f'], env: { T: 'x', U: 'y' }, repos: ['github.com/acme/app'] } }

test('the MCP save patch: a cleared field is null (hostd merges), a removed env key null, a rename drops the old name, a quoted argument stays whole', () => {
  expect(mcpPatch(mcp, d({ env: [['T', 'z']] }))).toEqual({
    figma: { command: 'npx', args: null, env: { T: 'z', U: null }, repos: ['github.com/acme/app'] },
  })
  expect(mcpPatch(mcp, d({ name: 'fig', args: ' -y f  --dir "/a b/c" ' }))).toEqual({
    figma: null,
    fig: { command: 'npx', args: ['-y', 'f', '--dir', '/a b/c'], env: null, repos: ['github.com/acme/app'] },
  })
  expect(mcpPatch(mcp, d({ was: null }))).toBe('Another server is named figma')
})

test("a row's save goes to its layer: a group's to group.put on the kits' source, a host's to that host's settings", async () => {
  const G = asGroupId('00000000-0000-4000-8000-000000000000')
  const sent: [string, string, unknown][] = []
  const call = (async (host: string, method: string, p: unknown) => (
    sent.push([host, method, p]),
    {}
  )) as Client['call']
  await saveMcp(call, d({ at: { k: 'group', groups: [G] } }), mcp)
  await saveMcp(call, d({ at: { k: 'host', host: 'gpu-1' } }), mcp)
  expect(sent.map(([h, m]) => [h, m])).toEqual([
    ['local', 'group.put'],
    ['gpu-1', 'settings.setHost'],
  ])
  // a group row whose groups are not known yet: no Edit, and a save that would reach no group fails
  expect([mcpEditable({ k: 'group', groups: [] }, true), mcpEditable({ k: 'group', groups: [G] }, true)]).toEqual([
    false,
    true,
  ])
  await expect(saveMcp(call, d({ at: { k: 'group', groups: [] } }), mcp)).rejects.toThrow()
  expect(sent).toHaveLength(2)
})
