import { expect, test } from 'bun:test'

import { asSessionId, asWorkspaceId } from '../ids.ts'
import type { HostProcs } from '../protocol.ts'
import { procRows } from './procs.ts'

const MB = 2 ** 20
const chat = asSessionId('s1'),
  ws = asWorkspaceId('w1')
const p: HostProcs = {
  procs: [
    { pid: 1, ppid: 0, name: 'duckdock', cpu: 0.1, rss: 80 * MB },
    { pid: 2, ppid: 1, name: 'claude', cpu: 5, rss: 300 * MB, session: chat },
    { pid: 3, ppid: 2, name: 'duckdock', cpu: 0, rss: 40 * MB },
    { pid: 4, ppid: 1, name: 'sh', cpu: 0, rss: 2 * MB, script: { workspace: ws, name: 'dev' } },
    { pid: 5, ppid: 4, name: 'bun', cpu: 0.6, rss: 90 * MB },
    { pid: 6, ppid: 1, name: 'git', cpu: 0.3, rss: 10 * MB },
  ],
  load: {
    cpus: 8,
    cpuModel: 'Apple M1',
    cpuSpeed: 2400,
    cpuUsage: 0.98,
    ownCpu: 0.06,
    memTotal: 16 * 2 ** 30,
    memAvailable: 4 * 2 ** 30,
    ownMem: 522 * MB,
    gpu: null,
  },
  hist: [],
}
const names = { chat: () => 'Fix login', workspace: () => 'cozy' }
const show = (r: ReturnType<typeof procRows>) =>
  r.map((x) => `${'  '.repeat(x.depth)}${x.label} ${Number(x.cpu.toFixed(1))} ${x.rss / MB}`)

test('the tree: by ppid, each level by memory; a folded row sums its subtree', () => {
  expect(show(procRows(p, 'tree', 'mem', new Set(), names))).toEqual([
    'duckdock 0.1 80',
    '  claude 5 300',
    '    duckdock 0 40',
    '  sh 0 2',
    '    bun 0.6 90',
    '  git 0.3 10',
  ])
  expect(show(procRows(p, 'tree', 'cpu', new Set(['p1']), names))).toEqual(['duckdock 6 522'])
})

test("by chats: a chat's and a script's subtrees, then duckdock's own", () => {
  expect(show(procRows(p, 'chats', 'cpu', new Set(), names))).toEqual([
    'Fix login 5 340',
    '  claude 5 300',
    '    duckdock 0 40',
    'cozy · dev 0.6 92',
    '  sh 0 2',
    '    bun 0.6 90',
    "duckdock's own 0.4 90",
    '  git 0.3 10',
    '  duckdock 0.1 80',
  ])
})
