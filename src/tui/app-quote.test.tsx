import { expect, test } from 'bun:test'

import { fresh } from './app-harness.tsx'

// A mouse selection in the transcript (use-quote-sel.ts): ^r replies to it, ^l adds it at the cursor; the message
// goes out as markdown quotes (client/quotes.ts).
test('a transcript selection becomes a reply quote and a quote chip, sent as markdown', async () => {
  const h = await fresh()
  const what = "I'll add a small logger"
  const lines = (await h.until('the agent text', (s) => s.includes(what))).split('\n')
  const y = lines.findIndex((l) => l.includes(what)),
    x = lines[y]!.indexOf(what)
  await h.mouse.drag(x, y, x + what.length, y)
  await h.until('the quote keys', (s) => s.includes('^r Reply'))
  await h.keys('C-r')
  await h.until('the reply over the composer', (s) => s.includes(`│ ${what}`) && !s.includes('^r Reply'))
  await h.mouse.drag(x, y, x + 'I'.length + 3, y)
  await h.until('the quote keys again', (s) => s.includes('^l Add to chat'))
  await h.keys('C-l')
  await h.until('the chip in the draft', (s) => s.includes('[Quote #1]'))
  await h.type('why?')
  await h.until('the text typed', (s) => s.includes('[Quote #1] why?'))
  await h.keys('Enter')
  await h.until('sent', () => h.calls.some(([, m]) => m === 'session.send'))
  const sent = h.calls.find(([, m]) => m === 'session.send')![2] as { text: string }
  expect(sent.text).toBe(`> ${what}\n\n> I'll\n\nwhy?`)
  expect(await h.until('the quotes cleared', (s) => !s.includes(`│ ${what}`))).not.toContain('[Quote #1]')
}, 20_000)
