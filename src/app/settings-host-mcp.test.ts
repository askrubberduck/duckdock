import { expect, test } from 'bun:test'

import { argsOf, mcpPatch, type Draft } from './settings-host-mcp.tsx'

test('MCP arguments: split on spaces, a quoted one kept whole', () => {
  expect(argsOf('-y figma-mcp')).toEqual(['-y', 'figma-mcp'])
  expect(argsOf(' --dir "/a b/c"  -v ')).toEqual(['--dir', '/a b/c', '-v'])
  expect(argsOf('')).toEqual([])
})

const d = (x: Partial<Draft>): Draft => ({
  was: 'figma',
  name: 'figma',
  command: 'npx',
  args: '',
  env: [],
  repos: ['github.com/acme/app'],
  ...x,
})
const mcp = { figma: { command: 'npx', args: ['-y', 'f'], env: { T: 'x', U: 'y' }, repos: ['github.com/acme/app'] } }

test('the MCP save patch: a cleared field is null (hostd merges), a removed env key null, a rename drops the old name', () => {
  expect(mcpPatch(mcp, d({ env: [['T', 'z']] }))).toEqual({
    figma: { command: 'npx', args: null, env: { T: 'z', U: null }, repos: ['github.com/acme/app'] },
  })
  expect(mcpPatch(mcp, d({ name: 'fig', args: '-y f' }))).toEqual({
    figma: null,
    fig: { command: 'npx', args: ['-y', 'f'], env: null, repos: ['github.com/acme/app'] },
  })
  expect(mcpPatch(mcp, d({ was: null }))).toBe('Another server is named figma')
})
