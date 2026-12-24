import { expect, test } from 'bun:test'

import { remoteAddr } from './serve-schema.ts'
import { hostSettings, parse, projectSettings } from './settings-schema.ts'

const lenient = (v: object) => {
  const dropped: string[] = []
  return { settings: parse(projectSettings, v, 'project', dropped), dropped }
}
const strict = (v: object) => () => parse(hostSettings, v, 'host')

test("lenient: the deepest wrong key goes, an array's field whole, a table missing a required key", () => {
  expect(lenient({ factory: { wip: 1, merge: { serial: 2, admin: true } } })).toEqual({
    settings: { factory: { wip: 1, merge: { admin: true } } },
    dropped: ['project.factory.merge.serial must be true or false'],
  })
  expect(lenient({ scripts: { run: { dev: { cwd: 'x' }, api: { command: 'y' } } } })).toEqual({
    settings: { scripts: { run: { api: { command: 'y' } } } },
    dropped: ['project.scripts.run.dev.command must be a string'],
  })
  expect(lenient({ factory: { foreman: { y: 1 } } })).toEqual({
    settings: { factory: { foreman: {} } },
    dropped: ['unknown setting project.factory.foreman.y'],
  })
  expect(lenient({ prompt: 'p', files: [1], factory: { maxUsd: 0 } })).toEqual({
    settings: { prompt: 'p', factory: {} },
    dropped: ['project.files[0] must be a string', 'project.factory.maxUsd must be a number over 0'],
  })
  expect(() => lenient(['x'])).toThrow('project must be a table') // nothing left to drop: an error, never a loop
})

test("lenient: what makes the factory's line is never repaired: it stays as written, with its errors", () => {
  const read = (factory: object) => {
    const line: string[] = [],
      dropped: string[] = [],
      v = { prompt: 'p', factory: { wip: 1, x: 1, ...factory } }
    expect(parse(projectSettings, structuredClone(v), 'project', dropped, line)).toEqual({
      prompt: 'p',
      factory: { wip: 1, ...factory },
    } as object)
    expect(dropped).toEqual(['unknown setting project.factory.x'])
    expect(() => parse(projectSettings, v, 'project', [])).toThrow(line[0]!) // no place for them: refused
    return line
  }
  expect(read({ steps: { review: { when: { label: 'a', paths: 'b' } }, docs: { run: 1 } } })).toEqual([
    'unknown setting project.factory.steps.review.when.label',
    'project.factory.steps.docs.run must be a list of [scripts.run] names',
  ])
})

test('strict: the first issue, as <at> must be <what>', () => {
  expect(strict({ factory: { kinds: { code: { done: 'document' } } } })).toThrow(
    `host.factory.kinds.code.done must be "commits" (a built-in kind's)`,
  )
  expect(strict({ factory: { kinds: { migration: { instruction: 'x' } } } })).toThrow(
    'host.factory.kinds.migration.done must be set',
  )
  expect(strict({ factory: { tasks: { review: [{ agent: 'x' }] } } })).toThrow(
    'host.factory.tasks.review[0].agent must be claude, codex, opencode, antigravity',
  )
  // a step's keys alone: what makes no line is lineOf's to refuse (protocol/factory-steps.test.ts)
  const step = (x: object) => strict({ factory: { steps: { docs: x } } })
  expect(step({ question: 'Ship \u202egnihton?' })).toThrow('docs.question must be one line of 1 to 500 characters')
  expect(step({ when: { path: 'src/**' } })).toThrow('unknown setting host.factory.steps.docs.when.path')
  expect(step({ when: { not: { lines: { over: 'x' } } } })).toThrow('docs.when.not.lines.over must be a number')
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
  // the engine goes into ssh's argv: never an option, a path or another scheme
  for (const engine of ['ssh://-oProxyCommand=x', 'ssh://a@-x', 'ssh://h/x', 'ssh://h x', 'tcp://h:2375', 'h'])
    expect(strict({ sandbox: { engine } })).toThrow('host.sandbox.engine must be ssh://host or ssh://user@host:port')
  expect(strict({ sandbox: { engine: 'ssh://me@build-1:22' } })).not.toThrow()
})

test('remote.addr: an https origin, lowercase, without a path; null unsets', () => {
  const error = 'addr.proxy must be https://host or https://host:port, lowercase, without a path'
  for (const [proxy, ok] of [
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
    const run = () => parse(remoteAddr, { proxy }, 'addr')
    if (ok) expect(run()).toEqual({ proxy })
    else expect(run).toThrow(error)
  }
  // A port that needs root would end the panel, its other ways too.
  expect(() => parse(remoteAddr, { port: 443 }, 'addr')).toThrow('addr.port must be an integer from 1024 to')
})
