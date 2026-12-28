import { expect, test } from 'bun:test'

import { appHarness } from './app-harness.tsx'

// Else a chat that the human starts as a bot goes without its instruction and memory, or with other rights.
test('/bots makes a bot, and a chat from its card works in its name', async () => {
  const h = await appHarness({ prefs: { labs: ['bots'] } })
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.type('/bots')
  await h.keys('Enter')
  await h.until('no bots', (s) => s.includes('No bots yet'))
  await h.keys('n')
  await h.type('Editor')
  await h.keys('Enter')
  await h.until('the instruction', (s) => s.includes('Editor: What it does'))
  await h.type('Write the notes')
  await h.keys('Enter')
  await h.until('its card', (s) => s.includes('Write the notes') && s.includes('Remembers'))
  await h.keys('c')
  await h.until('its projects', (s) => s.includes('1 demo'))
  h.later(1000) // a choice takes no key that was typed ahead
  await h.keys('1')
  await h.until('the form', (s) => s.includes('[Editor]'))
  await h.type('hi')
  await h.keys('Enter')
  const { helper } = h.calls.find((x) => x[1] === 'helper.put')![2] as { helper: { id: string } }
  await h.until('the chat', () => h.calls.some((x) => x[1] === 'session.create'))
  expect(h.calls.find((x) => x[1] === 'session.create')![2]).toMatchObject({ helper: helper.id, prompt: 'hi' })
  expect(h.calls.find((x) => x[1] === 'session.create')![2]).not.toHaveProperty('permission')
  await h.until('its reply', (s) => /echo: hi\s/.test(s)) // the form is closed: it takes no more keys
  // the way back of a delete
  await h.type('/bots')
  await h.keys('Enter')
  await h.until('the list', (s) => s.includes('Write the notes'))
  await h.keys('d')
  await h.until('the question', (s) => s.includes('Remove the bot'))
  h.later(1000)
  await h.keys('y')
  await h.until('it is gone', (s) => s.includes('is removed'))
  h.later(1000)
  await h.keys('u')
  await h.until('it is back', (s) => s.includes('Write the notes'))
})
