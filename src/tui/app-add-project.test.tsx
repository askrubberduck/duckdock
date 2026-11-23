import { expect, test } from 'bun:test'

import { onPr42 } from './app-harness.tsx'

// The add popup (a in the workspaces) in-process: shift+tab cycles its tabs, the folder tab makes a folder, the clone
// tab clones owner/repo.
const called = (h: Awaited<ReturnType<typeof onPr42>>, m: string) => h.calls.filter(([, x]) => x === m)

test('shift+tab cycles folder, clone and new; "+ new folder" makes the folder and lists it', async () => {
  const h = await onPr42('a')
  await h.until('the folder tab', (s) => s.includes('Add project · [folder] clone new') && s.includes('+ new folder'))
  await h.keys('BTab')
  await h.until('the clone tab', (s) => s.includes('Add project · folder [clone] new'))
  await h.keys('BTab')
  await h.until('the new tab', (s) => s.includes('Add project · folder clone [new]'))
  await h.keys('BTab')
  await h.until('the folder tab again', (s) => s.includes('[folder] clone new') && s.includes('+ new folder'))
  await h.keys('Down', 'Enter')
  await h.until('the name input', (s) => s.includes('New folder in ~/'))
  await h.type('playground')
  await h.keys('Enter')
  await h.until('inside the new folder', (s) => s.includes('+ add ~/playground/'))
  expect(called(h, 'fs.mkdir').map(([, , p]) => p)).toEqual([{ path: '~/playground' }])
})

test('the clone tab clones a typed owner/repo into the root by its name', async () => {
  const h = await onPr42('a')
  await h.until('the folder tab', (s) => s.includes('[folder] clone new'))
  await h.keys('BTab')
  await h.until('the gh repos', (s) => s.includes('me/demo'))
  await h.type('acme/tools')
  await h.until('the typed source', (s) => s.includes('clone acme/tools'))
  await h.keys('Enter')
  await h.until('the folder input', (s) => s.includes('Clone acme/tools into'))
  await h.keys('Enter')
  await h.settled()
  expect(called(h, 'project.clone').map(([, , p]) => p)).toEqual([{ url: 'acme/tools', path: '~/tools' }])
})
