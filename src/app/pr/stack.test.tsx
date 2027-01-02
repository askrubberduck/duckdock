import { expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { syncKey } from '../../client/prs/stack-sync.ts'
import { scope } from '../../client/scope.ts'
import { t } from '../../i18n/index.ts'
import type { PullRequest, Workspace, WorkspaceStatus } from '../../protocol.ts'
import { asProjectId, asWorkspaceId } from '../../protocol/ids.ts'
import { PrHead } from '../panel/pr.tsx'
import type { PrActs } from './parts.tsx'
import { StackLayers } from './stack.tsx'

const pr = (
  number: number,
  head: string,
  base: string,
  position: number,
  o: Partial<PullRequest> = {},
): PullRequest => ({
  number,
  forge: 'github',
  title: `T${number}`,
  url: `https://github.com/o/r/pull/${number}`,
  author: '',
  head,
  base,
  state: 'open',
  draft: false,
  crossRepo: false,
  review: null,
  checks: 'pass',
  mergeable: 'clean',
  updatedAt: '',
  stack: { number: 9, position, size: 4, base: 'main' },
  ...o,
})
const ws: Workspace = {
  id: asWorkspaceId('w'),
  dir: '/w',
  projectId: asProjectId('p'),
  name: 'w',
  mode: 'worktree',
  repoPath: '/w',
  branch: 'c',
  baseBranch: null,
}
const head = (stack: PullRequest[], at: number, st?: Partial<WorkspaceStatus>) =>
  renderToStaticMarkup(
    <PrHead
      host="local"
      ws={ws}
      pr={stack[at]}
      failed={0}
      stack={stack}
      st={st as WorkspaceStatus}
      others={[ws]}
      acts={{} as PrActs}
    />,
  )
const layers = (stack: PullRequest[], at: number, st?: Partial<WorkspaceStatus>) =>
  renderToStaticMarkup(
    <StackLayers
      host="local"
      ws={ws}
      pr={stack[at]!}
      stack={stack}
      st={st as WorkspaceStatus}
      others={[ws]}
      acts={{} as PrActs}
      own
      close={() => {}}
    />,
  )
const text = (html: string, re: RegExp) => [...html.matchAll(re)].map((m) => m[1]!.replace(/<[^>]+>/g, ''))

// Catches: a stack merge offered while a layer below fails.
test('the panel head of a stacked PR: Merge N held by a failing layer below', () => {
  const stack = [
    pr(1, 'a', 'main', 1, { state: 'merged' }),
    pr(2, 'b', 'a', 2, { checks: 'fail' }),
    pr(3, 'c', 'b', 3),
    pr(4, 'd', 'c', 4, { behind: true }),
  ]
  expect(text(head(stack, 2), /<button[^>]*disabled=""[^>]*>([^<]+)<\/button>/g)).toEqual([t('pr.mergeN', { n: 2 })])
})

// Catches: no Rebase on a layer GitHub says is behind, or the rebase's banner without its way out (Continue, Abort).
test("the panel's own stack layer: Rebase while behind, the stopped rebase's banner in its place", () => {
  const stack = [pr(1, 'a', 'main', 1), pr(2, 'b', 'a', 2, { behind: true })]
  const buttons = (html: string) => text(html, /<button[^>]*>((?:(?!<\/button>).)*)<\/button>/g).filter(Boolean)
  expect(buttons(layers(stack, 1))).toContain(t('pr.stackRebaseBtn'))
  const st: Partial<WorkspaceStatus> = { op: 'rebase', conflicts: ['x.ts'] },
    html = head(stack, 1, st)
  expect(buttons(layers(stack, 1, st))).not.toContain(t('pr.stackRebaseBtn'))
  expect(buttons(html)).toEqual(expect.arrayContaining([t('pr.stackContinue'), t('git.abort')]))
  expect(html).toContain('x.ts')
})

// Catches: a stack sync under way that the popover does not show, or Rebase offered beside it (two moves of one layer).
test('the stack popover during a sync: its place in the head, Stop in place of Rebase, until it ends', async () => {
  const stack = [pr(1, 'a', 'main', 1), pr(2, 'b', 'a', 2, { behind: true })]
  const buttons = (html: string) => text(html, /<button[^>]*>((?:(?!<\/button>).)*)<\/button>/g).filter(Boolean)
  const k = syncKey('local', stack)
  await scope.emit('stackSyncs.at', { k, i: 1, n: 2 })
  try {
    const html = layers(stack, 1)
    expect(html).toContain(t('pr.syncing', { i: 1, n: 2 }))
    expect(buttons(html)).toContain(t('pr.syncStop'))
    expect(buttons(html)).not.toContain(t('pr.stackRebaseBtn'))
  } finally {
    await scope.emit('stackSyncs.end', { k })
  }
  expect(buttons(layers(stack, 1))).toContain(t('pr.stackRebaseBtn'))
})
