import { expect, test } from 'bun:test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { MouseButton } from '@opentui/core'

import { fresh, home } from './app-harness.tsx'

// The transcript under the pointer in-process (app-harness.tsx), on a chat of the mock: a step row opened in place,
// and the links of the agent's answer and of the Remote Control line, opened by a plain click through the system
// opener (prefs openLinks: system). The opener is a stand-in (clip.ts opener) that notes each URL it was given.
// Not the demo chat the TUI opens on: its last answer stays folded while its background subagent runs (#768).

test('a step opens in place at its full height and closes; a plain click opens a link, a drag, a right click or a link moved under the press does not', async () => {
  const { opener } = await import('./clip.ts') // after app-harness.tsx set the mock's dirs
  const stub = join(home, 'open'),
    log = join(home, 'opened'),
    was = opener.argv
  writeFileSync(stub, `#!/bin/sh\necho "$1" >> "${log}"\n`, { mode: 0o755 })
  opener.argv = (u) => [stub, String(u)]
  const opened = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [])
  const h = await fresh({ prefs: { openLinks: 'system' } })
  try {
    await h.keys('C-k')
    await h.type('Fix the login redirect loop')
    await h.keys('Enter')
    await h.until('its empty chat', (s) => s.includes('The duck is listening'))
    await h.keys('Tab') // its composer
    const url = `https://claude.ai/code/artifact/${'78a016d7-236e-4f3f-9627-1974201f5dae/'.repeat(3)}end`,
      docs = 'https://example.com/a_b'
    await h.type(`see ${url} and [the docs](${docs}) now`)
    await h.keys('Enter')
    let rows = (await h.until('the answer', (s) => s.includes('── turn 1 done'))).split('\n')
    const at = (what: string | RegExp, from = 0) => {
      const y = rows.findIndex((l, i) => i >= from && (typeof what === 'string' ? l.includes(what) : what.test(l)))
      if (y < 0) throw new Error(`no ${what} in:\n${rows.join('\n')}`)
      return [rows[y]!.search(typeof what === 'string' ? RegExp.escape(what) : what) + 1, y] as const
    }

    // the turn's Read: a click opens it, its output under it and the answer right after; a click closes it
    expect(rows[at('≡ Read  src/app.ts')[1]]).toMatch(/Read 3 lines/)
    await h.mouse.click(...at('≡ Read  src/app.ts'))
    rows = (await h.until('the step open', (s) => s.includes('● Read(src/app.ts)'))).split('\n')
    const y = at('● Read(src/app.ts)')[1]
    // its three lines (one blank), the gap between entries, then the answer: none drawn over another
    expect(rows.slice(y + 1, y + 6).map((l) => /⎿  import|serve\(\{ \.\.\. \}\)|● echo: see/.exec(l)?.[0])).toEqual([
      '⎿  import',
      undefined,
      'serve({ ... })',
      undefined,
      '● echo: see',
    ])
    await h.mouse.click(...at('● Read(src/app.ts)'))
    rows = (await h.until('the step closed', (s) => s.includes('≡ Read  src/app.ts'))).split('\n')

    // the answer's links: the bare URL wrapped over two rows (a click on its second), the markdown link's label
    const answer = at('● echo: see')[1]
    expect(rows[answer + 1]).toContain('end')
    await h.mouse.click(...at(/end\b/, answer + 1))
    await h.until('the bare URL opened', () => opened().length === 1)
    await h.mouse.click(...at('the docs', answer))
    await h.until('the label opened', () => opened().length === 2)
    expect(opened()).toEqual([url, docs])
    // a right click, a drag, a press dragged away and back, a ctrl-selection, a link moved under a held press: none
    // opens. After each, a plain click on the bare URL: the next URL opened is that one.
    const [dx, dy] = at('the docs', answer)
    const none = async (what: string, gesture: () => Promise<unknown>) => {
      const n = opened().length
      await gesture()
      rows = (await h.settled()).split('\n')
      await h.mouse.click(...at(/end\b/, at('● echo: see')[1] + 1))
      await h.until(`the bare URL opened after ${what}`, () => opened().length > n)
      const got = opened().slice(n)
      if (got.join() !== url) throw new Error(`${what} opened a link: ${got.join(', ')}`)
    }
    await none('a right click', () => h.mouse.click(dx, dy, MouseButton.RIGHT))
    await none('a drag', () => h.mouse.drag(dx, dy, dx + 6, dy))
    await none('a press dragged away and back', async () => {
      await h.mouse.pressDown(dx, dy)
      await h.mouse.moveTo(dx + 5, dy)
      await h.mouse.moveTo(dx, dy)
      await h.mouse.release(dx, dy)
    })
    await none('a ctrl-selection', async () => {
      await h.mouse.pressDown(dx + 4, dy, MouseButton.LEFT, { modifiers: { ctrl: true } })
      await h.mouse.release(dx, dy)
    })
    // held while /expand opens the Read above: the label moves down, the release is on other text
    await none('a link moved under a held press', async () => {
      await h.mouse.pressDown(dx, dy)
      await h.type('/expand')
      await h.keys('Enter')
      await h.until(
        'the label moved',
        (s) => s.includes('● Read(src/app.ts)') && !s.split('\n')[dy]!.includes('the docs'),
      )
      await h.mouse.release(dx, dy)
    })

    // Remote Control on: its line's claude.ai link opens on a click
    await h.type('/remote')
    await h.keys('Enter')
    rows = (
      await h.until('the Remote Control line', (s) => /Remote Control: https:\/\/claude\.ai\/code\/cse_/.test(s))
    ).split('\n')
    const n = opened().length
    await h.mouse.click(...at('cse_'))
    await h.until('the Remote Control link opened', () => opened().length > n)
    expect(opened().at(-1)).toMatch(/^https:\/\/claude\.ai\/code\/cse_mock\w+$/)
  } finally {
    opener.argv = was
    await h.done()
  }
}, 15000)

// A file the human's message tagged (refsIn, as hostd read it): its tag links, a click shows the file in the main view
// (the workspace view's, use-art-view.ts show), as the app opens it in a main-area tab.
test("a click on a file's tag in the human's message shows the file in the main view", async () => {
  const h = await fresh()
  try {
    await h.keys('C-k')
    await h.type('Fix the login redirect loop')
    await h.keys('Enter')
    await h.until('its empty chat', (s) => s.includes('The duck is listening'))
    await h.keys('Tab')
    await h.type('read @src/log.ts now')
    await h.keys('Enter')
    const rows = (await h.until('the answer', (s) => s.includes('── turn 1 done'))).split('\n')
    const y = rows.findIndex((l) => l.includes('❯ read @src/log.ts'))
    await h.mouse.click(rows[y]!.indexOf('@src/log.ts') + 2, y)
    await h.until('the file in the main view', (s) => s.includes('mock contents of src/log.ts'))
  } finally {
    await h.done()
  }
}, 15000)
