import { expect, test } from 'bun:test'

import { setLang } from '../i18n/index.ts'
import { asProjectId } from '../ids.ts'
import type { FactoryEvent, FactoryLog } from '../protocol.ts'
import { eventLine, journal, logLine } from './factory-log.ts'
import { logRow } from './lane-fixture.ts'

const text = (l: FactoryLog) =>
  logLine(l)
    .segs.map((s) => s[0])
    .join('')
const sha = '0123456789abcdef0123456789abcdef01234567'
// one row a class, its en and ru words
const CASES: [string, FactoryLog, string, string][] = [
  ['entry', { ...logRow(1, 0, null, 'proposed'), by: 'the human' }, 'you → proposed', 'ты → предложена'],
  [
    'gate',
    { ...logRow(1, 1, 'proposed', 'queued'), by: 'decide:x', p: 0.96 },
    '✓ gate · go · decide .96',
    '✓ гейт · пустить · decide .96',
  ],
  ['gate kill', logRow(1, 1, 'proposed', 'dropped'), '✕ gate · kill', '✕ гейт · снять'],
  ['entry', logRow(1, 0, null, 'proposed'), 'in → proposed', 'вход → предложена'],
  [
    'follow-up',
    logRow(1, 0, null, 'proposed', 'from DD-3 run 2'),
    '└ follow-up proposed by DD-3',
    '└ продолжение от DD-3',
  ],
  [
    'auto rule',
    { ...logRow(1, 1, 'proposed', 'queued', 'go by rule 1'), by: 'rule 1' },
    '» auto rule · gate · go · rule 1',
    '» автоправило · гейт · пустить · rule 1',
  ],
  [
    'needs you',
    logRow(1, 3, 'working', 'waiting-human', 'no commits after 2 retries'),
    '! needs you: no commits after 2 retries',
    '! ждёт тебя: no commits after 2 retries',
  ],
  [
    'rework',
    logRow(1, 2, 'working', 'working', 'retry: no commit'),
    '↺ retried  retry: no commit',
    '↺ повтор  retry: no commit',
  ],
  [
    'review failed',
    logRow(1, 3, 'reviewing', 'working', 'review failed: c3'),
    '✕ review failed  c3',
    '✕ ревью не прошло  c3',
  ],
  [
    'check failed',
    logRow(1, 3, 'reviewing', 'working', 'check failed: exit 1'),
    '✕ check failed  exit 1',
    '✕ проверка не прошла  exit 1',
  ],
  [
    'pr',
    logRow(1, 4, 'reviewing', 'pr', 'https://gh/pr/1'),
    '⎇ PR opened  https://gh/pr/1',
    '⎇ PR открыт  https://gh/pr/1',
  ],
  ['merged', logRow(1, 5, 'pr', 'merged', sha), '✓ merged 0123456789ab', '✓ влита 0123456789ab'],
  [
    'merged by rule',
    { ...logRow(1, 5, 'pr', 'pr', `merged by rule at ${sha}`), by: 'rule merge' },
    '✓ merged 0123456789ab · by rule merge',
    '✓ влита 0123456789ab · решил rule merge',
  ],
  [
    'escaped',
    logRow(1, 6, 'merged', 'escaped', 'revert abc'),
    'merged → escaped  revert abc',
    'влита → откачена  revert abc',
  ],
  ['released', logRow(1, 7, 'merged', 'merged', 'released in v0.2.9'), '● released in v0.2.9', '● выпущена в v0.2.9'],
  [
    'out',
    logRow(1, 8, 'working', 'working', 'provider claude out'),
    '⚠ claude out · no new starts',
    '⚠ claude недоступен · новых запусков нет',
  ],
  [
    'wait',
    logRow(1, 8, 'working', 'working', 'provider: 529\noverloaded; waiting'),
    '⏸ provider error · waits  529 overloaded',
    '⏸ ошибка провайдера · ждёт  529 overloaded',
  ],
  ['asked', logRow(1, 9, 'working', 'working', 'question asked'), '? question asked', '? задан вопрос'],
  [
    'answered',
    logRow(1, 9, 'working', 'working', 'question answered after 4m'),
    'question answered after 4m',
    'ответ на вопрос через 4 мин',
  ],
  ['note', logRow(2, 10, 'working', 'working', 'asks human'), 'working · asks human', 'в работе · asks human'],
  ['move', logRow(1, 11, 'working', 'claimed'), 'working → claimed', 'в работе → заявлено'],
  [
    'merge wait',
    logRow(1, 12, 'pr', 'pr', 'waits for M5 (checks pending)'),
    '⏸ waits for M5 (checks pending)',
    '⏸ ждёт M5 (checks pending)',
  ],
  [
    'merge facts unread',
    logRow(1, 12, 'pr', 'pr', 'waits: tracker: 503'),
    '⏸ merge waits · its facts unread  tracker: 503',
    '⏸ слияние ждёт · факты не прочитаны  tracker: 503',
  ],
  [
    'merge failed',
    logRow(1, 12, 'pr', 'pr', 'failed: gh: 502'),
    '⏸ merge waits · gh failed  gh: 502',
    '⏸ слияние ждёт · gh не смог  gh: 502',
  ],
]

