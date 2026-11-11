import { expect, test } from 'bun:test'

import { en } from '../i18n/en.ts'
import { ru } from '../i18n/ru.ts'
import { RUNNING } from '../protocol.ts'
import { PIP_GLYPH, PIP_ROLE, STATION_LOOK } from './lane.ts'
import { factoryLegend, LEGEND_STATES } from './legend.ts'
import { BLOCKED_GLYPH, CRITERION_LOOK, DISPUTE_GLYPH, FACTORY_LOOK, PROBE, REWORK_GLYPH, WAIT_GLYPH } from './look.ts'

const rows = Object.fromEntries(factoryLegend().map((r) => [r.id, r]))
const marks = (id: string) => rows[id]!.marks.map((m) => `${m.glyph} ${m.role}`)

test('the legend reads its marks from the tables that draw them', () => {
  expect(marks('pips')).toEqual((['d', 'c', 'w', 'x', 'h', ''] as const).map((p) => `${PIP_GLYPH[p]} ${PIP_ROLE[p]}`))
  expect(marks('pips')).toEqual(['● ok', '◉ text', '! accent', '● err', '◐ dim', '○ dim']) // DD-139: as the design's, ahead dim
  expect(marks('working')).toEqual(RUNNING.map((s) => `${FACTORY_LOOK[s].glyph} ${FACTORY_LOOK[s].role}`))
  expect(marks('ahead')).toEqual([`${STATION_LOOK.f.glyph} dim`]) // an ahead pip's role
  expect(marks('merged')).toEqual([`${FACTORY_LOOK.merged.glyph} gh-done`]) // merged and kept: one mark
  expect(marks('criteria')).toEqual([
    `${CRITERION_LOOK.pass.glyph} ok`,
    `${CRITERION_LOOK.fail.glyph} err`,
    `${CRITERION_LOOK.none.glyph} dim`,
  ])
  expect(marks('facts')).toEqual(['✓ ok', '✗ err', '✋ accent', '· dim'])
  expect(marks('rework')).toEqual([`${REWORK_GLYPH} err`, `${REWORK_GLYPH} warn`, `${REWORK_GLYPH} dim`])
  expect(marks('blocked')).toEqual([`${BLOCKED_GLYPH} err`])
  expect(marks('provider')).toEqual([`${WAIT_GLYPH} warn`, `${PROBE} warn`])
  expect(marks('dispute')).toEqual([`${DISPUTE_GLYPH} warn`])
})

test('every row has its words in en and ru', () => {
  for (const r of factoryLegend()) {
    const k = `factory.legend.${r.id}` as keyof typeof en
    expect([k, !!en[k], !!ru[k]]).toEqual([k, true, true])
    expect(r.text).not.toContain('{')
  }
})

test('every factory state is in one legend group', () => {
  expect(Object.values(LEGEND_STATES).flat().map(String).sort()).toEqual(Object.keys(FACTORY_LOOK).sort())
})
