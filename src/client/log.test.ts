import { expect, test } from 'bun:test'

import type { LogCommit, LogTurn } from '../protocol.ts'
import { asSessionId } from '../protocol/ids.ts'
import { logRows } from './log.ts'

const a = asSessionId('a'),
  b = asSessionId('b')
const turn = (session: typeof a, n: number, at: number): LogTurn => ({
  session,
  turn: n,
  at,
  text: '',
  added: 1,
  removed: 0,
})
const commit = (sha: string, at: number, by?: LogCommit['turn']): LogCommit => ({
  sha,
  subject: sha,
  at,
  ...(by && { turn: by }),
})
const shape = (x: Parameters<typeof logRows>[0]) =>
  logRows(x).map((r) => (r.k === 'turn' ? `${r.turn.session}${r.turn.turn}` : r.k === 'loose' ? '-' : r.c.sha))

// Catches: a commit under another chat's turn of the same number, or one of no turn lost or shown inside a turn.
test('logRows: commits stand under their turn; those of none under one head, in their time', () => {
  const turns = [turn(b, 1, 30), turn(a, 1, 10)]
  const commits = [
    commit('late', 40),
    commit('b2', 32, { session: b, turn: 1 }),
    commit('b1', 31, { session: b, turn: 1 }),
    commit('mid2', 22),
    commit('mid1', 21),
    commit('a1', 11, { session: a, turn: 1 }),
  ]
  expect(shape({ commits, turns })).toEqual(['-', 'late', 'b1', 'b2', 'b1', '-', 'mid2', 'mid1', 'a1', 'a1'])
  expect(shape({ commits: [commit('x', 2), commit('y', 1)], turns: [] })).toEqual(['x', 'y'])
})