test.each(CASES)('logLine: %s, en and ru', (_, l, en, ru) => {
  expect(text(l)).toBe(en)
  setLang('ru')
  try {
    expect(text(l)).toBe(ru)
  } finally {
    setLang('en')
  }
})

test('logLine: the time and the key, #run past the first', () => {
  const l = logRow(2, 10, 'working', 'claimed')
  expect(logLine(l)).toMatchObject({ at: l.ts, key: 'DD-29#2' })
  expect(logLine(logRow(1, 0, null, 'queued')).key).toBe('DD-29')
})

const ev = (what: FactoryEvent['what'], text: string | null = null, by: string | null = null): FactoryEvent => ({
  project: asProjectId('p1'),
  ts: 5,
  what,
  text,
  by,
})
const evText = (e: FactoryEvent) =>
  eventLine(e)
    .segs.map((s) => s[0])
    .join('')
const EVENTS: [string, FactoryEvent, string, string][] = [
  [
    'halt',
    ev('halt', null, 'the human'),
    '■ line stopped by you — no new starts · decisions continue',
    '■ линию остановил ты — новых запусков нет · решения идут',
  ],
  ['resume', ev('resume', null, 'the human'), '● line runs again', '● линия снова идёт'],
  ['candidate', ev('candidate', '0123456789ab'), '◉ candidate at 0123456789ab', '◉ кандидат на 0123456789ab'],
  ['wait', ev('wait', 'waits for R5 (sign-off)'), '⏸ waits for R5 (sign-off)', '⏸ ждёт R5 (sign-off)'],
  ['wait, its own text', ev('wait', 'recipe running on 0123'), '⏸ recipe running on 0123', '⏸ recipe running on 0123'],
  ['signed', ev('signed', sha, 'the human'), 'you signed 0123456789ab off', 'ты подписал 0123456789ab'],
  [
    'signed, not the candidate',
    ev('signed-other', '0000000', 'the human'),
    'you signed 0000000 off, not the candidate',
    'ты подписал 0000000, но это не кандидат',
  ],
  ['probe', ev('probe', 'claude:a1'), '┆ probe claude:a1: still out', '┆ проба claude:a1: всё ещё недоступен'],
  ['back by a probe', ev('back', 'claude:a1'), '● claude:a1 back', '● claude:a1 снова доступен'],
  [
    'back by the human',
    ev('back', 'claude:a1', 'the human'),
    '● claude:a1 back · by you',
    '● claude:a1 снова доступен · решил ты',
  ],
]

test.each(EVENTS)('eventLine: %s, en and ru', (_, e, en, ru) => {
  expect(evText(e)).toBe(en)
  setLang('ru')
  try {
    expect(evText(e)).toBe(ru)
  } finally {
    setLang('en')
  }
})

test('journal: rows and events by time, an event no key', () => {
  const late = logRow(1, 9, 'working', 'claimed'),
    early = logRow(1, 1, null, 'queued'),
    mid = { ...ev('halt'), ts: logRow(1, 5, null, 'queued').ts }
  expect(journal([late, early], [mid]).map((l) => [l.at, l.key])).toEqual([
    [early.ts, 'DD-29'],
    [mid.ts, ''],
    [late.ts, 'DD-29'],
  ])
})
