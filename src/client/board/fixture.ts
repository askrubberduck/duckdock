// A board post for tests (client, app, TUI): the human's, top level, unless o says otherwise.
import type { Post } from '../../protocol.ts'
import { asProjectId } from '../../protocol/ids.ts'

export const boardPost = (id: string, ts: number, o: Partial<Post> = {}): Post => ({
  id,
  project: asProjectId('p1'),
  author: { kind: 'human' },
  parent: null,
  text: `post ${id}`,
  tags: [],
  ts,
  depth: 0,
  hidden: false,
  woke: [],
  stopped: false,
  ...o,
})
