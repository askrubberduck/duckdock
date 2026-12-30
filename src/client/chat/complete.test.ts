import { expect, test } from 'bun:test'

import { asProjectId, asSessionId, asWorkspaceId } from '../../protocol/ids.ts'
import { complete, type MentionSrc } from './complete.ts'

const p = asProjectId('p1'),
  w1 = asWorkspaceId('w1'),
  w2 = asWorkspaceId('w2')
const src: MentionSrc = {
  ws: w2,
  chats: [
    { id: asSessionId('s1'), title: 'router split', workspace: { id: w1, projectId: p, branch: 'dd-240' } as never },
    { id: asSessionId('s2'), title: 'ports', handle: 'mallard', workspace: { id: w2, projectId: p } as never },
    {
      id: asSessionId('s3'),
      title: 'review',
      handle: 'pintail',
      aliases: ['old-duck'], // a rename keeps its old handle
      workspace: { id: w1, projectId: p } as never,
    },
  ],
  remote: [
    { id: asSessionId('r1'), handle: 'marbled', title: 'site', agent: 'claude', kind: 'chat', host: 'mini' },
    { id: asSessionId('r2'), handle: 'mallard', title: 'clash', agent: 'claude', kind: 'chat', host: 'mini' },
    { id: asSessionId('r3'), handle: 'old-duck', title: 'alias clash', agent: 'claude', kind: 'chat', host: 'mini' },
  ],
  files: ['src/app/main.tsx', 'README.md', 'LICENSE', 'src/app/[id]/page.tsx'],
  tickets: [{ key: 'DD-148', title: 'dock' }, { key: 'XY-1' }],
}
const ins = (text: string, caret = text.length) =>
  complete(text, caret, src)?.items.map((x) => `${x.group}:${x.insert}`)

// The one word rule of both composers and the feed: tagsIn's boundary, chats (own workspace first, then the project,
// then other hosts; a local name hides a remote one), files, # tickets; null when nothing matches.
test('complete: the word at the caret and its candidates', () => {
  expect(complete('hi @ma', 6, src)).toEqual({
    from: 3,
    to: 6,
    items: [
      { label: '@mallard', insert: '@mallard', group: 'chats', detail: 'ports · this workspace' },
      { label: '@marbled', insert: '@marbled', group: 'chats', detail: 'site · host mini' },
      { label: '@src/app/main.tsx', insert: '@src/app/main.tsx', group: 'files', detail: '' },
    ],
  })
  expect(ins('@')).toEqual([
    'chats:@mallard',
    'chats:@s1',
    'chats:@pintail',
    'chats:@marbled',
    'files:@src/app/main.tsx',
    'files:@README.md',
    'files:@./LICENSE', // in the form hostd's file tag reads whole; [id] it cannot
  ])
  expect(ins('@pin')).toEqual(['chats:@pintail']) // by its duck's name too
  expect(ins('@old-d')).toEqual(['chats:@pintail']) // by an alias, which hides a remote chat of that handle, as in hostd
  expect(ins('@dd-2')).toEqual(['chats:@s1']) // by branch
  expect(ins('@src/ap')).toEqual(['files:@src/app/main.tsx'])
  expect(complete('@mal and', 2, src)).toMatchObject({ from: 0, to: 4 }) // the whole word, a pick replaces it
  expect(ins('see #dd')).toEqual(['tickets:#DD-148'])
  expect(ins('#dock')).toEqual(['tickets:#DD-148']) // by title
  expect(ins('a@b')).toBeUndefined() // an address, not a tag
  expect(ins('x#DD')).toBeUndefined()
  expect(ins('@zz')).toBeUndefined()
})
