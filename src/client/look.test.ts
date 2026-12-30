// DD-169: a turn's footer names the model only when it changes.
import { expect, test } from 'bun:test'

import { setLang } from '../i18n/index.ts'
import type { WorkspaceStatus } from '../protocol.ts'
import type { GitOp } from './domains/git-ops.ts'
import { gitRefusal } from './look.ts'

// The app's Status buttons and the TUI's f P U refuse a workspace.git op by one rule.
test('a git op runs unless busy, stale, mid-merge, unpublished or diverged', () => {
  setLang('en')
  const ok = { upstream: 'origin/b', sync: { ahead: 1, behind: 0 } } as WorkspaceStatus
  const cases: [GitOp, Partial<WorkspaceStatus>, GitOp | undefined, boolean, string | undefined][] = [
    ['fetch', {}, undefined, false, undefined],
    ['pull', {}, undefined, false, undefined],
    ['push', {}, undefined, false, undefined],
    ['abort', {}, undefined, false, undefined],
    ['fetch', {}, 'pull', false, 'Pulling…'],
    ['abort', {}, 'fetch', false, 'Fetching…'],
    ['push', {}, 'abort', true, 'Aborting…'],
    ['fetch', {}, undefined, true, 'Data may be stale.'],
    ['fetch', { op: 'rebase' }, undefined, false, undefined],
    ['pull', { op: 'rebase' }, undefined, false, 'A rebase is under way.'],
    ['push', { op: 'merge' }, undefined, false, 'A merge is under way.'],
    ['pull', { upstream: undefined }, undefined, false, 'not published'],
    ['push', { upstream: undefined }, undefined, false, undefined], // publish
    ['push', { sync: { ahead: 1, behind: 2 } }, undefined, false, 'Diverged: pull first'],
    ['pull', { sync: { ahead: 1, behind: 2 } }, undefined, false, undefined],
  ]
  for (const [op, st, busy, stale, why] of cases)
    expect([op, st, busy, stale, gitRefusal(op, { ...ok, ...st }, busy, stale)]).toEqual([op, st, busy, stale, why])
})
