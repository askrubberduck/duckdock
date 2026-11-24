import { expect, test } from 'bun:test'

import { asSessionId, asWorkspaceId } from '../ids.ts'
import type { HostProcs } from '../protocol.ts'
import { procRows, procTotals } from './procs.ts'

const MB = 2 ** 20
const chat = asSessionId('s1'),
  ws = asWorkspaceId('w1')
const p: HostProcs = {
  procs: [
    { pid: 1, ppid: 0, name: 'duckdock', cpu: 1, rss: 80 * MB },
    { pid: 2, ppid: 1, name: 'claude', cpu: 40, rss: 300 * MB, session: chat },
    { pid: 3, ppid: 2, name: 'duckdock', cpu: 0, rss: 40 * MB },
    { pid: 4, ppid: 1, name: 'sh', cpu: 0, rss: 2 * MB, script: { workspace: ws, name: 'dev' } },
    { pid: 5, ppid: 4, name: 'bun', cpu: 5, rss: 90 * MB },
    { pid: 6, ppid: 1, name: 'git', cpu: 2, rss: 10 * MB },
  ],
  cores: 8,
  mem: 16 * 2 ** 30,
}
const names = { chat: () => 'Fix login', workspace: () => 'cozy' }
const show = (r: ReturnType<typeof procRows>) =>
  r.map((x) => `${'  '.repeat(x.depth)}${x.label} ${x.cpu} ${x.rss / MB}`)

test('the tree: by ppid, each level by memory; a folded row sums its subtree', () => {
  expect(show(procRows(p, 'tree', 'mem', new Set(), names))).toEqual([
    'duckdock 1 80',
    '  claude 40 300',
    '    duckdock 0 40',
    '  sh 0 2',
    '    bun 5 90',
    '  git 2 10',
  ])
  expect(show(procRows(p, 'tree', 'cpu', new Set(['p1']), names))).toEqual(['duckdock 48 522'])
})

test("by chats: a chat's and a script's subtrees, then duckdock's own; totals", () => {
  expect(show(procRows(p, 'chats', 'cpu', new Set(), names))).toEqual([
    'Fix login 40 340',
    '  claude 40 300',
    '    duckdock 0 40',
    'cozy · dev 5 92',
    '  sh 0 2',
    '    bun 5 90',
    "duckdock's own 3 90",
    '  git 2 10',
    '  hostd 1 80',
  ])
  expect(procTotals(p)).toEqual({ cpu: 48, rss: 522 * MB })
})
