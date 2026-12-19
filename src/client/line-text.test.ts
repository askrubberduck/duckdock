import { expect, test } from 'bun:test'

import { t } from '../i18n/index.ts'
import type { StepId, WayStep, When } from '../protocol.ts'
import { ruleText, stepWhy, whenText } from './line-text.ts'

const steps: { id: StepId; title?: string }[] = [{ id: 'check/audit', title: 'UI audit' }, { id: 'review' }]

test('each part of a condition has its words, and a reason names only the parts that decide', () => {
  const all: [When, string][] = [
    [{ kind: 'code' }, 'Kind: code'],
    [{ class: ['deep', 'light'] }, 'Class deep or light'],
    [{ source: 'tracker' }, 'Source: tracker'],
    [{ labels: 'ui' }, 'Label ui'],
    [{ parent: 'ENG-9' }, 'Epic ENG-9'],
    [{ priority: 'High' }, 'Priority High'],
    [{ paths: 'src/app/**' }, 'Changed src/app/**'],
    [{ lines: { over: 5, under: 90 } }, 'More than 5 changed lines, Fewer than 90 changed lines'],
    [{ steps: { audit: 'found', constructor: 'x' } }, 'UI audit: found, constructor: x'],
    [{ facts: { risk: ['high', 'top'], size: { over: 3 } } }, 'risk: high or top, size over 3'],
    [{ labels: 'ui', not: { paths: 'docs/**' } }, 'Label ui, Except: Changed docs/**'],
  ]
  for (const [w, text] of all) expect(whenText(w, steps)).toBe(text)

  const when: When = { labels: 'ui', paths: 'src/**', not: { lines: { under: 3 } } }
  const why = (s: Partial<WayStep>, id: StepId = 'review') => stepWhy({ id, is: 'no', ...s }, [])
  const stand = (merge: Partial<WayStep>) =>
    stepWhy({ id: 'pr/stand', is: merge.is ?? 'no', by: 'merge' }, [{ id: 'merge', is: 'no', ...merge }])
  const table: [string, string][] = [
    [why({ is: 'yes', when }), 'The condition holds: Label ui, Changed src/**, Except: Fewer than 3 changed lines'],
    [why({ is: 'yes', mark: 'done', when: { labels: 'ui' } }), 'Label ui'], // past: no claim that it holds now
    [why({ is: 'yes' }, 'check/audit'), t('line.why.always')],
    [why({ by: 'when', keys: ['labels'], when }), 'The condition does not hold: Label ui'],
    [
      why({ is: 'unknown', by: 'when', keys: ['paths', 'not.lines'], when }),
      'Depends on: Changed src/**, Except: Fewer than 3 changed lines',
    ],
    [why({ is: 'unknown', by: 'class' }), t('line.why.seats')],
    [why({ by: 'class' }), t('line.why.review')],
    [why({ by: 'class' }, 'plan'), t('line.why.plan')],
    [why({ by: 'rule' }, 'check'), t('line.why.check')],
    [why({ by: 'rule' }, 'merge'), t('line.why.merge')],
    // a step before a merge that the line does not make: the merge's own reason
    [stand({ by: 'rule' }), t('line.why.merge')],
    [stand({ by: 'off' }), `Merge: ${t('line.why.off')}`],
    [stand({ by: 'when', keys: ['labels'], when }), 'Merge: The condition does not hold: Label ui'],
    [stand({ is: 'unknown', by: 'when', keys: ['paths'], when }), 'Merge: Depends on: Changed src/**'],
    [stand({ is: 'yes' }), t('line.why.went')],
    [why({ by: 'work' }, 'accept'), t('line.why.doc')],
    [why({ by: 'work' }, 'pr/stand'), t('line.why.code')],
    [why({ by: 'went' }, 'check/audit'), t('line.why.went')],
    [why({ by: 'off' }), t('line.why.off')],
  ]
  for (const [got, want] of table) expect(got).toBe(want)
  expect(ruleText({ when: { labels: 'ui' }, set: { class: 'deep', reviewers: 2, rank: 'first' } }, steps)).toBe(
    'Label ui · class deep, reviewers: 2, first in the queue',
  )
})
