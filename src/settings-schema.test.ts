import { expect, test } from 'bun:test'

import { remoteAddr } from './serve-schema.ts'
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
  expect(strict({ factory: { kinds: { code: { builder: { agent: 'gpt' } } } } })).toThrow(
    'host.factory.kinds.code.builder.agent must be claude, codex, opencode, antigravity',
  )
  expect(strict({ roles: { Pm: { agent: 'claude', brief: 'b' } } })).toThrow(
    `host.roles.Pm: a role is named in lower case letters, digits and -, not "human"`,
  )
  expect(strict({ factory: { kinds: { code: { done: 'document' } } } })).toThrow(
    `host.factory.kinds.code.done must be "commits" (a built-in kind's)`,
  )
  expect(strict({ factory: { tasks: { review: [{ agent: 'x' }] } } })).toThrow(
    'host.factory.tasks.review[0].agent must be claude, codex, opencode, antigravity',
  )
  expect(strict({ factory: { reviewer: false } })).toThrow('unknown setting host.factory.reviewer') // DD-104: the pool's
  // boundaries: [factory] proposals is a count; retentionDays whole days from 30, or off
  expect(strict({ factory: { proposals: -1 } })).toThrow('host.factory.proposals must be a whole number, 0 or more')
  expect(strict({ permissions: { review: { agentRounds: 0 } } })).toThrow(
    'host.permissions.review.agentRounds must be a whole number, 1 or more',
  )
  expect(strict({ factory: { proposals: 0 }, retentionDays: 30 })()).toEqual({
    factory: { proposals: 0 },
    retentionDays: 30,
  })
  expect(strict({ retentionDays: 'off' })()).toEqual({ retentionDays: 'off' })
  for (const d of [29, 45.5, 'on'])
    expect(strict({ retentionDays: d })).toThrow(
      'host.retentionDays must be a whole number of days, 30 or more, or "off"',
    )
})

test('remote.addr: an https origin, lowercase, without a path; null unsets', () => {
  const error = 'addr.origin must be https://host or https://host:port, lowercase, without a path'
  for (const [origin, ok] of [
    ['https://panel.example.ts.net', true],
    ['https://panel.example.ts.net:8443/', true],
    ['https://[fd7a:115c::1]:8443', true],
    [null, true],
    ['https://panel.example.ts.net/app', false],
    ['https://panel.example.ts.net?x=1', false],
    ['http://panel.example.ts.net', false],
    ['panel.example.ts.net', false],
    ['https://Panel.example.ts.net', false],
    ['https://panel_1.example.ts.net', false],
    ['https://me@panel.example.ts.net', false],
  ] as const) {
    const run = () => parse(remoteAddr, { origin }, 'addr')
    if (ok) expect(run()).toEqual({ origin })
    else expect(run).toThrow(error)
  }
})
