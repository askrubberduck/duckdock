import { expect, test } from 'bun:test'

import { fresh } from './app-harness.tsx'

// A mouse selection in the transcript (use-quote-sel.ts): ^r replies to it, ^l adds it at the cursor; the message
// goes out as markdown quotes (client/chat/quotes.ts).
test('a transcript selection becomes a reply quote and a quote chip, sent as markdown', async () => {
  const h = await fresh()
  const what = 'See Bun.serve' // the turn's last text: an earlier one folds with its steps
  const at = (f: string) => {
    const lines = f.split('\n'),
      y = lines.findIndex((l) => l.includes(what) && !l.includes(`│ ${what}`))
    return { x: lines[y]!.indexOf(what), y }
  }
  // The subagent's row comes last and moves the text up: a drag before it would take another line.
  let { x, y } = at(
    await h.until('the agent text at rest', (s) => s.includes(what) && s.includes('Subagent "Run the slow suite"')),
  )
  await h.mouse.drag(x, y, x + what.length, y)
  await h.until('the quote keys', (s) => s.includes('^r Reply'))
  await h.keys('C-r')
  ;({ x, y } = at(
    await h.until('the reply over the composer', (s) => s.includes(`│ ${what}`) && !s.includes('^r Reply')),
  )) // the reply's box moves the transcript's end up
  await h.mouse.drag(x, y, x + 'See Bun'.length - 1, y)
  await h.until('the quote keys again', (s) => s.includes('^l Add to chat'))
  await h.keys('C-l')
  await h.until('the chip in the draft', (s) => s.includes('[Quote #1]'))
  await h.type('why?')
  await h.until('the text typed', (s) => s.includes('[Quote #1] why?'))
  await h.keys('Enter')
  await h.until('sent', () => h.calls.some(([, m]) => m === 'session.send'))
  const sent = h.calls.find(([, m]) => m === 'session.send')![2] as { text: string }
  expect(sent.text).toBe(`> ${what}\n\n> See Bun\n\nwhy?`)
  expect(await h.until('the quotes cleared', (s) => !s.includes(`│ ${what}`))).not.toContain('[Quote #1]')
}, 20_000)
