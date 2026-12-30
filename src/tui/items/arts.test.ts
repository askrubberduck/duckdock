import { expect, test } from 'bun:test'

import { asSessionId, asWorkspaceId } from '../../protocol/ids.ts'
import { artCommentItems, artsItems } from './arts.ts'

// The artifacts popup's rows over each kind of file: md and text show in the main view; pdf, an image and html, whose
// viewers are the app's, say so on the notice line.
test("the artifacts popup: md and text open in the terminal, the app's types say to open them there, a Claude Doc its link", () => {
  const shown: string[] = [],
    said: string[] = []
  const paths = ['a.md', 'notes.markdown', 'b.txt', 'c.pdf', 'd.png', 'e.svg', 'f.html']
  const doc = { path: 'https://claude.ai/artifact/x', kind: 'doc' as const, at: 9, title: 'Plan' }
  const rows = artsItems(
    {
      arts: [
        ...paths.map((path, i) => ({
          path,
          kind: i ? ('auto' as const) : ('published' as const),
          at: i,
          ...(!i && { title: 'A' }),
        })),
        doc,
      ],
      pages: [{ path: 'http://localhost:5173/shop', open: 2 }],
    },
    {
      page: (p) => void shown.push(`page ${p}`),
      show: (a) => void shown.push(a.path),
      note: (x) => void said.push(x),
      link: (u) => void shown.push(`link ${u}`),
    },
  )
  for (const r of rows) r.run!()
  expect(rows.map((r) => [r.left, r.right])).toEqual([
    ['▤ http://localhost:5173/shop', '2 open threads'],
    ['● A', 'a.md'],
    ...paths.slice(1).map((p) => [`○ ${p}`, p]),
    ['↗ Plan', 'Claude Doc'],
  ])
  expect(shown).toEqual([
    'page http://localhost:5173/shop',
    'a.md',
    'notes.markdown',
    'b.txt',
    'link https://claude.ai/artifact/x',
  ])
  expect(said.map((x) => x.split(' ')[1])).toEqual(['c.pdf', 'd.png', 'e.svg', 'f.html'])
})

// q's menu over a file's threads: its original (when it has one), the chat comment and a new thread first, then each open thread's reply and Resolve;
// a resolved thread has none. A prompt's text goes to its own act.
test("an artifact's q menu: chat, new thread, then each open thread's reply and resolve", async () => {
  const done: string[] = []
  const th = (id: string, state: 'open' | 'resolved', by: 'human' | 'agent', quote?: string) => ({
    id,
    ws: asWorkspaceId('w'),
    path: 'a.md',
    ...(quote && { quote }),
    session: asSessionId('s'),
    state,
    at: 0,
    notes: [{ by, text: 'x', at: 0 }],
  })
  const rows = artCommentItems(
    {
      threads: [
        th('t1', 'open', 'human', 'Pro is $20\nmore'),
        th('t2', 'open', 'agent'),
        th('t3', 'resolved', 'agent'),
      ],
    },
    {
      original: () => done.push('original'),
      chat: () => done.push('chat'),
      write: (title, send) => (done.push(`write ${title}`), send('hi')),
      open: async (text) => void done.push(`open ${text}`),
      note: async (id, text) => void done.push(`note ${id} ${text}`),
      resolve: (id) => done.push(`resolve ${id}`),
    },
  )
  expect(rows.map((r) => [r.left, r.right])).toEqual([
    ['Original', ''],
    ['Comment in the chat', ''],
    ['New thread on the file', ''],
    ['Reply: «Pro is $20»', 'waits for the agent'],
    ['Resolve: «Pro is $20»', ''],
    ['Reply: whole file', ''],
    ['Resolve: whole file', ''],
  ])
  for (const r of rows) await r.run!()
  expect(done).toEqual([
    'original',
    'chat',
    'write New thread on the file',
    'open hi',
    'write «Pro is $20»',
    'note t1 hi',
    'resolve t1',
    'write whole file',
    'note t2 hi',
    'resolve t2',
  ])
})
