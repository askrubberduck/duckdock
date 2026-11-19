import { ttlCache } from '../cache.ts'
// The ticket inspector (the app's popover, the TUI's side panel or popup): one item's why, kind, class, agent and
// reviewer; its readiness (E1–E8 but the line's and the factory's own), blockers, criteria, review rounds, merge
// (M1–M9) and release (R1–R5); its path with its matter's rungs. Sections without data are left out.
import { kindName, t } from '../i18n/index.ts'
import {
  AFTER_MERGE,
  type AgentKind,
  type FactoryDecision,
  type FactoryFact,
  type FactoryItem,
  type FactoryLog,
  type FactoryReview,
  type FactorySettings,
} from '../protocol.ts'
import {
  acceptorText,
  blockersOf,
  classTip,
  critsOf,
  epicOf,
  factGlyph,
  factRole,
  factsOf,
  isCurrent,
  MERGE_FACTS,
  nowOf,
  pathOf,
  pipText,
  prOfItem,
  short,
  pathText,
  STATION_LOOK,
  RELEASE_FACTS,
  reviewLine,
  stagesOf,
  standing,
  trimDollars,
  whyLine,
} from './lane.ts'
import { CRITERION_LOOK, fmtTime, REVIEW_ROLE, REWORK_GLYPH, type Role, VIEW_LOOK, WAIT_GLYPH } from './look.ts'
import { factMark, factText } from './ready.ts'
import type { Client } from './types.ts'

const INSPECT = [
  'why',
  'kind',
  'class',
  'agent',
  'views',
  'reviewer',
  'ready',
  'blockers',
  'criteria',
  'reviews',
  'merge',
  'release',
  'path',
] as const
export interface InspectRow {
  id?: 'source' // a row a client places by (the kind's source: where it came in)
  label?: string
  text: string
  tone?: Role
  mark?: string
  agent?: AgentKind // drawn in its colour after the text
}
// inline: its rows on one line (a scale of facts); note: a line before its rows; stages: the path's matter.
export interface InspectSection {
  id: (typeof INSPECT)[number]
  rows: InspectRow[]
  note?: string
  inline?: true
  stages?: { s: ReturnType<typeof stagesOf>; config?: FactorySettings }
}
export interface InspectData {
  items: FactoryItem[]
  log: FactoryLog[]
  decisions: FactoryDecision[]
  config?: FactorySettings
  facts?: FactoryFact[]
  reviews?: FactoryReview[]
  now: number
}

// A scale of facts (factsOf) as rows, each its glyph and role.
const scale = (fs: ReturnType<typeof factsOf>): InspectRow[] =>
  fs.map((f) => ({ label: f.id, text: '', mark: factGlyph(f), tone: factRole(f) }))

