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
  expect(lenient({ factory: { decide: { y: 1 } } })).toEqual({
    settings: { factory: { decide: {} } },
    dropped: ['unknown setting project.factory.decide.y'],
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
  // a rule with a key less would let more go
  const rule = (when: object, set?: object) => read({ rules: [{ when: { source: 'agent', ...when }, set, go: true }] })
  expect(rule({ paths: 'docs/**' })[0]).toStartWith('project.factory.rules[0].when.paths must be left out')
  expect(rule({ label: 'docs' })).toEqual(['unknown setting project.factory.rules[0].when.label'])
  expect(rule({}, { maxUsd: 'x' })).toEqual(['project.factory.rules[0].set.maxUsd must be a number over 0'])
  expect(read({ hooks: [{ on: ['held'], run: ['tell'], step: 'check' }] })).toEqual([
    'unknown setting project.factory.hooks[0].step',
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
  expect(step({ agent: { agent: 'x' } })).toThrow('host.factory.steps.docs.agent.agent must be claude, codex,')
  expect(step({ ask: 'role:' })).toThrow('host.factory.steps.docs.ask must be "human" or "role:<name>"')
  expect(step({ question: 'Ship \u202egnihton?' })).toThrow('docs.question must be one line of 1 to 500 characters')
  expect(step({ when: { path: 'src/**' } })).toThrow('unknown setting host.factory.steps.docs.when.path')
  expect(step({ when: { not: { lines: { over: 'x' } } } })).toThrow('docs.when.not.lines.over must be a number')
  // a rule decides no go by what the gate cannot know, and sets no item free of its review
  const rule = (x: object) => strict({ factory: { rules: [x] } })
  const go = (x: object) => rule({ when: { source: 'tracker', ...x }, go: true })
  for (const [k, v] of Object.entries({ class: 'light', paths: 'a', lines: { under: 9 }, steps: {}, facts: {} })) {
    const late = `host.factory.rules[0].when.${k} must be left out in a rule with go: the gate does not know it yet`
    expect(go({ [k]: v })).toThrow(late)
    expect(go({ not: { [k]: v } })).toThrow(late.replace('when.', 'when.not.'))
  }
  expect(go({ source: ['agent', 'human'] })).toThrow('when.source must be "agent", "chat", "tracker" in a rule with go')
  expect(go({ kind: 'plan', not: { labels: 'risky' } })).not.toThrow()
  expect(rule({ go: true })).toThrow('host.factory.rules[0].when.source must be "agent", "chat", "tracker"')
  expect(rule({ when: { kind: 'plan' } })).toThrow('host.factory.rules[0] must be a rule with set or go')
  expect(rule({ set: { reviewers: 0 } })).toThrow('rules[0].set.reviewers must be a whole number, 1 or more')
  const hook = (x: object) => strict({ factory: { hooks: [x] } })
  expect(hook({ on: ['held'], run: ['tell'] })).not.toThrow()
  for (const x of [{ run: ['tell'] }, { on: [], run: ['tell'] }, { on: 'held', run: ['tell'] }])
    expect(hook(x)).toThrow('host.factory.hooks[0].on must be a list of events')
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
  // A port that needs root would end the panel, its other ways too.
  expect(() => parse(remoteAddr, { proxyPort: 443 }, 'addr')).toThrow('addr.proxyPort must be an integer from 1024 to')
})
