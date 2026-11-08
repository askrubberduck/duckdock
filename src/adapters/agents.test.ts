import { expect, test } from 'bun:test'

import { AGENT_TRAITS } from '../agents.ts'
import { AGENTS, otherAgent } from '../protocol.ts'
import { importers } from './import.ts'

test('AGENT_TRAITS: what shared code asks of each agent', () => {
  expect(AGENT_TRAITS).toEqual({
    claude: {
      anthropic: true,
      home: '.claude',
      roles: true,
      decides: true,
      commands: true,
      steersCommand: false,
      autoTitle: false,
      providerModel: false,
    },
    codex: {
      anthropic: false,
      home: '.codex',
      roles: false,
      decides: false,
      commands: false,
      steersCommand: true,
      autoTitle: true,
      providerModel: false,
    },
    opencode: {
      anthropic: false,
      home: null,
      roles: false,
      decides: false,
      commands: true,
      steersCommand: false,
      autoTitle: false,
      providerModel: true,
    },
    antigravity: {
      anthropic: false,
      home: null,
      roles: false,
      decides: false,
      commands: false,
      steersCommand: false,
      autoTitle: false,
      providerModel: false,
    },
  })
  expect(AGENTS.map(otherAgent)).toEqual(['codex', 'claude', 'claude', 'claude'])
})

test('importers: what each agent can read, list and rename', async () => {
  const can = await Promise.all(
    AGENTS.map(async (a) => {
      const i = await importers[a]()
      return [a, !!i.session, !!i.list, !!i.rename]
    }),
  )
  expect(can).toEqual([
    ['claude', true, true, true],
    ['codex', true, true, true],
    ['opencode', true, false, true],
    ['antigravity', false, false, false],
  ])
})