export function inspectOf(i: FactoryItem, d: InspectData): InspectSection[] {
  const st = standing(i, d.items, d.config, d.now)
  const src =
    i.source === 'agent' || i.source === 'chat' || i.source === 'human'
      ? t(`factory.ways.${i.source}`)
      : `${t('factory.ways.tracker')} · ${i.source.slice('tracker:'.length)}`
  const w = nowOf(i, d.now)
  const here = [
    w?.mark === 'wait' && WAIT_GLYPH,
    w?.mark === 'ask' && `? ${t('factory.path.you')}`,
    w?.fallback && t('factory.fallback', { agent: w.fallback }),
  ].filter(Boolean)
  const facts = (d.facts ?? []).filter((f) => f.id !== 'line' && f.id !== 'factory')
  const bl = blockersOf(undefined, i).list
  const crits = critsOf(i.prompt, i.verdict)
  const merge = i.state === 'pr' ? i.mergeWhy : null
  const release = AFTER_MERGE.includes(i.state) && !!(i.releaseWhy || i.release)
  const stages = stagesOf(d.decisions, i)
  const all: InspectSection[] = [
    {
      id: 'why',
      rows: [
        { text: epicOf(i) || t('factory.noInitiative'), tone: i.parent ? undefined : 'dim' },
        { text: st.text, tone: st.tone === 'need' ? 'accent' : st.tone === 'blocked' ? 'err' : undefined },
        ...(i.why && !st.text.includes(whyLine(i.why))
          ? [{ text: whyLine(i.why), tone: i.notReady ? ('warn' as const) : ('dim' as const) }]
          : []),
      ],
    },
    {
      id: 'kind',
      rows: [
        {
          text: `${kindName(i.kind)} · ${i.doc ? t('factory.insp.doc', { acceptor: acceptorText(i.acceptor) }) : t('factory.insp.commits')}`,
        },
        {
          id: 'source',
          text: [src, i.spawnedFrom && t('factory.insp.from', { key: i.spawnedFrom })].filter(Boolean).join(' · '),
        },
      ],
    },
    {
      id: 'class',
      rows: [
        i.class
          ? { text: classTip(i), ...(i.classBy === 'protected' && { tone: 'warn' as const }) }
          : { text: t('factory.insp.noClass'), tone: 'dim' },
      ],
    },
    {
      id: 'agent',
      rows:
        i.agent || i.turns || i.costUsd
          ? [
              {
                text: t('factory.insp.spend', {
                  attempts: i.attempts,
                  turns: i.turns,
                  maxTurns: i.limits.maxTurns,
                  usd: trimDollars(i.costUsd),
                  max: trimDollars(i.limits.maxUsd),
                }),
                ...(i.agent && { agent: i.agent }),
              },
            ]
          : [],
    },
    {
      id: 'views',
      rows: (i.views ?? []).map((v) => ({
        text: v.name,
        mark: VIEW_LOOK[v.state].glyph,
        tone: VIEW_LOOK[v.state].role,
      })),
    },
    {
      id: 'reviewer',
      rows: i.reviewerAgent
        ? [
            {
              text: i.fallback ? t('factory.fallback', { agent: i.fallback }) : '',
              agent: i.reviewerAgent,
              ...(i.fallback && { tone: 'warn' as const }),
            },
          ]
        : [],
    },
    {
      id: 'ready',
      rows: facts.map((f) => ({
        text: [factText(f).label, factText(f).text].filter(Boolean).join(' — '), // as readyDoc's
        mark: factMark(f),
        tone: f.ok ? 'ok' : f.id === 'blockers' ? 'warn' : 'err',
      })),
    },
    {
      id: 'blockers',
      rows: bl.map((b) => ({
        label: b.key,
        text: t(b.open ? 'factory.insp.isOpen' : 'factory.insp.cleared'),
        mark: b.open ? '⧗' : '✓',
        tone: b.open ? 'err' : 'ok',
      })),
    },
    {
      id: 'criteria',
      rows: crits.map((c) => ({
        ...(c.id ? { label: c.id } : {}),
        text: c.text,
        mark: CRITERION_LOOK[c.mark].glyph,
        tone: CRITERION_LOOK[c.mark].role,
      })),
    },
    {
      id: 'reviews',
      rows: (d.reviews ?? []).map((r) => ({
        label: `r${r.round}`,
        text: reviewLine(r),
        tone: REVIEW_ROLE[r.verdict],
      })),
    },
    {
      id: 'merge',
      inline: true,
      ...(merge ? { note: t('factory.lane.mergeWait', { wait: whyLine(merge) }) } : {}),
      rows: merge ? scale(factsOf(merge, MERGE_FACTS)) : [],
    },
    {
      id: 'release',
      inline: true,
      ...(release && {
        note: i.release
          ? t('factory.insp.released', { tag: i.release })
          : t('factory.lane.releaseWait', { wait: whyLine(i.releaseWhy) }),
      }),
      rows: release && !i.release ? scale(factsOf(i.releaseWhy, RELEASE_FACTS)) : [],
    },
    {
      id: 'path',
      rows: pathOf(i, d.log).map((s) => ({
        ...(s.ts ? { label: fmtTime(s.ts, d.now) } : {}),
        text: [`${s.back ? `${REWORK_GLYPH} ` : ''}${pathText(s)}`, ...(isCurrent(s) ? here : [])].join(' · '),
        mark: STATION_LOOK[s.mark].glyph,
        tone: STATION_LOOK[s.mark].role,
        ...(s.agent && { agent: s.agent }),
      })),
      ...((stages.fast.length > 0 || stages.product) && { stages: { s: stages, config: d.config } }),
    },
  ]
  return all.filter((x) => x.rows.length || x.note || x.stages)
}

