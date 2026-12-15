import { expect, test } from 'bun:test'

import type { SettingsView } from '../protocol.ts'
import { ownPolicy, policyOf } from './factory-keys.ts'

// The one policy of Settings › Factory, both frontends: each layer's values, and what each row writes.
test('the policy reads the edited layer, its own over the one under it; a row writes the whole list it edits', () => {
  const app: SettingsView['app'] = {
    factory: { retries: 3, tasks: { code: [{ agent: 'codex' }, { agent: 'claude' }], review: [{ agent: 'claude' }] } },
  }
  const host: SettingsView['host'] = { factory: { retries: 1, tasks: { review: [{ agent: 'codex', off: true }] } } }
  const matrix: SettingsView['app'] = {
    tasks: { code: { models: [{ agent: 'codex' }] }, review: { models: [{ agent: 'claude' }] } },
  }
  const cases = [
    // [view, app layer edited] -> builder, retries, review on, its patches
    [{ app, host }, true],
    [{ app, host }, false],
    [{ host: {} }, true], // nothing set: the defaults
    // the matrix's rows: written back to them, not copied into the line's lists (which would stop following them)
    [{ app: matrix, host: {} }, true],
  ] as const
  expect(
    cases.map(([v, a]) => {
      const p = policyOf(v, a)
      return [p.builder, p.retries, p.review, p.builderPatch({ agent: 'opencode' }), p.reviewPatch(!p.review)]
    }),
  ).toEqual([
    [
      { agent: 'codex' },
      3,
      true,
      { factory: { tasks: { code: [{ agent: 'opencode' }, { agent: 'claude' }] } } },
      { factory: { tasks: { review: [{ agent: 'claude', off: true }] } } }, // off: every entry off, never an empty list
    ],
    [
      { agent: 'codex' },
      1,
      false,
      { factory: { tasks: { code: [{ agent: 'opencode' }, { agent: 'claude' }] } } },
      { factory: { tasks: { review: [{ agent: 'codex' }] } } }, // on: the same reviewers on again
    ],
    [
      { agent: 'claude' },
      2,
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
      2,
      true,
      { tasks: { code: { models: [{ agent: 'opencode' }] } } },
      { factory: { tasks: { review: [{ agent: 'claude', off: true }] } } }, // off: a matrix row has none, the line's list
    ],
  ])
  expect(policyOf({ host: {} }, true).retriesPatch(1)).toEqual({ factory: { retries: 1 } })
})

// A host's own values win over the app layer's there: the page names those hosts.
test('a host has its own policy when it sets the line lists, the retries or their matrix rows', () => {
  expect(
    [
      undefined,
      {},
      { factory: { wip: 2, on: true } },
      { factory: { retries: 1 } },
      { factory: { tasks: { review: [{ agent: 'codex' as const }] } } },
      { tasks: { code: { models: [{ agent: 'codex' as const }] } } },
    ].map(ownPolicy),
  ).toEqual([false, false, false, true, true, true])
})
