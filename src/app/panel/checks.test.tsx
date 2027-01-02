import { expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { PullRequest, Workspace, WorkspaceStatus } from '../../protocol.ts'
import { asProjectId, asWorkspaceId } from '../../protocol/ids.ts'
import type { PrActs } from '../pr/parts.tsx'
import { ChecksPane } from './checks.tsx'

const ws: Workspace = {
  id: asWorkspaceId('w'),
  dir: '/w',
  projectId: asProjectId('p'),
  name: 'w',
  mode: 'worktree',
  repoPath: '/w',
  branch: 'b',
  baseBranch: 'main',
}
const clean: WorkspaceStatus = {
  branch: 'b',
  baseBranch: 'main',
  baseSha: 'a',
  ahead: 1,
  behind: 0,
  dirty: 0,
  sessions: [],
  origin: 'o',
  upstream: 'origin/b',
  sync: { ahead: 0, behind: 0 },
}
// the buttons of the git rows, in their order
const acts = (st: Partial<WorkspaceStatus>, pr?: Partial<PullRequest>) =>
  [...html(st, pr).matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map((m) => m[1]!)
const html = (st: Partial<WorkspaceStatus>, pr?: Partial<PullRequest>) =>
  renderToStaticMarkup(
    <ChecksPane
      client={{} as Client}
      host="local"
      ws={ws}
      st={{ ...clean, ...st }}
      err={null}
      pr={pr && ({ number: 1, state: 'open', head: 'b', base: 'main', checks: 'pass', ...pr } as PullRequest)}
      stack={null}
      known
      v={null}
      acts={{ fix: () => Promise.resolve() } as unknown as PrActs}
      refresh={() => {}}
      confirm={() => {}}
    />,
  )

// Catches: a Pull that brings an amended commit back, a Push that brings back a merged PR's deleted branch or copies a
// fork's branch here, a Rebase that publishes a branch nobody published.
test('the Checks tab: each git row offers the next act that git takes', () => {
  const merge = t('pr.mergeBtn')
  expect(acts({ sync: { ahead: 2, behind: 0 } }, {})).toEqual([t('git.push'), merge])
  expect(acts({ sync: { ahead: 2, behind: 1 } }, {})).toEqual([t('pr.toChat'), merge])
  expect(acts({ sync: null }, { state: 'merged' })).toEqual([t('pr.archive')])
  expect(acts({ behind: 3 }, {})).toEqual([t('pr.stackRebaseBtn'), merge])
  expect(acts({ behind: 3 }, { crossRepo: true })).toEqual([merge])
  expect(acts({ upstream: null, sync: null }, { crossRepo: true })).toEqual([merge])
  expect(acts({ behind: 3, upstream: null, sync: null })).toEqual([t('git.publish')])
})

// Catches: "up to date" on a base that moved on, or on one that nobody counted.
test('the Checks tab: the base row claims only what is known', () => {
  const row = (st: Partial<WorkspaceStatus>, pr: Partial<PullRequest>) =>
    html(st, pr).match(/title="((?:main|dev)[^"]*)"/)?.[1]
  expect(row({}, {})).toBe(t('git.baseOk', { base: 'main' }))
  expect(row({ behind: 3 }, {})).toBe(t('git.baseMoved', { base: 'main', n: 3 }))
  expect(row({}, { base: 'dev' })).toBe('dev')
  expect(row({}, { base: 'dev', mergeable: 'conflict' })).toBe(t('git.baseDue', { base: 'dev' }))
})
