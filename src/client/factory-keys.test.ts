import { expect, test } from 'bun:test'

import type { SettingsView } from '../protocol.ts'
import { ownPolicy, policyOf } from './factory-keys.ts'

// The one policy of Settings › Factory, both frontends: each layer's values, and what each row writes.
test('the policy reads the edited layer, its own over the one under it; a row writes the whole list it edits; a host has its own once it sets the lists or their matrix rows', () => {
  const app: SettingsView['app'] = {
    factory: { tasks: { code: [{ agent: 'codex' }, { agent: 'claude' }], review: [{ agent: 'claude' }] } },
  }
  const host: SettingsView['host'] = { factory: { tasks: { review: [{ agent: 'codex', off: true }] } } }
  const matrix: SettingsView['app'] = {
    tasks: { code: { models: [{ agent: 'codex' }] }, review: { models: [{ agent: 'claude' }] } },
  }
  const cases = [
    // [view, app layer edited] -> builder, review on, its patches
    [{ app, host }, true],
    [{ app, host }, false],
    [{ host: {} }, true], // nothing set: the defaults
    // the matrix's rows: written back to them, not copied into the line's lists (which would stop following them)
    [{ app: matrix, host: {} }, true],
  ] as const
  expect(
    cases.map(([v, a]) => {
      const p = policyOf(v, a)
      return [p.builder, p.review, p.builderPatch({ agent: 'opencode' }), p.reviewPatch(!p.review)]
    }),
  ).toEqual([
    [
      { agent: 'codex' },
      true,
      { factory: { tasks: { code: [{ agent: 'opencode' }, { agent: 'claude' }] } } },
      { factory: { tasks: { review: [{ agent: 'claude', off: true }] } } }, // off: every entry off, never an empty list
    ],
    [
      { agent: 'codex' },
      false,
      { factory: { tasks: { code: [{ agent: 'opencode' }, { agent: 'claude' }] } } },
      { factory: { tasks: { review: [{ agent: 'codex' }] } } }, // on: the same reviewers on again
    ],
    [
      { agent: 'claude' },
      true,
      { tasks: { code: { models: [{ agent: 'opencode' }] } } }, // the builder's source: the matrix
      {
        factory: {
          tasks: {
            review: [
              { agent: 'codex', off: true },
              { agent: 'claude', off: true },
            ],
          },
        },
      }, // the default reviewers, each off
    ],
    [
      { agent: 'codex' },
      true,
      { tasks: { code: { models: [{ agent: 'opencode' }] } } },
      { factory: { tasks: { review: [{ agent: 'claude', off: true }] } } }, // off: a matrix row has none, the line's list
    ],
  ])
  expect(
    [
      undefined,
      {},
      { factory: { wip: 2, on: true } },
      { factory: { tasks: { review: [{ agent: 'codex' as const }] } } },
      { tasks: { code: { models: [{ agent: 'codex' as const }] } } },
    ].map(ownPolicy),
  ).toEqual([false, false, false, true, true])
})
