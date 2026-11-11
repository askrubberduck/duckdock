// The factory's legend (the app's ? popover, the TUI's L panel): each mark the line draws, its glyph and role read
// from the tables that draw it (look.ts, lane.ts), and what it means (factory.legend.*).
import { t } from '../i18n/index.ts'
import type { FactoryState } from '../protocol.ts'
import { factGlyph, factRole, HUMAN_FACTS, MERGE_FACTS, PIP_GLYPH, PIP_ROLE, type Pip, STAGES } from './lane.ts'
import {
  ANDON_GLYPH,
  BLOCKED_GLYPH,
  CRITERION_LOOK,
  DISPUTE_GLYPH,
  FACTORY_LOOK,
  PROBE,
  REWORK_GLYPH,
  REWORK_ROLE,
  type Role,
  WAIT_GLYPH,
} from './look.ts'

export type LegendMark = { glyph: string; role: Role }
export type LegendRow = { id: LegendId; marks: LegendMark[]; text: string }

// The states by what they mean on the line; a group's marks are its states' looks, each once.
const STATES = {
  queued: ['proposed', 'deferred', 'queued'],
  working: ['claimed', 'working', 'reviewing'],
  waits: ['waiting-human', 'delivered'],
  done: ['accepted', 'applied'],
  pr: ['pr'],
  merged: ['merged', 'kept'],
  escaped: ['escaped'],
  closed: ['closed', 'dropped'],
} as const satisfies Record<string, FactoryState[]>
const PIPS: Pip[] = ['d', 'c', 'w', 'x', 'h', '']
const fact = (id: string, mark: 'd' | 'c' | ''): LegendMark => ({
  glyph: factGlyph({ id, mark }),
  role: factRole({ id, mark }),
})
const once = (ms: LegendMark[]) =>
  ms.filter((m, n) => ms.findIndex((x) => x.glyph === m.glyph && x.role === m.role) === n)

const ROWS = {
  pips: PIPS.map((p) => ({ glyph: PIP_GLYPH[p], role: PIP_ROLE[p] })),
  ...(Object.fromEntries(
    Object.entries(STATES).map(([id, ss]) => [id, once(ss.map((s) => FACTORY_LOOK[s]))]),
  ) as Record<keyof typeof STATES, LegendMark[]>),
  criteria: [CRITERION_LOOK.pass, CRITERION_LOOK.fail, CRITERION_LOOK.none],
  facts: [fact(MERGE_FACTS[0], 'd'), fact(MERGE_FACTS[0], 'c'), fact(HUMAN_FACTS[0]!, 'c'), fact(MERGE_FACTS[0], '')],
  rework: once(Object.values(REWORK_ROLE).map((role) => ({ glyph: REWORK_GLYPH, role }))),
  held: [{ glyph: PIP_GLYPH.h, role: PIP_ROLE.h }],
  needs: [{ glyph: PIP_GLYPH.w, role: PIP_ROLE.w }],
  blocked: [{ glyph: BLOCKED_GLYPH, role: 'err' }],
  provider: [
    { glyph: WAIT_GLYPH, role: 'warn' },
    { glyph: PROBE, role: 'warn' },
  ],
  dispute: [{ glyph: DISPUTE_GLYPH, role: 'warn' }],
  andon: [{ glyph: ANDON_GLYPH, role: 'err' }],
} satisfies Record<string, LegendMark[]>
export type LegendId = keyof typeof ROWS

export const factoryLegend = (): LegendRow[] =>
  (Object.keys(ROWS) as LegendId[]).map((id) => ({
    id,
    marks: ROWS[id],
    text: t(`factory.legend.${id}`, { stages: STAGES.map((s) => t(`lane.st.${s}`)).join(' · ') }),
  }))
