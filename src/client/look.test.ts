// DD-169: a turn's footer names the model only when it changes.
import { expect, test } from 'bun:test'

import { setLang } from '../i18n/index.ts'
import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { fmtTime, prevModels, turnFoot } from './look.ts'

const evs = (...es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
const models = (es: SessionEvent[]) => {
  const prev = prevModels(es)
  return es.flatMap((e) => (e.type === 'turn_end' ? [turnFoot(e, undefined, prev.get(e.seq)).model] : []))
}

test("a turn a stop cut (no turn_end) is no turn's previous", () => {
  const es = evs(
    { type: 'turn_start', turn: 1 },
    { type: 'turn_end', turn: 1, model: 'claude-opus-5-5' },
    { type: 'turn_start', turn: 2 }, // cut: no turn_end
    { type: 'turn_start', turn: 3 },
    { type: 'turn_end', turn: 3, model: 'claude-opus-5-5' },
    { type: 'turn_end', turn: 4, model: 'claude-sonnet-4-5' },
  )
  expect(prevModels(es)).toEqual(
    new Map([
      [5, 'claude-opus-5-5'],
      [6, 'claude-opus-5-5'],
    ]),
  )
  expect(models(es)).toEqual(['opus 5.5', undefined, 'sonnet 4.5'])
})

test('a [1m] or dated id of the same model is no change', () => {
  const es = evs(
    { type: 'turn_end', turn: 1, model: 'claude-opus-5-5' },
    { type: 'turn_end', turn: 2, model: 'claude-opus-5-5[1m]' },
    { type: 'turn_end', turn: 3, model: 'claude-opus-5-5-20261101' },
    { type: 'turn_end', turn: 4, model: 'claude-opus-5-6' },
  )
  expect(models(es)).toEqual(['opus 5.5', undefined, undefined, 'opus 5.6'])
})

test('a time of day follows the interface language: English 12 h, Russian 24 h', () => {
  const at = new Date(2026, 0, 5, 14, 5).getTime()
  setLang('ru')
  expect(fmtTime(at, at)).toBe('14:05')
  expect(fmtTime(at - 5 * 3_600_000, at)).toBe('09:05')
  setLang('en')
  expect(fmtTime(at, at)).toMatch(/^2:05\sPM$/)
})