// The inspector's head (the app's): its key · kind → state · its pips, why it exists (its epic, the project's goal),
// then a fact a row: where it stands now, its class with its limits, who builds it (model: its chat's), who inspects
// it (read-only) and the reviewers' pool with its fallback, where it runs, its attempts and $, where it came in, what
// blocks it, who accepts it (its PR, its sha) and its release; a row without data left out.
export function inspectHead(
  i: FactoryItem,
  d: InspectData & { where: string; goal?: string; model?: string | null },
): { line: string; why: string; kv: InspectRow[] } {
  const st = standing(i, d.items, d.config, d.now)
  const src =
    i.source === 'agent' || i.source === 'chat' || i.source === 'human'
      ? t(`factory.ways.${i.source}`)
      : `${t('factory.ways.tracker')} · ${i.source.slice('tracker:'.length)}`
  const pool = (d.config?.reviewers?.pool ?? [])
    .filter((x) => !x.off)
    .map((x) => [x.agent, x.model].filter(Boolean).join(' '))
  const bl = blockersOf(undefined, i).list
  const pr = prOfItem(i)?.url
  const kv: (InspectRow | false)[] = [
    { label: t('factory.insp.now'), text: st.text, ...(st.tone && { tone: st.tone === 'need' ? 'accent' : 'err' }) },
    {
      label: t('factory.insp.class'),
      text: i.class ? classTip(i) : t('factory.insp.noClass'),
      ...(!i.class && { tone: 'dim' }),
    },
    !!i.agent && { label: t('factory.insp.agent'), text: d.model ?? '', agent: i.agent },
    !!i.reviewerAgent && {
      label: t('factory.insp.inspector'),
      text: t('factory.insp.readOnly'),
      agent: i.reviewerAgent,
    },
    (pool.length > 0 || !!i.fallback) && {
      label: t('factory.insp.reviewer'),
      text: [
        pool.length && t('factory.insp.pool', { pool: pool.join(' → ') }),
        i.fallback && t('factory.fallback', { agent: i.fallback }),
      ]
        .filter(Boolean)
        .join(' · '),
      ...(i.fallback && { tone: 'warn' as const }),
    },
    { label: t('factory.insp.host'), text: d.where },
    {
      label: t('factory.insp.spent'),
      text: t('factory.insp.spend', {
        attempts: i.attempts,
        turns: i.turns,
        maxTurns: i.limits.maxTurns,
        usd: trimDollars(i.costUsd),
        max: trimDollars(i.limits.maxUsd),
      }),
    },
    {
      label: t('factory.insp.came'),
      text: [src, i.spawnedFrom && t('factory.insp.from', { key: i.spawnedFrom })].filter(Boolean).join(' · '),
    },
    bl.length > 0 && {
      label: t('factory.insp.blockedBy'),
      text: bl.map((b) => `${b.key} ${t(b.open ? 'factory.insp.isOpen' : 'factory.insp.cleared')}`).join(' · '),
      ...(bl.some((b) => b.open) && { tone: 'err' as const }),
    },
    {
      label: t('factory.insp.acceptor'),
      text: [acceptorText(i.acceptor), pr, i.sha && short(i.sha)].filter(Boolean).join(' · '),
    },
    (!!i.release || !!i.releaseWhy) && {
      label: t('factory.insp.release'),
      text: i.release
        ? t('factory.insp.released', { tag: i.release })
        : t('factory.lane.releaseWait', { wait: whyLine(i.releaseWhy) }),
    },
  ]
  return {
    line: `${i.key} · ${kindName(i.kind)} → ${t(`factory.state.${i.state}`)} · ${pipText(i)}`,
    why: t('factory.insp.whyExists', {
      why: [epicOf(i) || t('factory.noInitiative'), d.goal && t('factory.insp.goal', { goal: d.goal })]
        .filter(Boolean)
        .join(' · '),
    }),
    kv: kv.filter((x) => x !== false),
  }
}

// Its readiness facts (factory.ready, its own row) and its run's review rounds (factory.reviews), read in parallel,
// a few seconds kept by host/project/key/run: the TUI's moving selection reads each once. A failed read gives none.
// inspectDone: its inspector closed, read afresh when it opens again.
const cache = ttlCache<Promise<Pick<InspectData, 'facts' | 'reviews'>>>(10_000)
const keyOf = (host: string, i: Pick<FactoryItem, 'project' | 'key' | 'run'>) =>
  `${host}/${i.project}/${i.key}/${i.run}`
export const inspectDone = (host: string, i: Pick<FactoryItem, 'project' | 'key' | 'run'>) =>
  void cache.delete(keyOf(host, i))
export const inspectData = (call: Client['call'], host: string, i: FactoryItem) =>
  cache.once(keyOf(host, i), false, () =>
    Promise.all([
      call(host, 'factory.ready', { project: i.project, key: i.key }).then(
        (r) => r.rows.find((x) => x.key === i.key)?.facts,
        () => undefined,
      ),
      call(host, 'factory.reviews', { project: i.project, key: i.key }).then(
        (r) => r,
        () => undefined,
      ),
    ]).then(([facts, reviews]) => ({ ...(facts && { facts }), ...(reviews && { reviews }) })),
  )
