// A task's panel: its repositories with their PRs, one's own panel with the way back.
import { expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { project } from '../../client/factory/lane-fixture.ts'
import type { TaskRepo } from '../../client/task-folder.ts'
import { t } from '../../i18n/index.ts'
import type { PullRequest } from '../../protocol.ts'
import { asWorkspaceId } from '../../protocol/ids.ts'
import { panelPanes } from '../panes/registry.tsx'
import { panelHead, type PanelView } from './panel.tsx'

const repo = (name: string, pr?: Partial<PullRequest>): TaskRepo => ({
  w: {
    id: asWorkspaceId(name),
    projectId: project(name, `/r/${name}`).id,
    name: 'pay',
    repoPath: `/r/${name}`,
    dir: `/r/.duckdock/t/${name}`,
    mode: 'worktree',
    branch: 'duckdock/pay',
    baseBranch: null,
    ticket: null,
    parent: asWorkspaceId('t'),
  },
  path: name,
  ...(pr && { pr: { number: 7, title: 'Pay', state: 'open', checks: 'fail', base: 'main', ...pr } as PullRequest }),
})
const trees = [repo('api', {}), repo('web')]
const view = (at?: TaskRepo) =>
  ({
    host: 'local',
    ws: (at ?? trees[0]!).w,
    task: { trees, ...(at && { at }), pick() {} },
    pr: { others: [], acts: {} },
    stack: null,
    branch: 'duckdock/pay',
    failed: 0,
    changes: { count: null, files: [], order: [], options: [], sum: () => 0 },
    menu: {},
  }) as unknown as PanelView

test('a task lists its repositories with their PRs; a picked one shows its own head under the way back', () => {
  const tab = (at?: TaskRepo) => panelPanes(view(at) as never).changes
  const list = renderToStaticMarkup(tab().render()),
    head = renderToStaticMarkup(panelHead(view()))
  expect(tab()).toMatchObject({ listed: true })
  for (const x of ['api', '#7', t('pr.verdict.failing'), 'web', t('task.noPr')]) expect(list).toContain(x)
  expect(head).toContain(t('task.prs', { n: 1, of: 2 }))
  expect(head).toContain(t('pr.checks.fail'))
  const own = renderToStaticMarkup(panelHead(view(trees[1])))
  expect(own).toContain(t('task.back'))
  expect(own).toContain('>web<')
  expect(own).not.toContain(t('task.prs', { n: 1, of: 2 }))
})
