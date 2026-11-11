// The factory's legend (the app's ? popover, the TUI's L panel): each mark the line draws, its glyph and role read
// from the tables that draw it (look.ts, lane.ts), and what it means (factory.legend.*).
import { t } from '../i18n/index.ts'
import { type FactoryState, GATE, RUNNING } from '../protocol.ts'
import {
  factGlyph,
  factRole,
  HUMAN_FACTS,
  MERGE_FACTS,
  PIP_GLYPH,
  PIP_ROLE,
  type Pip,
  RELEASE_FACTS,
  STAGES,
  STATION_LOOK,
} from './lane.ts'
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

type LegendMark = { glyph: string; role: Role }

// The states by what they mean on the line, each state in one group; a group's marks are its states' looks, each once.
export const LEGEND_STATES = {
  queued: [...GATE, 'queued'],
  working: RUNNING,
  waits: ['waiting-human', 'delivered'],
  done: ['accepted', 'applied'],
  pr: ['pr'],
  merged: ['merged', 'kept'],
  escaped: ['escaped'],
  closed: ['closed', 'dropped'],
} satisfies Record<string, readonly FactoryState[]>
const PIPS: Pip[] = ['d', 'c', 'w', 'x', 'h', '']
const fact = (id: string, mark: 'd' | 'c' | ''): LegendMark => ({
  glyph: factGlyph({ id, mark }),
  role: factRole({ id, mark }),
})
const once = (ms: LegendMark[]) =>
  ms.filter((m, n) => ms.findIndex((x) => x.glyph === m.glyph && x.role === m.role) === n)
const looks = (ss: readonly FactoryState[]) => once(ss.map((s) => FACTORY_LOOK[s]))

const ROWS = {
  pips: PIPS.map((p) => ({ glyph: PIP_GLYPH[p], role: PIP_ROLE[p] })),
  ahead: [STATION_LOOK.f],
  queued: looks(LEGEND_STATES.queued),
  working: looks(LEGEND_STATES.working),
  waits: looks(LEGEND_STATES.waits),
  done: looks(LEGEND_STATES.done),
  pr: looks(LEGEND_STATES.pr),
  merged: looks(LEGEND_STATES.merged),
  escaped: looks(LEGEND_STATES.escaped),
  closed: looks(LEGEND_STATES.closed),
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
type LegendId = keyof typeof ROWS

const span = (fs: readonly string[]) => `${fs[0]}–${fs.at(-1)}`

export const factoryLegend = (): { id: LegendId; marks: LegendMark[]; text: string }[] =>
  (Object.keys(ROWS) as LegendId[]).map((id) => ({
    id,
    marks: ROWS[id],
    text: t(`factory.legend.${id}`, {
      stages: STAGES.map((s) => t(`lane.st.${s}`)).join(' · '),
      merge: span(MERGE_FACTS),
      release: span(RELEASE_FACTS),
    }),
  }))
