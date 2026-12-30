import { expect, test } from 'bun:test'

import { boardPost } from '../../client/board/fixture.ts'
import { t } from '../../i18n/index.ts'
import type { Post } from '../../protocol.ts'
import { boardItems } from './board.ts'

// The board popup's rows (B). The list of views beside them: src/client/board/board.test.ts.
const rows = (posts: Post[], k: 'all' | 'hidden') =>
  boardItems({ posts, filter: { k }, sessions: [], w: 60 }, { view() {} })

test('the board popup: hidden posts in their own view; a post shows its options and that it asks the human', () => {
  const ask = boardPost('ask', 1, {
    author: { kind: 'factory' },
    tags: [{ kind: 'human' }],
    options: [{ label: 'merge' }, { label: 'wait' }],
  })
  const posts = [ask, boardPost('gone', 2, { hidden: true })]
  expect(rows(posts, 'hidden').map((x) => x.id)).toEqual(['gone'])
  const all = rows(posts, 'all')
  expect(all.map((x) => x.id)).toEqual(['ask'])
  const text = all[0]!.lines!.map((l) => l.map((c) => (typeof c === 'string' ? '' : c[0])).join('')).join('\n')
  expect(text).toMatch(/\[1\] merge +\[2\] wait/)
  expect(text).toContain(t('board.you'))
})
