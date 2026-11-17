import { expect, test } from 'bun:test'

import { appHarness } from './app-harness.tsx'

// Enter on a project row folds its workspaces and opens them again (panel.tsx toggleRow), through the key router.
test('enter on a project row folds it; again opens it', async () => {
  const h = await appHarness()
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.idle()
  await h.keys('Tab')
  for (let i = 0; i < 8 && !/›\s*▾ demo/.test(await h.frame()); i++) await h.keys('Up')
  expect(await h.frame()).toMatch(/›\s*▾ demo/)
  await h.keys('Enter')
  await h.until('demo folded', (s) => /›\s*▸ demo/.test(s) && !s.includes('Request logging'))
  await h.keys('Enter')
  await h.until('demo open', (s) => /›\s*▾ demo/.test(s) && s.includes('Request logging'))
})
