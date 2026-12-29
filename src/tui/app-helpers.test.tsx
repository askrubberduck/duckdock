import { expect, test } from 'bun:test'

import { appHarness } from './app-harness.tsx'

// Else a new bot has no conversation, or starts without the word of the human.
test('/bots makes a bot by words, and the human allows it more', async () => {
  const h = await appHarness({ prefs: { labs: ['bots'] } })
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.type('/bots')
  await h.keys('Enter')
  await h.until('no bots', (s) => s.includes('No bots yet'))
  await h.keys('n')
  await h.until('the hosts', (s) => s.includes('1 local'))
  h.later(1000) // a choice takes no key that was typed ahead
  await h.keys('1')
  await h.until('the draft', (s) => s.includes('What shall I take on?') && s.includes('Write to the bot'))
  await h.type('Write the notes')
  await h.keys('Enter')
  await h.until('its job', (s) => s.includes('I take it.') && !s.includes('What shall I take on?'))
  await h.type('more')
  await h.keys('Enter')
  await h.until('its card', (s) => s.includes('Allow the changes?'))
  await h.keys('C-o')
  await h.until('what it may do', (s) => s.includes('$20 at most') && s.includes('› Allow'))
  await h.keys('Enter')
  await h.until('it works', () => h.calls.some((x) => x[1] === 'helper.decide'))
  expect(h.calls.find((x) => x[1] === 'helper.decide')![2]).toMatchObject({ helper: { prompt: 'Write the notes' } })
})

// Else an answer goes to the bot in place of its task, which waits on.
test('the conversation of a bot answers the question of its task', async () => {
  const { createMockClient } = await import('../client/mock.ts') // after the harness has set the env
  const h = await appHarness({ prefs: { labs: ['bots'] }, client: createMockClient(undefined, true) })
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.type('/bots')
  await h.keys('Enter')
  await h.until('the bots', (s) => s.includes('Editor  Waits for you: 1'))
  await h.keys('Enter')
  await h.until('its task and its question', (s) => s.includes('waits for your answer') && s.includes('1  Remove both'))
  h.later(1000) // a prompt takes no key that was typed ahead
  await h.keys('1')
  await h.until('no question', (s) => !s.includes('Remove both'))
  const talk = h.store.selectedRow()!.session,
    { session, answers } = h.calls.find((x) => x[1] === 'session.answer')![2] as { session: string; answers: unknown }
  expect(talk).toMatchObject({ talk: true })
  expect(h.store.selectedRow()!.host.sessions.find((s) => s.id === session)).toMatchObject({ parent: talk.id })
  expect(answers).toEqual([['Remove both']])
})
