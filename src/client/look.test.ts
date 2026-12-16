// DD-169: a turn's footer names the model only when it changes.
import { expect, test } from 'bun:test'

import { setLang } from '../i18n/index.ts'
import type { AgentEvent, SessionEvent, WorkspaceStatus } from '../protocol.ts'
import type { GitOp } from './git-ops-domain.ts'
import { fmtTime, gitRefusal, prevModels, turnFoot } from './look.ts'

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

// The app's Status buttons and the TUI's f P U refuse a workspace.git op by one rule.
test('a git op runs unless busy, stale, mid-merge, unpublished or diverged', () => {
  setLang('en')
  const ok = { upstream: 'origin/b', sync: { ahead: 1, behind: 0 } } as WorkspaceStatus
  const cases: [GitOp, Partial<WorkspaceStatus>, GitOp | undefined, boolean, string | undefined][] = [
    ['fetch', {}, undefined, false, undefined],
    ['pull', {}, undefined, false, undefined],
    ['push', {}, undefined, false, undefined],
    ['abort', {}, undefined, false, undefined],
    ['fetch', {}, 'pull', false, 'Pulling…'],
    ['abort', {}, 'fetch', false, 'Fetching…'],
    ['push', {}, 'abort', true, 'Aborting…'],
    ['fetch', {}, undefined, true, 'Data may be stale.'],
    ['fetch', { op: 'rebase' }, undefined, false, undefined],
    ['pull', { op: 'rebase' }, undefined, false, 'A rebase is under way.'],
    ['push', { op: 'merge' }, undefined, false, 'A merge is under way.'],
    ['pull', { upstream: undefined }, undefined, false, 'not published'],
    ['push', { upstream: undefined }, undefined, false, undefined], // publish
    ['push', { sync: { ahead: 1, behind: 2 } }, undefined, false, 'Diverged: pull first'],
    ['pull', { sync: { ahead: 1, behind: 2 } }, undefined, false, undefined],
  ]
  for (const [op, st, busy, stale, why] of cases)
    expect([op, st, busy, stale, gitRefusal(op, { ...ok, ...st }, busy, stale)]).toEqual([op, st, busy, stale, why])
})
