import { expect, test } from 'bun:test'

import { takeFrom } from './dock-take.ts'

test('takeFrom: only into a missing or empty dock.json; one entry per distinct non-empty copy, with its hosts', () => {
  const a = { branchPrefix: 'a/' },
    b = { branchPrefix: 'b/' }
  const apps = [
    { host: 'h1', app: a },
    { host: 'h2', app: {} },
    { host: 'h3' },
    { host: 'h4', app: { ...a } },
    { host: 'h5', app: b },
  ]
  expect(takeFrom({ dock: {}, missing: true }, apps)).toEqual([
    { hosts: ['h1', 'h4'], app: a },
    { hosts: ['h5'], app: b },
  ])
  expect(takeFrom({ dock: {} }, apps.slice(0, 2))).toEqual([{ hosts: ['h1'], app: a }])
  expect([takeFrom({ dock: a }, apps), takeFrom({ error: 'x' }, apps), takeFrom(undefined, apps)]).toEqual([[], [], []])
})
