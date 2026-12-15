import { expect, test } from 'bun:test'

import type { SettingsView } from '../protocol.ts'
import { policyOf } from './factory-keys.ts'

// The one policy of Settings › Factory, both frontends: each layer's values, and what each row writes.
test('the policy reads the edited layer, its own over the one under it; a row writes the whole list it edits', () => {
  const app: SettingsView['app'] = {
    factory: { retries: 3, tasks: { code: [{ agent: 'codex' }, { agent: 'claude' }], review: [{ agent: 'claude' }] } },
  }
  const host: SettingsView['host'] = { factory: { retries: 1, tasks: { review: [{ agent: 'codex', off: true }] } } }
  const cases = [
    // [view, app layer edited] -> builder, retries, review on, its patches
    [{ app, host }, true],
    [{ app, host }, false],
    [{ host: {} }, true], // nothing set: the defaults
  ] as const
  expect(
    cases.map(([v, a]) => {
      const p = policyOf(v, a)
      return [
        p.builder,
        p.retries,
        p.review,
        p.builderPatch({ agent: 'opencode' }).factory.tasks,
        p.reviewPatch(!p.review).factory.tasks,
      ]
    }),
  ).toEqual([
    [
      { agent: 'codex' },
      3,
      true,
      { code: [{ agent: 'opencode' }, { agent: 'claude' }] },
      { review: [{ agent: 'claude', off: true }] }, // off: every entry off, never an empty list
    ],
    [
      { agent: 'codex' },
      1,
      false,
      { code: [{ agent: 'opencode' }, { agent: 'claude' }] },
      { review: [{ agent: 'codex' }] }, // on: the same reviewers on again
    ],
    [
      { agent: 'claude' },
      2,
      true,
      { code: [{ agent: 'opencode' }] },
      {
        review: [
          { agent: 'codex', off: true },
          { agent: 'claude', off: true },
        ],
      }, // the default reviewers, each off
    ],
  ])
  expect(policyOf({ host: {} }, true).retriesPatch(1)).toEqual({ factory: { retries: 1 } })
})
