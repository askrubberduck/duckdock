import { expect, test } from 'bun:test'

import { hostSettings, parse, projectSettings } from './settings-schema.ts'

const lenient = (v: object) => {
  const dropped: string[] = []
  return { settings: parse(projectSettings, v, 'project', dropped), dropped }
}
const strict = (v: object) => () => parse(hostSettings, v, 'host')

test("lenient: the deepest wrong key goes, an array's field whole, a table missing a required key", () => {
  expect(lenient({ factory: { wip: 1, watch: { admit: 2, votes: 3 } } })).toEqual({
    settings: { factory: { wip: 1, watch: { votes: 3 } } },
    dropped: ['project.factory.watch.admit must be a number over 0.5, at most 1'],
  })
  expect(lenient({ factory: { wip: 1, auto: [{ from: 'q' }] } }).settings).toEqual({ factory: { wip: 1 } })
  expect(lenient({ scripts: { run: { dev: { cwd: 'x' }, api: { command: 'y' } } } })).toEqual({
    settings: { scripts: { run: { api: { command: 'y' } } } },
    dropped: ['project.scripts.run.dev.command must be a string'],
  })
  expect(lenient({ factory: { watch: { y: 1 } } })).toEqual({
    settings: { factory: { watch: {} } },
    dropped: ['unknown setting project.factory.watch.y'],
  })
  expect(lenient({ prompt: 'p', files: [1], factory: { maxUsd: 0 } })).toEqual({
    settings: { prompt: 'p', factory: {} },
    dropped: ['project.files[0] must be a string', 'project.factory.maxUsd must be a number over 0'],
  })
  expect(() => lenient(['x'])).toThrow('project must be a table') // nothing left to drop: an error, never a loop
})

test('strict: the first issue, as <at> must be <what>', () => {
  expect(strict({ factory: { decide: { admit: 0.5 } } })).toThrow(
    'host.factory.decide.admit must be a number over 0.5, at most 1',
  )
  expect(strict({ factory: { watch: { votes: 16, admitN: 0 } } })).toThrow(
    'host.factory.watch.votes must be a whole number from 1 to 15',
  )
  expect(strict({ factory: { decide: { admitN: 51 } } })).toThrow(
    'host.factory.decide.admitN must be a whole number from 1 to 50',
  )
  expect(strict({ factory: { builder: { agent: 'gpt' } } })).toThrow(
    'host.factory.builder.agent must be claude, codex, opencode, antigravity',
  )
  expect(strict({ roles: { Pm: { agent: 'claude', brief: 'b' } } })).toThrow(
    `host.roles.Pm: a role is named in lower case letters, digits and -, not "human"`,
  )
  expect(strict({ factory: { kinds: { code: { done: 'document' } } } })).toThrow(
    `host.factory.kinds.code.done must be "commits" (a built-in kind's)`,
  )
  expect(strict({ factory: { reviewers: { pool: [{ agent: 'x' }] } } })).toThrow(
    'host.factory.reviewers.pool[0].agent must be claude, codex, opencode, antigravity',
  )
  expect(strict({ factory: { reviewer: false } })).toThrow('unknown setting host.factory.reviewer') // DD-104: the pool's
})

test('[factory] proposals takes a count; a negative one is refused', () => {
  expect(lenient({ factory: { proposals: 6 } }).settings).toEqual({ factory: { proposals: 6 } })
  expect(lenient({ factory: { proposals: 0 } }).settings).toEqual({ factory: { proposals: 0 } })
  expect(strict({ factory: { proposals: -1 } })).toThrow('host.factory.proposals must be a whole number, 0 or more')
})

test('retentionDays: a whole number of days from 30, or off', () => {
  for (const d of [30, 90, 'off'] as const) expect(strict({ retentionDays: d })()).toEqual({ retentionDays: d })
  for (const d of [29, 45.5, 'on', -1])
    expect(strict({ retentionDays: d })).toThrow(
      'host.retentionDays must be a whole number of days, 30 or more, or "off"',
    )
})
